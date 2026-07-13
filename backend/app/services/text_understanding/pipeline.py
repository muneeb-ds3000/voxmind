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

from app.core.tiers import Tier, get_active_tier
from app.crud import file as file_crud
from app.models.enums import ProcessingStatus
from app.models.processed_content import ProcessedContent
from app.services.models.errors import ModelUnavailableError
from app.services.text_understanding import explain as explain_service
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


def run_summarize(engine: Engine, processed_content_id: int) -> None:
    """BackgroundTask: summarize one file's extracted text (all tiers)."""
    with Session(bind=engine, expire_on_commit=False) as db:
        pc = file_crud.get_processed_content(db, processed_content_id)
        if pc is None or not _ready_for_text(pc):  # pragma: no cover - endpoint guards
            return

        try:
            tier = get_active_tier().tier
            file_crud.update_status(db, pc, ProcessingStatus.SUMMARIZING)
            summary = summarize_service.summarize_text(pc.extracted_text or "", tier)
            file_crud.set_summary(db, pc, summary)
        except ModelUnavailableError as exc:
            logger.exception("Model unavailable summarizing pc_id=%s", pc.id)
            file_crud.mark_failed(db, pc, str(exc))  # already short + actionable
        except Exception:  # noqa: BLE001 - sanitize everything else, never re-raise
            logger.exception("Summarize failed for pc_id=%s", pc.id)
            file_crud.mark_failed(db, pc, _GENERIC_FAILURE)


def run_explain(engine: Engine, processed_content_id: int) -> None:
    """BackgroundTask: explain one file's extracted text (Tiers A/B only)."""
    with Session(bind=engine, expire_on_commit=False) as db:
        pc = file_crud.get_processed_content(db, processed_content_id)
        if pc is None or not _ready_for_text(pc):  # pragma: no cover - endpoint guards
            return

        try:
            tier = get_active_tier().tier
            if tier in (Tier.C, Tier.BELOW_MIN):
                # Defense-in-depth: the endpoint returns 400 before scheduling.
                # Not a failure — leave EXTRACTED, explanation NULL.
                file_crud.set_text_unavailable(db, pc, EXPLAIN_UNAVAILABLE_MESSAGE)
                return

            file_crud.update_status(db, pc, ProcessingStatus.SUMMARIZING)
            explanation = explain_service.explain_text(pc.extracted_text or "", tier)
            file_crud.set_explanation(db, pc, explanation)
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


def _ready_for_text(pc: ProcessedContent) -> bool:
    """True when a record can be summarized/explained: it has extracted text and
    is in a text-processing state (EXTRACTED at rest, or SUMMARIZING as set by
    the endpoint just before scheduling this task)."""
    return bool(pc.extracted_text and pc.extracted_text.strip()) and pc.status in (
        ProcessingStatus.EXTRACTED,
        ProcessingStatus.SUMMARIZING,
    )
