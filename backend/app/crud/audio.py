"""Data-access layer for the one-to-one ``GeneratedAudio`` (Audio module).

New file — the existing ``crud/file.py`` is left untouched. The one-to-one is
honored by looking up / upserting a single row keyed on ``processed_content_id``
(the unique FK): a first request creates it; regenerating a different mode updates
the same row in place. The caller (pipeline) deletes the previous audio file on
disk before upserting when the path changes.

``save_summary`` / ``save_explanation`` persist a summary/explanation generated
on demand by the ``OutputModeController`` **without changing the status** — during
audio generation the record must stay ``GENERATING_AUDIO`` (this is deliberately
different from ``crud/file.py``'s ``set_summary``, which returns to ``EXTRACTED``
for the Text Understanding flow).
"""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.enums import OutputMode
from app.models.generated_audio import GeneratedAudio
from app.models.processed_content import ProcessedContent


def get_by_processed_content(
    db: Session, processed_content_id: int, mode: OutputMode | None = None
) -> GeneratedAudio | None:
    """Audio for a ProcessedContent, or ``None``.

    With ``mode``, returns that mode's audio specifically — the normal case now
    that the three modes coexist. Without it, returns the most recently updated
    one, which is what a caller that just wants "is there any audio" means.
    """
    stmt = select(GeneratedAudio).where(
        GeneratedAudio.processed_content_id == processed_content_id
    )
    if mode is not None:
        stmt = stmt.where(GeneratedAudio.output_mode == mode)
    else:
        stmt = stmt.order_by(GeneratedAudio.updated_at.desc())
    return db.scalars(stmt).first()


def list_for_processed_content(
    db: Session, processed_content_id: int
) -> list[GeneratedAudio]:
    """Every mode's audio for a document, so the UI can show per-mode state."""
    stmt = select(GeneratedAudio).where(
        GeneratedAudio.processed_content_id == processed_content_id
    )
    return list(db.scalars(stmt))


def upsert(
    db: Session,
    processed_content_id: int,
    *,
    output_mode: OutputMode,
    file_path: str,
    duration_seconds: float,
    engine: str | None,
    audio_format: str | None = None,
) -> GeneratedAudio:
    """Create this mode's GeneratedAudio, or update it in place.

    Keyed on (document, mode), so regenerating full-text audio no longer
    destroys the summary reading that was already there. Each mode's row is
    independent.
    """
    audio_format = audio_format or settings.AUDIO_FORMAT
    audio = get_by_processed_content(db, processed_content_id, output_mode)
    if audio is None:
        audio = GeneratedAudio(
            processed_content_id=processed_content_id,
            output_mode=output_mode,
            file_path=file_path,
            duration_seconds=duration_seconds,
            engine=engine,
            audio_format=audio_format,
        )
        db.add(audio)
    else:
        audio.output_mode = output_mode
        audio.file_path = file_path
        audio.duration_seconds = duration_seconds
        audio.engine = engine
        audio.audio_format = audio_format
        db.add(audio)
    db.commit()
    db.refresh(audio)
    return audio


def delete(db: Session, audio: GeneratedAudio) -> None:
    """Delete a GeneratedAudio row (the file on disk is removed by the caller)."""
    db.delete(audio)
    db.commit()


def save_summary(db: Session, pc: ProcessedContent, summary: str) -> ProcessedContent:
    """Persist a generated summary WITHOUT changing status (status stays as-is)."""
    pc.summary = summary
    pc.summary_generated_at = datetime.now(timezone.utc)
    db.add(pc)
    db.commit()
    db.refresh(pc)
    return pc


def save_explanation(
    db: Session, pc: ProcessedContent, explanation: str
) -> ProcessedContent:
    """Persist a generated explanation WITHOUT changing status (stays as-is)."""
    pc.explanation = explanation
    pc.explanation_generated_at = datetime.now(timezone.utc)
    db.add(pc)
    db.commit()
    db.refresh(pc)
    return pc
