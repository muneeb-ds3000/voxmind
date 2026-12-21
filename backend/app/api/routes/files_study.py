"""Study intelligence, podcast, concept map, diagram, code study, and notes routes."""

from __future__ import annotations

from contextlib import nullcontext
from datetime import (
    datetime,
    timedelta,
    timezone,
)
import json
import os
from pathlib import Path
from typing import Literal
from urllib.parse import quote
from fastapi import (
    APIRouter,
    HTTPException,
    Query,
    Response,
    status,
)
from fastapi.responses import FileResponse
from app.api.deps import (
    CurrentUser,
    DbSession,
    FlexibleUser,
)
from app.core.tiers import (
    Tier,
    get_active_profile,
    get_active_tier,
)
from app.crud import file as file_crud
from app.crud import user as user_crud
from app.models.enums import ProcessingStatus
from app.models.processed_content import ProcessedContent
from app.schemas.file import (
    StudyNoteCreate,
    StudyNoteRead,
    StudyNotesExportRequest,
    StudyNotesListResponse,
    StudyNoteUpdate,
)
from app.schemas.study_intelligence import (
    CodeStudyRequest,
    CodeStudyResponse,
    ConceptMapRequest,
    ConceptMapResponse,
    DiagramGenerateRequest,
    DiagramGenerateResponse,
    DiagramSketchRecognizeRequest,
    DiagramSketchRecognizeResponse,
    DiagramStudioState,
    DocumentChatRequest,
    DocumentChatResponse,
    DocumentHeadingsResponse,
    PodcastRequest,
    PodcastResponse,
    StudyPackProgressUpdate,
    StudyPackRequest,
    StudyPackResponse,
)
from app.services import study_intelligence
from app.services import (
    ai_queue,
    document_export,
    job_progress,
)
from app.services.audio import (
    audio_file,
    narration_prefs,
)
from app.services.audio.tts import kokoro_onnx_backend
from app.services.models import registry
from app.services.models.errors import ModelUnavailableError
import logging

from app.api.routes.files_common import (
    _DOCX_MEDIA_TYPE,
    _ascii_filename,
    _not_found,
)

logger = logging.getLogger(__name__)

router = APIRouter()

# --------------------------------------------------------------------------- #
# Cross-Document Search & Study Intelligence Endpoints (Impl. Ref. §12.26)
# --------------------------------------------------------------------------- #




def _ensure_study_ai_available() -> Tier:
    """Reject interactive Study AI requests cleanly with HTTP 400 on Tier C / BELOW_MIN."""
    tier = get_active_tier().tier
    if not study_intelligence.study_ai_available(tier):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=study_intelligence.STUDY_AI_UNAVAILABLE_MESSAGE,
        )
    return tier


def _can_track_study_progress(pc: ProcessedContent) -> bool:
    if pc.status not in (ProcessingStatus.EXTRACTED, ProcessingStatus.COMPLETED):
        return False
    cur = job_progress.get(pc.id)
    # Only skip tracking when another job is *currently* in flight; finished
    # entries from an earlier audio/summary run must be replaced cleanly.
    return cur is None or cur.done


def _compute_sm2_card_state(prev: dict | None, rating: str) -> dict:
    """Minimal deterministic SM-2 spaced-repetition scheduler."""
    prev_state = prev if isinstance(prev, dict) else {}
    ease = float(prev_state.get("ease", 2.5) or 2.5)
    reps = int(prev_state.get("reps", 0) or 0)
    interval = int(prev_state.get("interval_days", 0) or 0)
    r = (rating or "good").strip().lower()

    if r == "again":
        reps = 0
        interval = 0
        ease = max(1.3, round(ease - 0.2, 2))
    elif r == "hard":
        reps = max(1, reps + 1)
        interval = 1 if interval <= 0 else max(1, round(interval * 1.2))
        ease = max(1.3, round(ease - 0.15, 2))
    elif r == "easy":
        reps += 1
        interval = 4 if reps == 1 else (7 if reps == 2 else max(2, round(interval * ease * 1.3)))
        ease = round(ease + 0.15, 2)
    else:  # "good"
        r = "good"
        reps += 1
        interval = 1 if reps == 1 else (6 if reps == 2 else max(2, round(interval * ease)))

    now = datetime.now(timezone.utc)
    next_review = now + timedelta(days=interval)
    return {
        "rating": r,
        "interval_days": interval,
        "ease": ease,
        "reps": reps,
        "next_review_at": next_review.isoformat(),
        "updated_at": now.isoformat(),
    }


