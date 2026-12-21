"""Document refinement, version history, inline rewrite, and DOCX export routes."""

from __future__ import annotations

import os
from urllib.parse import quote
from pydantic import BaseModel
from fastapi import (
    APIRouter,
    BackgroundTasks,
    HTTPException,
    Response,
    status,
)
from app.api.deps import (
    CurrentUser,
    DbSession,
)
from app.core.tiers import get_active_tier
from app.crud import file as file_crud
from app.crud import refinement as refinement_crud
from app.models.enums import (
    OutputMode,
    ProcessingStatus,
)
from app.models.processed_content import ProcessedContent
from app.models.uploaded_file import UploadedFile
from app.schemas.file import FileDetail
from app.schemas.refinement import (
    RefinementThread,
    RefinementTurnRead,
    RefineRequest,
    RewriteSelectionRequest,
    RewriteSelectionResponse,
)
from app.services import (
    ai_queue,
    document_export,
    job_progress,
    storage,
)
from app.services.models import registry
from app.services.models.errors import ModelUnavailableError
from app.services.text_understanding import refine as refine_service
from app.services.text_understanding import rewrite as rewrite_service
from app.services.text_understanding.pipeline import run_refine
from app.api.routes.files_common import (
    _DOCX_MEDIA_TYPE,
    _ascii_filename,
    _ensure_text_job_allowed,
    _file_detail,
    _not_found,
)

router = APIRouter()

# --------------------------------------------------------------------------- #
# Refinement conversation (§12.9) — Tiers A/B only, like Explain
# --------------------------------------------------------------------------- #
def _refinable_mode(mode: OutputMode) -> OutputMode:
    """Reject FULL_TEXT: it is the raw extracted text, so there is nothing to refine."""
    if mode not in refinement_crud.refinable_modes():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only the summary and the explanation can be refined.",
        )
    return mode


def _build_version_thread(
    db: DbSession, uf: UploadedFile, file_id: int, mode: OutputMode
) -> RefinementThread:
    pc = uf.processed_content
    tier = get_active_tier().tier
    if mode is OutputMode.FULL_TEXT:
        available = False
        reason: str | None = "AI refinement is only available for Summary and Explanation."
    else:
        available = refine_service.refine_available(tier)
        reason = None if available else refine_service.REFINE_UNAVAILABLE_MESSAGE

    turns = refinement_crud.list_turns(db, pc.id, mode) if pc is not None else []
    return RefinementThread(
        file_id=file_id,
        mode=mode,
        available=available,
        reason=reason,
        turns=[RefinementTurnRead.model_validate(t) for t in turns],
        current=refinement_crud.live_output(pc, mode) if pc is not None else None,
    )


def _clear_version_thread(
    db: DbSession, user_id: int, file_id: int, mode: OutputMode
) -> None:
    uf = file_crud.get_file_for_user(db, user_id, file_id)
    if uf is None:
        raise _not_found()
    if uf.processed_content is not None:
        refinement_crud.clear_thread(db, uf.processed_content.id, mode)


def _restore_version_turn(
    db: DbSession, user_id: int, file_id: int, mode: OutputMode, turn_index: int
) -> RefinementThread:
    uf = file_crud.get_file_for_user(db, user_id, file_id)
    if uf is None:
        raise _not_found()

    pc = uf.processed_content
    if pc is None:
        raise _not_found()
    if pc.status in (
        ProcessingStatus.SUMMARIZING,
        ProcessingStatus.EXTRACTING,
        ProcessingStatus.GENERATING_AUDIO,
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A processing job is already running for this file.",
        )

    turn = refinement_crud.get_turn(db, pc.id, mode, turn_index)
    if turn is None:
        raise _not_found()

    refinement_crud.restore_turn(db, pc, mode, turn)
    if mode is OutputMode.FULL_TEXT:
        try:
            from app.services import rag

            db.refresh(pc)
            rag.index_document(
                db,
                file_id=uf.id,
                user_id=uf.user_id,
                text=pc.extracted_text or "",
                page_count=pc.page_count,
                commit=True,
            )
        except Exception:
            pass
    return _build_version_thread(db, uf, file_id, mode)


