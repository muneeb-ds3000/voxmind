"""Text Understanding orchestrator — the FastAPI BackgroundTasks (§12.3).

``run_summarize`` and ``run_explain`` are scheduled after their respective
endpoints return (BackgroundTasks is the locked v1 async mechanism). Each drives
the transient status transition this module owns for BOTH operations:

    EXTRACTED → SUMMARIZING → {EXTRACTED | FAILED}

(the same ``SUMMARIZING`` state is reused for Summarize and Explain — no new
``ProcessingStatus`` value, consistent with the prior modules). The content stays
available throughout; on success the status returns to EXTRACTED with the result
written to its own column (``summary`` vs ``explanation`` — two distinct features).

Like the Image Understanding task, each opens its OWN session bound to the same
engine as the request, so it works identically against the real DB and the
in-memory test DB. The triggering endpoint already validated ownership,
readiness, and (for Explain) the tier; the task re-checks defensively and bails
safely. Any failure is logged in full server-side and surfaced to the user only
as a short, sanitized message (FR-21) — never a stack trace.
"""

from __future__ import annotations

import logging

from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.core.tiers import Tier, get_active_tier, has_llm
from app.crud import audio as audio_crud
from app.crud import file as file_crud
from app.services import ai_queue, checkpoints, job_progress, storage, token_stream
from app.crud import refinement as refinement_crud
from app.models.enums import OutputMode, ProcessingStatus
from app.models.processed_content import ProcessedContent
from app.services.models import registry
from app.services.models.errors import ModelUnavailableError
from app.services.text_understanding import explain as explain_service
from app.services.text_understanding import range_slice
from app.services.text_understanding import refine as refine_service
from app.services.text_understanding import summarize as summarize_service
from app.services.text_understanding.explain import (
    EXPLAIN_UNAVAILABLE_MESSAGE,
    ExplainNotAvailableError,
)

logger = logging.getLogger(__name__)

# Fallback message for any unexpected error (never leaks internals — FR-21).
_GENERIC_FAILURE = (
    "We couldn't process this file. The text may be unreadable, or the required "
    "model engine may be unavailable."
)


def run_summarize(
    engine: Engine,
    processed_content_id: int,
    options: dict | None = None,
) -> None:
    """BackgroundTask: summarize one file's extracted text (all tiers)."""
    with Session(bind=engine, expire_on_commit=False) as db:
        pc = file_crud.get_processed_content(db, processed_content_id)
        if pc is None or not _ready_for_text(pc):  # pragma: no cover - endpoint guards
            return

        uf = pc.uploaded_file
        had_audio = bool(audio_crud.list_for_processed_content(db, pc.id))
        fast_mode = registry.fast_mode_for_user(getattr(uf, "user", None))

        file_crud.update_status(db, pc, ProcessingStatus.SUMMARIZING)
        job_progress.ensure_started(pc.id, "Summarizing")
        cp_token = checkpoints.set_checkpoint_engine(engine)
        try:
            with (
                job_progress.job_scope(pc.id),
                registry.fast_mode_scope(fast_mode),
                ai_queue.slot("llm", priority=1, label="Summarizing", progress_id=pc.id),
            ):
                tier = get_active_tier().tier
                token_stream.start(pc.id)
                profile = options.get("profile", "structured_clean") if options else "structured_clean"
                default_detail = "concise" if profile == "executive_tldr" else "balanced"
                detail_level = options.get("detail_level", default_detail) if options else default_detail
                format_style = options.get("format_style", "hybrid") if options else "hybrid"
                summary = summarize_service.summarize_text(
                    pc.extracted_text or "",
                    tier,
                    progress_id=pc.id,
                    profile=profile,
                    detail_level=detail_level,
                    format_style=format_style,
                )
                file_crud.set_summary(db, pc, summary)
                if had_audio:
                    file_crud.update_status(db, pc, ProcessingStatus.COMPLETED)
                job_progress.finish(pc.id)
        except job_progress.JobCancelledError:
            logger.info("Summarize cancelled for pc_id=%s", pc.id)
            pc.status = (
                ProcessingStatus.COMPLETED if had_audio else ProcessingStatus.EXTRACTED
            )
            pc.error_message = None
            db.add(pc)
            db.commit()
        except ModelUnavailableError as exc:
            logger.exception("Model unavailable summarizing pc_id=%s", pc.id)
            file_crud.mark_failed(db, pc, str(exc))  # already short + actionable
        except Exception:  # noqa: BLE001 - sanitize everything else, never re-raise
            logger.exception("Summarize failed for pc_id=%s", pc.id)
            file_crud.mark_failed(db, pc, _GENERIC_FAILURE)
        finally:
            checkpoints.reset_checkpoint_engine(cp_token)
            # A job that failed must not leave a bar frozen part-way; one that
            # succeeded keeps its duration so the UI can report how long it
            # took instead of discarding the number the moment it matters.
            job_progress.discard_if_unfinished(pc.id)
            # Close the live view however the job ended, or a reader waits
            # forever on text that will never arrive.
            token_stream.finish(pc.id)