@router.post(
    "/{file_id}/chat",
    response_model=DocumentChatResponse,
    summary="Interactive in-document grounded QA with citations",
)
def chat_with_document(
    file_id: int,
    payload: DocumentChatRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> DocumentChatResponse:
    tier = _ensure_study_ai_available()
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    doc_text = pc.extracted_text or pc.summary or ""
    fast_mode = registry.fast_mode_for_user(current_user)
    try:
        with (
            registry.fast_mode_scope(fast_mode),
            ai_queue.slot("llm", priority=0, label="Document Copilot Q&A"),
        ):
            res = study_intelligence.answer_document_question(
                doc_text,
                payload.message,
                history=payload.history,
                tier=tier,
                db=db,
                file_id=uf.id,
                user_id=current_user.id,
                page_count=pc.page_count,
            )
    except job_progress.JobCancelledError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    return DocumentChatResponse(**res)


@router.post(
    "/{file_id}/chat/extractive",
    response_model=DocumentChatResponse,
    summary="Instant LLM-free extractive passage Q&A (works on ALL tiers including Tier D)",
)
def chat_with_document_extractive(
    file_id: int,
    payload: DocumentChatRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> DocumentChatResponse:
    """Answer questions with cited verbatim passages in <20ms with zero LLM calls."""
    from app.services import rag

    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()
    pc = uf.processed_content
    doc_text = pc.extracted_text or pc.summary or ""
    res = rag.extractive_answer_for_document(
        db,
        file_id=uf.id,
        user_id=current_user.id,
        doc_text=doc_text,
        question=payload.message,
        page_count=pc.page_count,
    )
    return DocumentChatResponse(**res)


def _merge_narration_labels(
    db: DbSession,
    pc: ProcessedContent,
    updates: dict,
    *,
    remove_keys: tuple[str, ...] = (),
) -> None:
    """Reload ``pc.narration_labels`` fresh before merging to prevent lost updates
    from concurrent mutes, ratings, or study artifacts saved during long LLM calls."""
    try:
        db.refresh(pc)
    except Exception:
        pass
    fresh = narration_prefs.load_labels(pc)
    for k in remove_keys:
        fresh.pop(k, None)
    fresh.update(updates)
    narration_prefs.save_labels(pc, fresh)
    db.add(pc)
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise


@router.post(
    "/{file_id}/study-pack",
    response_model=StudyPackResponse,
    summary="Generate interactive study flashcards and retention quiz",
)
def generate_study_pack_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    payload: StudyPackRequest | None = None,
) -> StudyPackResponse:
    tier = _ensure_study_ai_available()
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    doc_text = pc.summary or pc.extracted_text or ""
    req = payload or StudyPackRequest()
    labels_dict = narration_prefs.load_labels(pc)

    prev_pack = labels_dict.get("study_pack", {})
    prev_avoids = list(req.avoid_items or [])
    if isinstance(prev_pack, dict):
        for c in prev_pack.get("flashcards", []):
            if isinstance(c, dict) and c.get("front"):
                prev_avoids.append(c["front"])
        for q in prev_pack.get("quiz", []):
            if isinstance(q, dict) and q.get("question"):
                prev_avoids.append(q["question"])

    tracking = _can_track_study_progress(pc)
    if tracking:
        job_progress.set_owner(pc.id, current_user.id, file_id=uf.id)
        job_progress.start(pc.id, "Synthesizing study flashcards & quiz", total=2)
    fast_mode = registry.fast_mode_for_user(current_user)
    try:
        with (
            job_progress.job_scope(pc.id) if tracking else nullcontext(),
            registry.fast_mode_scope(fast_mode),
            ai_queue.slot(
                "llm",
                priority=0,
                label="Generating study pack",
                progress_id=pc.id if tracking else None,
            ),
        ):
            pack = study_intelligence.generate_study_pack(
                doc_text,
                num_cards=req.num_cards,
                num_quiz=req.num_quiz,
                avoid_items=prev_avoids,
                tier=tier,
            )
        if tracking:
            job_progress.advance(pc.id)
            job_progress.set_stage(pc.id, "Saving study pack")

        next_progress = labels_dict.get("study_pack_progress")
        if not pack.get("is_fallback"):
            next_progress = {"card_ratings": {}, "quiz_answers": {}}
            _merge_narration_labels(
                db,
                pc,
                {
                    "study_pack": {
                        "flashcards": pack["flashcards"],
                        "quiz": pack["quiz"],
                    },
                    "study_pack_hash": narration_prefs.compute_study_pack_hash(pc),
                    # Fresh card/quiz set invalidates prior answer indices cleanly.
                    "study_pack_progress": next_progress,
                },
                remove_keys=("study_pack_dirty",),
            )

        if tracking:
            job_progress.finish(pc.id)
    except job_progress.JobCancelledError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    finally:
        if tracking:
            job_progress.discard_if_unfinished(pc.id)

    return StudyPackResponse(
        flashcards=pack["flashcards"],
        quiz=pack["quiz"],
        is_fallback=bool(pack.get("is_fallback", False)),
        progress=next_progress,
    )


@router.get(
    "/{file_id}/study-pack",
    response_model=StudyPackResponse,
    summary="Retrieve cached or generate study pack for document",
)
def get_study_pack_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
) -> StudyPackResponse:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    labels_dict = narration_prefs.load_labels(pc)
    cached_pack = labels_dict.get("study_pack")
    if isinstance(cached_pack, dict) and cached_pack.get("flashcards") and cached_pack.get("quiz"):
        return StudyPackResponse(
            flashcards=cached_pack["flashcards"],
            quiz=cached_pack["quiz"],
            is_fallback=False,
            progress=labels_dict.get("study_pack_progress"),
        )

    return generate_study_pack_endpoint(file_id, current_user, db)