@router.get(
    "/{file_id}/refine/{mode}",
    response_model=RefinementThread,
    summary="The refinement conversation for a file's summary or explanation",
)
def get_refinement_thread(
    file_id: int,
    mode: OutputMode,
    current_user: CurrentUser,
    db: DbSession,
) -> RefinementThread:
    """The whole thread, oldest turn first. 404 if the file is not the caller's.

    Returns ``available: false`` with a reason on tiers that cannot refine, so the
    UI can disable the input and say why instead of letting the user hit an error.
    """
    _refinable_mode(mode)
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()
    return _build_version_thread(db, uf, file_id, mode)


@router.post(
    "/{file_id}/refine/{mode}",
    response_model=FileDetail,
    summary="Refine a file's summary or explanation (Tiers A/B only)",
)
def refine_file_endpoint(
    file_id: int,
    mode: OutputMode,
    payload: RefineRequest,
    current_user: CurrentUser,
    db: DbSession,
    background_tasks: BackgroundTasks,
) -> FileDetail:
    """Schedule one refinement instruction.

    404 if not owned; 400 on a tier that cannot refine or when there is no output
    to refine yet; 409 if a text job is already running or the file is not ready.
    """
    _refinable_mode(mode)
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()

    tier = get_active_tier().tier
    if not refine_service.refine_available(tier):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=refine_service.REFINE_UNAVAILABLE_MESSAGE,
        )

    pc = uf.processed_content
    _ensure_text_job_allowed(pc)

    if not (refinement_crud.live_output(pc, mode) or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "There is nothing to refine yet — generate the "
                f"{'summary' if mode is OutputMode.SUMMARIZE else 'explanation'} first."
            ),
        )

    # Record where the conversation started before the first change, so the
    # history shows the original output rather than beginning mid-edit.
    refinement_crud.ensure_baseline(db, pc, mode)

    # Flip synchronously so a concurrent request 409s race-free (as elsewhere).
    file_crud.update_status(db, pc, ProcessingStatus.SUMMARIZING)
    job_progress.set_owner(pc.id, current_user.id, file_id=uf.id)
    job_progress.start(
        pc.id,
        "Refining summary" if mode is OutputMode.SUMMARIZE else "Refining explanation",
    )
    background_tasks.add_task(
        run_refine, db.get_bind(), pc.id, mode, payload.instruction
    )
    return _file_detail(db, uf)


@router.delete(
    "/{file_id}/refine/{mode}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Discard a refinement conversation (keeps the current text)",
)
def clear_refinement_thread(
    file_id: int,
    mode: OutputMode,
    current_user: CurrentUser,
    db: DbSession,
) -> None:
    """Start the conversation over. The current text is deliberately kept — throwing
    away the history should not throw away the output the user is looking at."""
    _refinable_mode(mode)
    _clear_version_thread(db, current_user.id, file_id, mode)


@router.post(
    "/{file_id}/refine/{mode}/restore/{turn_index}",
    response_model=RefinementThread,
    summary="Restore an earlier version from the refinement history",
)
def restore_refinement_turn(
    file_id: int,
    mode: OutputMode,
    turn_index: int,
    current_user: CurrentUser,
    db: DbSession,
) -> RefinementThread:
    """Re-instate an earlier version as the current summary/explanation."""
    _refinable_mode(mode)
    return _restore_version_turn(db, current_user.id, file_id, mode, turn_index)


# --------------------------------------------------------------------------- #
# Unified edit version history (ALL output modes) & inline AI selection rewrite
# --------------------------------------------------------------------------- #
@router.get(
    "/{file_id}/versions/{mode}",
    response_model=RefinementThread,
    summary="Edit & refinement version history for any output mode",
)
def get_version_thread(
    file_id: int,
    mode: OutputMode,
    current_user: CurrentUser,
    db: DbSession,
) -> RefinementThread:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()
    return _build_version_thread(db, uf, file_id, mode)


@router.post(
    "/{file_id}/versions/{mode}/restore/{turn_index}",
    response_model=RefinementThread,
    summary="Restore an earlier version of any output mode (including Full text)",
)
def restore_version_turn(
    file_id: int,
    mode: OutputMode,
    turn_index: int,
    current_user: CurrentUser,
    db: DbSession,
) -> RefinementThread:
    return _restore_version_turn(db, current_user.id, file_id, mode, turn_index)


@router.delete(
    "/{file_id}/versions/{mode}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Discard version history for a mode (keeps current live text)",
)
def clear_version_thread(
    file_id: int,
    mode: OutputMode,
    current_user: CurrentUser,
    db: DbSession,
) -> None:
    _clear_version_thread(db, current_user.id, file_id, mode)