def run_explain(
    engine: Engine,
    processed_content_id: int,
    options: dict | None = None,
) -> None:
    """BackgroundTask: explain one file's extracted text (Tiers A/B/C with LLM)."""
    with Session(bind=engine, expire_on_commit=False) as db:
        pc = file_crud.get_processed_content(db, processed_content_id)
        if pc is None or not _ready_for_text(pc):  # pragma: no cover - endpoint guards
            return

        uf = pc.uploaded_file
        had_audio = bool(audio_crud.list_for_processed_content(db, pc.id))
        fast_mode = registry.fast_mode_for_user(getattr(uf, "user", None))

        tier = get_active_tier().tier
        if not has_llm(tier):
            # Defense-in-depth: the endpoint returns 400 before scheduling.
            # Not a failure — leave EXTRACTED, explanation NULL.
            file_crud.set_text_unavailable(db, pc, EXPLAIN_UNAVAILABLE_MESSAGE)
            return

        file_crud.update_status(db, pc, ProcessingStatus.SUMMARIZING)
        job_progress.ensure_started(pc.id, "Explaining")
        cp_token = checkpoints.set_checkpoint_engine(engine)
        try:
            with (
                job_progress.job_scope(pc.id),
                registry.fast_mode_scope(fast_mode),
                ai_queue.slot("llm", priority=1, label="Explaining", progress_id=pc.id),
            ):
                token_stream.start(pc.id)
                profile = options.get("profile", "intuitive_analogies") if options else "intuitive_analogies"
                complexity = options.get("complexity", "beginner") if options else "beginner"
                page_start = options.get("page_start") if options else None
                page_end = options.get("page_end") if options else None
                section_headings = options.get("section_headings") if options else None

                source_text = pc.extracted_text or ""
                scope_label: str | None = None
                if page_start is not None or page_end is not None or section_headings:
                    stored_path = (
                        storage.absolute_path(uf.stored_path)
                        if getattr(uf, "stored_path", None)
                        else None
                    )
                    source_text, scope_label = range_slice.slice_for_explain(
                        extracted_text=source_text,
                        page_start=page_start,
                        page_end=page_end,
                        section_headings=section_headings,
                        stored_path=stored_path,
                        file_type=getattr(uf, "file_type", None),
                        page_count=pc.page_count,
                    )

                explanation = explain_service.explain_text(
                    source_text,
                    tier,
                    progress_id=pc.id,
                    profile=profile,
                    complexity=complexity,
                )
                if scope_label:
                    explanation = f"> *Scope: {scope_label}*\n\n{explanation}"
                file_crud.set_explanation(db, pc, explanation)
                if had_audio:
                    file_crud.update_status(db, pc, ProcessingStatus.COMPLETED)
                job_progress.finish(pc.id)
        except job_progress.JobCancelledError:
            logger.info("Explain cancelled for pc_id=%s", pc.id)
            pc.status = (
                ProcessingStatus.COMPLETED if had_audio else ProcessingStatus.EXTRACTED
            )
            pc.error_message = None
            db.add(pc)
            db.commit()
        except ExplainNotAvailableError as exc:
            # A tier flip between the endpoint check and here — record cleanly.
            logger.info("Explain not available for pc_id=%s: %s", pc.id, exc)
            file_crud.set_text_unavailable(db, pc, str(exc))
        except ModelUnavailableError as exc:
            logger.exception("Model unavailable explaining pc_id=%s", pc.id)
            file_crud.mark_failed(db, pc, str(exc))
        except Exception:  # noqa: BLE001 - sanitize everything else, never re-raise
            logger.exception("Explain failed for pc_id=%s", pc.id)
            file_crud.mark_failed(db, pc, _GENERIC_FAILURE)
        finally:
            checkpoints.reset_checkpoint_engine(cp_token)
            # A job that failed must not leave a bar frozen part-way; one that
            # succeeded keeps its duration so the UI can report how long it
            # took instead of discarding the number the moment it matters.
            job_progress.discard_if_unfinished(pc.id)
            # Close the live view however the job ended, or a reader waits
            # forever on text that will never arrive.
            token_stream.finish(pc.id)