@router.put(
    "/{file_id}/study-pack/progress",
    summary="Persist SM-2 flashcard mastery ratings and quiz attempts",
)
def update_study_pack_progress(
    file_id: int,
    payload: StudyPackProgressUpdate,
    current_user: CurrentUser,
    db: DbSession,
) -> dict:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    labels_dict = narration_prefs.load_labels(pc)
    if payload.reset_progress:
        progress_state: dict = {"card_ratings": {}, "quiz_answers": {}}
    else:
        raw_prog = labels_dict.get("study_pack_progress")
        progress_state = dict(raw_prog) if isinstance(raw_prog, dict) else {}
        if not isinstance(progress_state.get("card_ratings"), dict):
            progress_state["card_ratings"] = {}
        if not isinstance(progress_state.get("quiz_answers"), dict):
            progress_state["quiz_answers"] = {}

        if payload.card_index is not None and payload.rating:
            key = str(payload.card_index)
            progress_state["card_ratings"][key] = _compute_sm2_card_state(
                progress_state["card_ratings"].get(key), payload.rating
            )

        if payload.quiz_index is not None and payload.selected_index is not None:
            qkey = str(payload.quiz_index)
            progress_state["quiz_answers"][qkey] = {
                "selected_index": int(payload.selected_index),
                "is_correct": bool(payload.is_correct),
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }

    labels_dict["study_pack_progress"] = progress_state
    narration_prefs.save_labels(pc, labels_dict)
    db.add(pc)
    db.commit()
    return progress_state