@router.post(
    "/{file_id}/rewrite-selection",
    response_model=RewriteSelectionResponse,
    summary="AI-rewrite a highlighted passage in place (Tiers A/B only)",
)
def rewrite_selection_endpoint(
    file_id: int,
    payload: RewriteSelectionRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> RewriteSelectionResponse:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    tier = get_active_tier().tier
    if not refine_service.refine_available(tier):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=refine_service.REFINE_UNAVAILABLE_MESSAGE,
        )

    source = pc.extracted_text or refinement_crud.live_output(pc, payload.mode) or ""
    if not source.strip():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This document has no readable text yet.",
        )

    fast_mode = registry.fast_mode_for_user(current_user)
    try:
        with (
            registry.fast_mode_scope(fast_mode),
            ai_queue.slot("llm", priority=0, label="Rewriting selection"),
        ):
            rewritten = rewrite_service.rewrite_selection(
                source=source,
                selection=payload.selection,
                instruction=payload.instruction,
                mode=payload.mode,
                tier=tier,
                context_before=payload.context_before,
                context_after=payload.context_after,
            )
    except job_progress.JobCancelledError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc

    return RewriteSelectionResponse(rewritten=rewritten)


# --------------------------------------------------------------------------- #
# Formatted export (§5.13)
# --------------------------------------------------------------------------- #


@router.get(
    "/{file_id}/export/{mode}",
    summary="Download the text as a formatted Word document",
    response_class=Response,
)
def export_file(
    file_id: int,
    mode: OutputMode,
    current_user: CurrentUser,
    db: DbSession,
) -> Response:
    """Render the chosen output as .docx, preserving headings and bullet points.

    Summarize and Explain are produced as Markdown, so a plain-text download
    would hand back a wall of prose with literal `##` and `**` in it. 404 if the
    file is not the caller's; 400 when that output has not been generated yet.
    """
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()

    pc = uf.processed_content
    text = _text_for_mode(pc, mode)
    if not (text or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="There is nothing to export for that view yet.",
        )

    stem = os.path.splitext(uf.original_filename)[0] or "document"
    label = {
        OutputMode.FULL_TEXT: "Full text",
        OutputMode.SUMMARIZE: "Summary",
        OutputMode.EXPLAIN: "Explanation",
    }[mode]

    embed_dir = (
        storage.embedded_dir(current_user.id, file_id)
        if mode is OutputMode.FULL_TEXT
        else None
    )
    content = document_export.markdown_to_docx(
        text, title=f"{stem} — {label}", embedded_images_dir=embed_dir
    )

    return Response(
        content=content,
        media_type=_DOCX_MEDIA_TYPE,
        headers={
            # RFC 5987 filename* so non-ASCII titles survive; the plain filename
            # stays as an ASCII-safe fallback for older clients.
            "Content-Disposition": (
                f'attachment; filename="{_ascii_filename(stem, label)}"; '
                f"filename*=UTF-8''{quote(f'{stem} - {label}.docx')}"
            )
        },
    )


class ClipboardExportPayload(BaseModel):
    html: str
    rtf: str
    text: str


@router.get(
    "/{file_id}/export/{mode}/clipboard",
    response_model=ClipboardExportPayload,
    summary="Build Word-formatted RTF, HTML, and plain-text clipboard payloads",
)
def export_file_clipboard(
    file_id: int,
    mode: OutputMode,
    current_user: CurrentUser,
    db: DbSession,
) -> ClipboardExportPayload:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()

    pc = uf.processed_content
    text = _text_for_mode(pc, mode)
    if not (text or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="There is nothing to copy for that view yet.",
        )

    stem = os.path.splitext(uf.original_filename)[0] or "document"
    label = {
        OutputMode.FULL_TEXT: "Full text",
        OutputMode.SUMMARIZE: "Summary",
        OutputMode.EXPLAIN: "Explanation",
    }[mode]
    embed_dir = (
        storage.embedded_dir(current_user.id, file_id)
        if mode is OutputMode.FULL_TEXT
        else None
    )
    payload = document_export.markdown_to_clipboard_payload(
        text, title=f"{stem} — {label}", embedded_images_dir=embed_dir
    )
    return ClipboardExportPayload(**payload)


def _text_for_mode(pc: ProcessedContent | None, mode: OutputMode) -> str | None:
    if pc is None:
        return None
    if mode is OutputMode.FULL_TEXT:
        return pc.extracted_text
    if mode is OutputMode.SUMMARIZE:
        return pc.summary
    return pc.explanation