def _ready_for_text(pc: ProcessedContent) -> bool:
    """True when a record can be summarized/explained: it has extracted text and
    is in a text-processing state (EXTRACTED at rest, or SUMMARIZING as set by
    the endpoint just before scheduling this task)."""
    return bool(pc.extracted_text and pc.extracted_text.strip()) and pc.status in (
        ProcessingStatus.EXTRACTED,
        ProcessingStatus.SUMMARIZING,
    )


def run_refine(
    engine: Engine, processed_content_id: int, mode: OutputMode, instruction: str
) -> None:
    """BackgroundTask: apply one refinement instruction (Tiers A/B only).

    Reuses the ``SUMMARIZING`` status like the other two text operations, so no new
    ProcessingStatus value is needed and the frontend's existing "a text job is
    running" handling covers this too.

    The turn is only recorded when the model succeeds — a failed instruction must
    not leave a gap in the conversation or overwrite the text the user still has.
    """
    with Session(bind=engine, expire_on_commit=False) as db:
        pc = file_crud.get_processed_content(db, processed_content_id)
        if pc is None or not _ready_for_text(pc):  # pragma: no cover - endpoint guards
            return

        uf = pc.uploaded_file
        had_audio = bool(audio_crud.list_for_processed_content(db, pc.id))
        fast_mode = registry.fast_mode_for_user(getattr(uf, "user", None))

        tier = get_active_tier().tier
        if not refine_service.refine_available(tier):
            # Defense-in-depth: the endpoint returns 400 before scheduling.
            file_crud.set_text_unavailable(
                db, pc, refine_service.REFINE_UNAVAILABLE_MESSAGE
            )
            return

        refine_label = (
            "Refining summary" if mode is OutputMode.SUMMARIZE else "Refining explanation"
        )
        file_crud.update_status(db, pc, ProcessingStatus.SUMMARIZING)
        job_progress.ensure_started(pc.id, refine_label)
        try:
            with (
                job_progress.job_scope(pc.id),
                registry.fast_mode_scope(fast_mode),
                ai_queue.slot("llm", priority=1, label=refine_label, progress_id=pc.id),
            ):
                current = refinement_crud.live_output(pc, mode) or ""
                prior = [
                    t.instruction
                    for t in refinement_crud.list_turns(db, pc.id, mode)
                    if t.instruction
                ]

                token_stream.start(pc.id)
                result = refine_service.refine_text(
                    source=pc.extracted_text or "",
                    current=current,
                    instruction=instruction,
                    prior_instructions=prior,
                    tier=tier,
                    mode=mode,
                    progress_id=pc.id,
                )
                # Records the turn AND promotes the result to the live column.
                refinement_crud.add_turn(db, pc, mode, instruction, result)
                file_crud.update_status(
                    db,
                    pc,
                    ProcessingStatus.COMPLETED if had_audio else ProcessingStatus.EXTRACTED,
                )
                job_progress.finish(pc.id)

        except job_progress.JobCancelledError:
            logger.info("Refine cancelled for pc_id=%s (mode=%s)", pc.id, mode)
            pc.status = (
                ProcessingStatus.COMPLETED if had_audio else ProcessingStatus.EXTRACTED
            )
            pc.error_message = None
            db.add(pc)
            db.commit()
        except refine_service.RefineNotAvailableError as exc:
            logger.info("Refine not available for pc_id=%s: %s", pc.id, exc)
            file_crud.set_text_unavailable(db, pc, str(exc))
        except ModelUnavailableError as exc:
            logger.exception("Model unavailable refining pc_id=%s", pc.id)
            file_crud.mark_failed(db, pc, str(exc))  # already short + actionable
        except Exception:  # noqa: BLE001 - sanitize everything else, never re-raise
            logger.exception("Refine failed for pc_id=%s (mode=%s)", pc.id, mode)
            file_crud.mark_failed(db, pc, _GENERIC_FAILURE)
        finally:
            # A job that failed must not leave a bar frozen part-way; one that
            # succeeded keeps its duration so the UI can report how long it
            # took instead of discarding the number the moment it matters.
            job_progress.discard_if_unfinished(pc.id)
            # Close the live view however the job ended, or a reader waits
            # forever on text that will never arrive.
            token_stream.finish(pc.id)