@router.get(
    "/{file_id}/study-pack/export",
    summary="Download cached study flashcards and quiz as Word (.docx) or Markdown",
    response_class=Response,
)
def export_study_pack(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    format: str = Query("docx", pattern="^(docx|markdown)$"),
) -> Response:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    labels_dict = narration_prefs.load_labels(uf.processed_content)
    pack = labels_dict.get("study_pack")
    if not isinstance(pack, dict) or not (pack.get("flashcards") or pack.get("quiz")):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No generated study pack to export yet.",
        )

    stem = os.path.splitext(uf.original_filename)[0] or "study_pack"
    cards = pack.get("flashcards") or []
    quiz = pack.get("quiz") or []

    lines = [f"# Study Pack — {stem}", ""]
    if cards:
        lines.extend(["## Flashcards", ""])
        for i, c in enumerate(cards, 1):
            tag = c.get("tag") or "Concept"
            lines.append(f"### {i}. [{tag}] {c.get('front', '')}")
            lines.append(f"{c.get('back', '')}")
            lines.append("")
    if quiz:
        lines.extend(["## Self-Test Quiz", ""])
        for i, q in enumerate(quiz, 1):
            lines.append(f"**Q{i}. {q.get('question', '')}**")
            opts = q.get("options") or []
            for idx, opt in enumerate(opts):
                marker = " (Answer)" if idx == q.get("correct_index") else ""
                lines.append(f"- {chr(65 + idx)}. {opt}{marker}")
            if q.get("explanation"):
                lines.append(f"  > Explanation: {q['explanation']}")
            lines.append("")
    raw_markdown = "\n".join(lines).strip()

    if format == "docx":
        docx_bytes = document_export.markdown_to_docx(
            raw_markdown, title=f"{stem} — Study Pack"
        )
        fname = f"{stem} - Study Pack.docx"
        return Response(
            content=docx_bytes,
            media_type=_DOCX_MEDIA_TYPE,
            headers={
                "Content-Disposition": (
                    f'attachment; filename="{_ascii_filename(stem, "Study Pack")}"; '
                    f"filename*=UTF-8''{quote(fname)}"
                )
            },
        )

    fname = f"{stem}_study_pack.md"
    media_type = "text/markdown; charset=utf-8"

    safe_ascii = "".join(ch for ch in fname if ch.isascii() and (ch.isalnum() or ch in "._- ")) or "study_pack.md"
    return Response(
        content=(raw_markdown + "\n").encode("utf-8"),
        media_type=media_type,
        headers={
            "Content-Disposition": (
                f'attachment; filename="{safe_ascii}"; '
                f"filename*=UTF-8''{quote(fname)}"
            )
        },
    )


@router.get(
    "/{file_id}/headings",
    response_model=DocumentHeadingsResponse,
    summary="Get extracted section headings and main topics for selective podcast study",
)
def get_document_headings_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    source: Literal["auto", "extracted", "summary"] = Query(default="auto"),
) -> DocumentHeadingsResponse:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()
    pc = uf.processed_content
    if source == "extracted":
        doc_text = pc.extracted_text or ""
    elif source == "summary":
        doc_text = pc.summary or ""
    else:
        doc_text = pc.summary or pc.extracted_text or ""
    headings = study_intelligence.extract_document_headings(doc_text)
    return DocumentHeadingsResponse(headings=headings)


@router.post(
    "/{file_id}/podcast",
    response_model=PodcastResponse,
    summary="Generate two-host study podcast dialogue script and tier-aware neural audio",
)
def generate_podcast_script_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    payload: PodcastRequest | None = None,
) -> PodcastResponse:
    tier = _ensure_study_ai_available()
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    req = payload or PodcastRequest()
    pc = uf.processed_content
    doc_text = pc.summary or pc.extracted_text or ""

    tracking = _can_track_study_progress(pc)
    if tracking:
        job_progress.set_owner(pc.id, current_user.id, file_id=uf.id)
        job_progress.start(pc.id, "Writing two-host podcast script", total=2)

    fast_mode = registry.fast_mode_for_user(current_user)
    try:
        with job_progress.job_scope(pc.id) if tracking else nullcontext():
            # 1. Generate multi-speaker dialogue script with requested depth & topics
            with (
                registry.fast_mode_scope(fast_mode),
                ai_queue.slot(
                    "llm",
                    priority=0,
                    label="Writing podcast script",
                    progress_id=pc.id if tracking else None,
                ),
            ):
                res = study_intelligence.generate_podcast_dialogue(
                    doc_text,
                    depth=req.depth,
                    selected_topics=req.selected_topics,
                    duo=req.duo,
                    tier=tier,
                )

            # 2. Synthesize tier-resolved TTS audio for the podcast dialogue
            has_audio = False
            audio_url = None
            duration_seconds = 0.0

            prof = get_active_profile(tier)
            onnx_active = kokoro_onnx_backend.status_dict().get("active_backend")
            tts_lane: ai_queue.LaneName = (
                "llm"
                if prof.strict_sequential or onnx_active == "kokoro-onnx-cuda"
                else "tts"
            )
            try:
                with ai_queue.slot(
                    tts_lane,
                    priority=0,
                    label="Synthesizing podcast audio",
                    progress_id=pc.id if tracking else None,
                ):
                    combined_audio, enriched_dialogue, dur = (
                        study_intelligence.synthesize_podcast_audio(
                            res["dialogue"],
                            duo=req.duo,
                            progress_id=pc.id if tracking else None,
                            custom_lexicon=user_crud.get_custom_lexicon(current_user),
                        )
                    )
                res["dialogue"] = enriched_dialogue
                duration_seconds = dur

                p_dir = audio_file.audio_dir(current_user.id, pc.id)
                p_dir.mkdir(parents=True, exist_ok=True)
                podcast_file = p_dir / "podcast.wav"
                audio_file.write_wav(combined_audio, podcast_file)

                has_audio = True
                audio_url = f"/api/files/{file_id}/podcast/audio"
            except job_progress.JobCancelledError:
                raise
            except Exception as exc:
                logger.warning("Could not synthesize podcast audio: %s", exc)

        res["has_audio"] = has_audio
        res["audio_url"] = audio_url
        res["duration_seconds"] = duration_seconds
        res["duo"] = req.duo
        res["depth"] = req.depth

        _merge_narration_labels(db, pc, {"podcast_script": res})

        if tracking:
            job_progress.finish(pc.id)
        return PodcastResponse(**res)
    except job_progress.JobCancelledError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    finally:
        if tracking:
            job_progress.discard_if_unfinished(pc.id)


