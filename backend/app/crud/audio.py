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

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.enums import OutputMode
from app.models.generated_audio import GeneratedAudio
from app.models.processed_content import ProcessedContent


def get_by_processed_content(
    db: Session, processed_content_id: int
) -> GeneratedAudio | None:
    """The single GeneratedAudio for a ProcessedContent, or ``None``."""
    stmt = select(GeneratedAudio).where(
        GeneratedAudio.processed_content_id == processed_content_id
    )
    return db.scalar(stmt)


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
    """Create the GeneratedAudio, or update the existing one in place (1:1).

    Regenerating for a different mode overwrites ``output_mode``/``file_path``/
    ``duration_seconds``/``engine`` on the single row — so exactly one audio
    exists per file at any time, tagged with the mode it currently speaks.
    """
    audio_format = audio_format or settings.AUDIO_FORMAT
    audio = get_by_processed_content(db, processed_content_id)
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
    db.add(pc)
    db.commit()
    db.refresh(pc)
    return pc


def save_explanation(
    db: Session, pc: ProcessedContent, explanation: str
) -> ProcessedContent:
    """Persist a generated explanation WITHOUT changing status (stays as-is)."""
    pc.explanation = explanation
    db.add(pc)
    db.commit()
    db.refresh(pc)
    return pc
