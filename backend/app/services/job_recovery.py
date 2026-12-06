"""Reconcile jobs that were interrupted by the process dying.

Every stage runs in a FastAPI ``BackgroundTask``, which lives and dies with the
worker process. The row, however, is moved into a *running* status before the
work starts. Stop the server mid-job — a restart, a crash, Ctrl+C — and the task
disappears while the row keeps claiming to be busy, forever. Nothing else in the
system ever revisits it.

The visible symptom is a file stuck on "Extracting" or "Summarizing" that never
finishes: the frontend polls ``/status``, sees a non-terminal status, and shows a
spinner for a job that no longer exists.

This runs once at startup, before the app serves traffic. It is safe precisely
because the app is single-process: if a row says "running" at startup, there is
no worker that could still be working on it.

Statuses are resolved to the best terminal state the row can actually support
rather than blanket-failing, so completed work is never thrown away:

* ``SUMMARIZING``   -> ``EXTRACTED``, since text is a precondition for the
  status and it is still there. A summary/explanation that finished writing is
  kept; only the "busy" claim is dropped.
* ``GENERATING_AUDIO`` -> ``COMPLETED`` when audio exists, else ``EXTRACTED``.
* ``EXTRACTING``    -> ``EXTRACTED`` if text landed before the process died,
  otherwise ``FAILED`` with an explanation, because there is nothing to show.
* ``UPLOADED``      -> ``FAILED``. Extraction is scheduled by the upload request
  itself, so a row still sitting at UPLOADED means that task never ran.

``PENDING_OCR`` is deliberately NOT touched: it is a legitimate at-rest state
meaning "waiting for the OCR pass", not a claim that work is in flight.
"""

from __future__ import annotations

import logging

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.enums import ProcessingStatus
from app.models.generated_audio import GeneratedAudio
from app.models.processed_content import ProcessedContent

logger = logging.getLogger(__name__)

INTERRUPTED_MESSAGE = (
    "Processing stopped because the app closed. Nothing was lost — try again."
)

#: Statuses that assert "a worker is busy with this right now".
RUNNING_STATUSES = (
    ProcessingStatus.UPLOADED,
    ProcessingStatus.EXTRACTING,
    ProcessingStatus.SUMMARIZING,
    ProcessingStatus.GENERATING_AUDIO,
)


def _resolve(
    pc: ProcessedContent, *, has_audio: bool
) -> tuple[ProcessingStatus, str | None]:
    """Best terminal status for one interrupted row, plus any error message."""
    has_text = bool(pc.extracted_text and pc.extracted_text.strip())

    if pc.status is ProcessingStatus.SUMMARIZING:
        # Text is a precondition for ever reaching SUMMARIZING.
        return ProcessingStatus.EXTRACTED, None

    if pc.status is ProcessingStatus.GENERATING_AUDIO:
        if has_audio:
            return ProcessingStatus.COMPLETED, None
        return ProcessingStatus.EXTRACTED, INTERRUPTED_MESSAGE

    if pc.status is ProcessingStatus.EXTRACTING and has_text:
        return ProcessingStatus.EXTRACTED, None

    return ProcessingStatus.FAILED, INTERRUPTED_MESSAGE


def recover_interrupted_jobs(db: Session) -> int:
    """Resolve every row left mid-job by a previous process. Returns the count."""
    try:
        from app.services.audio import live_stream

        live_stream.cleanup_all_stale_dirs()
    except Exception:  # noqa: BLE001 - best-effort temp dir cleanup
        logger.debug("Live audio temp cleanup skipped", exc_info=True)

    rows = list(
        db.scalars(
            select(ProcessedContent).where(
                ProcessedContent.status.in_(RUNNING_STATUSES)
            )
        )
    )
    if not rows:
        return 0

    # One query for the whole batch rather than a lazy load per row.
    with_audio = set(
        db.scalars(
            select(GeneratedAudio.processed_content_id).where(
                GeneratedAudio.processed_content_id.in_([pc.id for pc in rows])
            )
        )
    )

    for pc in rows:
        was = pc.status
        pc.status, message = _resolve(pc, has_audio=pc.id in with_audio)
        if message:
            pc.error_message = message
        logger.warning(
            "Recovered interrupted job: content %s %s -> %s",
            pc.id,
            was.value,
            pc.status.value,
        )

    db.commit()
    logger.warning("Recovered %d interrupted job(s) from a previous run.", len(rows))
    return len(rows)