@router.get(
    "/{file_id}/podcast/audio",
    summary="Stream generated study podcast audio WAV file",
)
def get_podcast_audio_endpoint(
    file_id: int,
    current_user: FlexibleUser,
    db: DbSession,
) -> FileResponse:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    p_dir = audio_file.audio_dir(current_user.id, pc.id)
    podcast_file = p_dir / "podcast.wav"
    if not podcast_file.is_file():
        raise _not_found()

    return FileResponse(
        str(podcast_file),
        media_type="audio/wav",
        headers={
            "Content-Disposition": f'inline; filename="podcast_{file_id}.wav"',
            "Accept-Ranges": "bytes",
        },
    )


@router.get(
    "/{file_id}/concept-map",
    response_model=ConceptMapResponse,
    summary="Retrieve cached Mermaid.js concept diagram for document",
)
def get_concept_map_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
) -> ConceptMapResponse:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    labels_dict = narration_prefs.load_labels(uf.processed_content)
    cached_map = labels_dict.get("concept_map")
    if isinstance(cached_map, dict) and isinstance(cached_map.get("mermaid"), str):
        return ConceptMapResponse(mermaid=cached_map["mermaid"])
    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail="No concept map generated yet.",
    )


@router.post(
    "/{file_id}/concept-map",
    response_model=ConceptMapResponse,
    summary="Generate dynamic Mermaid.js concept diagram from document",
)
def generate_concept_map_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    payload: ConceptMapRequest | None = None,
) -> ConceptMapResponse:
    tier = _ensure_study_ai_available()
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    labels_dict = narration_prefs.load_labels(pc)
    force = bool(payload and payload.force)
    if not force:
        cached_map = labels_dict.get("concept_map")
        if isinstance(cached_map, dict) and isinstance(cached_map.get("mermaid"), str):
            return ConceptMapResponse(mermaid=cached_map["mermaid"])

    doc_text = pc.summary or pc.extracted_text or ""
    tracking = _can_track_study_progress(pc)
    if tracking:
        job_progress.set_owner(pc.id, current_user.id, file_id=uf.id)
        job_progress.start(pc.id, "Mapping document concepts to Mermaid", total=2)
    fast_mode = registry.fast_mode_for_user(current_user)
    try:
        with (
            job_progress.job_scope(pc.id) if tracking else nullcontext(),
            registry.fast_mode_scope(fast_mode),
            ai_queue.slot(
                "llm",
                priority=0,
                label="Generating concept map",
                progress_id=pc.id if tracking else None,
            ),
        ):
            mermaid_code = study_intelligence.generate_mermaid_concept_map(doc_text, tier=tier)
        if tracking:
            job_progress.advance(pc.id)
            job_progress.set_stage(pc.id, "Saving concept map")
        _merge_narration_labels(
            db,
            pc,
            {
                "concept_map": {
                    "mermaid": mermaid_code,
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            },
        )
        if tracking:
            job_progress.finish(pc.id)
        return ConceptMapResponse(mermaid=mermaid_code)
    except job_progress.JobCancelledError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    finally:
        if tracking:
            job_progress.discard_if_unfinished(pc.id)


MAX_DIAGRAM_STUDIO_BYTES = 6_000_000


@router.get(
    "/{file_id}/diagram",
    response_model=DiagramStudioState,
    summary="Retrieve saved Diagram Studio workspace",
)
def get_diagram_studio_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
) -> DiagramStudioState:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    labels_dict = narration_prefs.load_labels(uf.processed_content)
    saved = labels_dict.get("diagram_studio")
    if isinstance(saved, dict):
        try:
            return DiagramStudioState.model_validate(saved)
        except Exception:
            pass
    default_title = Path(uf.original_filename).stem
    return DiagramStudioState(title=default_title)


@router.put(
    "/{file_id}/diagram",
    response_model=DiagramStudioState,
    summary="Save Diagram Studio workspace",
)
def save_diagram_studio_endpoint(
    file_id: int,
    payload: DiagramStudioState,
    current_user: CurrentUser,
    db: DbSession,
) -> DiagramStudioState:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    data = payload.model_dump()
    data["updated_at"] = datetime.now(timezone.utc).isoformat()
    serialized = json.dumps(data)
    if len(serialized.encode("utf-8")) > MAX_DIAGRAM_STUDIO_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="Diagram workspace exceeds the 6 MB limit.",
        )

    labels_dict = narration_prefs.load_labels(pc)
    labels_dict["diagram_studio"] = data
    labels_dict["diagram_studio_migrated"] = True
    narration_prefs.save_labels(pc, labels_dict)
    db.add(pc)

    # Keep the multi-diagram table synchronized with legacy per-file PUT calls
    from sqlalchemy import select as _select
    from app.models.diagram import Diagram as _Diagram

    existing_diag = db.scalar(
        _select(_Diagram)
        .where(_Diagram.user_id == current_user.id, _Diagram.file_id == file_id)
        .order_by(_Diagram.updated_at.desc(), _Diagram.id.desc())
    )
    flow_nodes = (data.get("flow") or {}).get("nodes") or []
    flow_edges = (data.get("flow") or {}).get("edges") or []
    clean_title = (payload.title or Path(uf.original_filename).stem or "Untitled Diagram").strip()[:160]
    if existing_diag is not None:
        existing_diag.title = clean_title
        existing_diag.diagram_type = (payload.diagram_type or "architecture")[:40]
        existing_diag.node_count = len(flow_nodes)
        existing_diag.edge_count = len(flow_edges)
        existing_diag.state_json = serialized
        existing_diag.ai_generated = bool(payload.ai_generated)
        existing_diag.updated_at = datetime.now(timezone.utc)
        db.add(existing_diag)
    elif len(flow_nodes) > 0 or len(((data.get("whiteboard") or {}).get("elements") or [])) > 0:
        db.add(
            _Diagram(
                user_id=current_user.id,
                file_id=file_id,
                title=clean_title,
                diagram_type=(payload.diagram_type or "architecture")[:40],
                node_count=len(flow_nodes),
                edge_count=len(flow_edges),
                state_json=serialized,
                ai_generated=bool(payload.ai_generated),
            )
        )

    db.commit()
    return DiagramStudioState.model_validate(data)


@router.post(
    "/{file_id}/diagram/recognize-sketch",
    response_model=DiagramSketchRecognizeResponse,
    summary="Identify a hand-drawn diagram sketch using local vision AI",
)
def recognize_diagram_sketch_endpoint(
    file_id: int,
    payload: DiagramSketchRecognizeRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> DiagramSketchRecognizeResponse:
    tier = _ensure_study_ai_available()
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    fast_mode = registry.fast_mode_for_user(current_user)
    try:
        with (
            registry.fast_mode_scope(fast_mode),
            ai_queue.slot("llm", priority=0, label="Recognizing diagram sketch"),
        ):
            recognized = study_intelligence.recognize_diagram_sketch(
                payload.image_base64,
                tier=tier,
            )
    except job_progress.JobCancelledError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc

    return DiagramSketchRecognizeResponse.model_validate(recognized)


@router.post(
    "/{file_id}/diagram/generate",
    response_model=DiagramGenerateResponse,
    summary="Generate a structured node-and-edge diagram from document text via local AI",
)
def generate_diagram_studio_endpoint(
    file_id: int,
    payload: DiagramGenerateRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> DiagramGenerateResponse:
    tier = _ensure_study_ai_available()
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    raw_doc = pc.summary or pc.extracted_text or ""
    use_doc = study_intelligence.should_use_document_context(
        payload.prompt,
        bool(raw_doc.strip()),
        explicit=payload.use_document_context,
        filename=uf.original_filename or "",
    )
    if not use_doc and not (payload.prompt or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Enter a prompt when document context is disabled.",
        )

    tracking = _can_track_study_progress(pc)
    if tracking:
        job_progress.set_owner(pc.id, current_user.id, file_id=uf.id)
        job_progress.start(pc.id, "Designing structured diagram with local AI", total=2)
    fast_mode = registry.fast_mode_for_user(current_user)
    try:
        try:
            with (
                job_progress.job_scope(pc.id) if tracking else nullcontext(),
                registry.fast_mode_scope(fast_mode),
                ai_queue.slot(
                    "llm",
                    priority=0,
                    label="Designing diagram",
                    progress_id=pc.id if tracking else None,
                ),
            ):
                generated = study_intelligence.generate_structured_diagram(
                    raw_doc if use_doc else "",
                    diagram_type=payload.diagram_type,
                    custom_prompt=payload.prompt,
                    direction=payload.direction,
                    tier=tier,
                )
        except job_progress.JobCancelledError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=str(exc),
            ) from exc
        except ModelUnavailableError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=str(exc),
            ) from exc
        if tracking:
            job_progress.advance(pc.id)
            job_progress.set_stage(pc.id, "Saving diagram")

        try:
            db.refresh(pc)
        except Exception:
            pass
        labels_dict = narration_prefs.load_labels(pc)
        existing_saved = labels_dict.get("diagram_studio")
        existing_state = (
            existing_saved if isinstance(existing_saved, dict) else {}
        )
        merged_state = DiagramStudioState(
            active_engine=(
                existing_state.get("active_engine")
                if existing_state.get("active_engine") in {"flow", "whiteboard"}
                else "flow"
            ),
            diagram_type=generated["diagram_type"],
            title=generated["title"],
            flow=generated["flow"],
            whiteboard=existing_state.get("whiteboard") or {},
            updated_at=datetime.now(timezone.utc).isoformat(),
            ai_generated=not bool(generated.get("is_fallback")),
        )
        _merge_narration_labels(db, pc, {"diagram_studio": merged_state.model_dump()})
        if tracking:
            job_progress.finish(pc.id)
        return DiagramGenerateResponse.model_validate(generated)
    finally:
        if tracking:
            job_progress.discard_if_unfinished(pc.id)


@router.post(
    "/{file_id}/code-study",
    response_model=CodeStudyResponse,
    summary="CS Code-Aware Study Mode: generate code breakdown or control-flow Mermaid flowchart",
)
def code_study_endpoint(
    file_id: int,
    payload: CodeStudyRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> CodeStudyResponse:
    tier = _ensure_study_ai_available()
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    action = payload.action.strip().lower()
    if action not in ("explain", "flowchart"):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Action must be 'explain' or 'flowchart'.",
        )
    fast_mode = registry.fast_mode_for_user(current_user)
    try:
        with (
            registry.fast_mode_scope(fast_mode),
            ai_queue.slot("llm", priority=0, label="Analyzing code block"),
        ):
            res = study_intelligence.study_code_block(
                code=payload.code,
                language=payload.language,
                action=action,
                tier=tier,
                document_context=uf.processed_content.extracted_text,
                filename=uf.original_filename,
            )
    except job_progress.JobCancelledError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc
    return CodeStudyResponse(**res)


# --------------------------------------------------------------------------- #
# Document Highlights & Study Margin Notes
# --------------------------------------------------------------------------- #


@router.get(
    "/{file_id}/notes",
    response_model=StudyNotesListResponse,
    summary="List saved highlights and study margin notes for a document",
)
def list_study_notes(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
) -> StudyNotesListResponse:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()
    raw_notes = narration_prefs.get_study_notes(uf.processed_content)
    return StudyNotesListResponse(
        file_id=file_id,
        notes=[StudyNoteRead(**item) for item in raw_notes],
    )


@router.post(
    "/{file_id}/notes",
    response_model=StudyNoteRead,
    status_code=status.HTTP_201_CREATED,
    summary="Create a document highlight or study margin note",
)
def create_study_note(
    file_id: int,
    body: StudyNoteCreate,
    current_user: CurrentUser,
    db: DbSession,
) -> StudyNoteRead:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()
    entry = narration_prefs.add_study_note(
        uf.processed_content,
        mode=body.mode.value,
        quote=body.quote,
        note=body.note,
        color=body.color,
        block_line=body.block_line,
    )
    db.add(uf.processed_content)
    db.commit()
    return StudyNoteRead(**entry)


@router.patch(
    "/{file_id}/notes/{note_id}",
    response_model=StudyNoteRead,
    summary="Update a study note's text or highlight color",
)
def update_study_note_endpoint(
    file_id: int,
    note_id: str,
    body: StudyNoteUpdate,
    current_user: CurrentUser,
    db: DbSession,
) -> StudyNoteRead:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()
    try:
        updated = narration_prefs.update_study_note(
            uf.processed_content,
            note_id,
            note=body.note,
            color=body.color,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Study note not found."
        )
    db.add(uf.processed_content)
    db.commit()
    return StudyNoteRead(**updated)


@router.delete(
    "/{file_id}/notes/{note_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a study highlight or margin note",
    response_class=Response,
)
def delete_study_note_endpoint(
    file_id: int,
    note_id: str,
    current_user: CurrentUser,
    db: DbSession,
) -> Response:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()
    removed = narration_prefs.delete_study_note(uf.processed_content, note_id)
    if not removed:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Study note not found."
        )
    db.add(uf.processed_content)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


_MODE_DISPLAY_LABELS = {
    "full_text": "Full Text",
    "summarize": "Summary",
    "explain": "Explanation",
}
_COLOR_TAG_LABELS = {
    "sunny": "Key Idea",
    "blue": "Concept / Definition",
    "mint": "Example / Takeaway",
    "coral": "Review / Warning",
}


@router.post(
    "/{file_id}/notes/export",
    summary="Export study highlights, margin notes, and audio bookmarks as DOCX",
    response_class=Response,
)
def export_study_notes(
    file_id: int,
    body: StudyNotesExportRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> Response:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()

    notes = narration_prefs.get_study_notes(uf.processed_content)
    if not body.include_highlights_only:
        notes = [n for n in notes if n.get("note", "").strip()]
    bookmarks = body.bookmarks if body.include_bookmarks else []
    if not notes and not bookmarks:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="There are no study notes or audio bookmarks to export yet.",
        )

    lines: list[str] = [f"Source file: **{uf.original_filename}**", ""]

    if notes:
        for mode_key in ("full_text", "summarize", "explain"):
            mode_notes = [n for n in notes if n["mode"] == mode_key]
            if not mode_notes:
                continue
            lines.append(f"## {_MODE_DISPLAY_LABELS.get(mode_key, mode_key)}")
            lines.append("")
            for entry in mode_notes:
                tag = _COLOR_TAG_LABELS.get(entry["color"], "Highlight")
                lines.append(f"### {tag}")
                if entry["quote"]:
                    for q_line in entry["quote"].splitlines():
                        lines.append(f"> {q_line}")
                    lines.append("")
                if entry["note"]:
                    lines.append(f"**Study Note:** {entry['note']}")
                    lines.append("")

    if bookmarks:
        lines.append("## Audio Bookmarks")
        lines.append("")
        for bm in bookmarks:
            m_label = _MODE_DISPLAY_LABELS.get(bm.mode, bm.mode)
            lines.append(f"- **{bm.time_label}** ({m_label}) — {bm.label}")
        lines.append("")

    stem = os.path.splitext(uf.original_filename)[0] or "document"
    content = document_export.markdown_to_docx(
        "\n".join(lines).strip(), title=f"{stem} — Study Notes"
    )
    return Response(
        content=content,
        media_type=_DOCX_MEDIA_TYPE,
        headers={
            "Content-Disposition": (
                f'attachment; filename="{_ascii_filename(stem, "Study Notes")}"; '
                f"filename*=UTF-8''{quote(f'{stem} - Study Notes.docx')}"
            )
        },
    )
