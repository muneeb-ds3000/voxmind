"""Pydantic schemas for the History Management module (Impl. Ref. §10.1).

Response shapes for the ``UserHistory`` aggregate — the reverse-chronological
view that joins ``UploadedFile`` + ``ProcessedContent`` + ``GeneratedAudio`` into
a single per-file record (FR-19/FR-20). These are pure **read** views assembled
from the joined ORM rows; nothing here is ever persisted (history is a read model
over data the upstream modules already wrote).

The builders take the ``HistoryAggregate`` produced by ``crud/history.py`` (a
``(uploaded_file, processed_content, generated_audio)`` triple) rather than
navigating relationships, so no extra queries fire per row. ``HistoryDetail``
deliberately mirrors the existing ``FileDetail`` fields (§brief note 6) rather
than introducing a parallel shape.

As in ``schemas/file.py``, naive timestamps from SQLite are re-stamped as UTC
(the app stores UTC); no response ever includes an on-disk path or URL — raw
bytes stay reachable only through the authenticated stream/download endpoints
(SRS 2.4.6 / 2.4.7).
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import TYPE_CHECKING

from pydantic import BaseModel, ConfigDict, field_validator

from app.models.enums import (
    ExtractionMethod,
    FileCategory,
    FileType,
    OutputMode,
    ProcessingStatus,
)
from app.services.math_notation import math_notation_warning

if TYPE_CHECKING:  # pragma: no cover - typing only
    from app.crud.history import HistoryAggregate


def _aware(value: datetime | None) -> datetime | None:
    """Attach UTC to naive timestamps (SQLite returns naive; we store UTC)."""
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def _has_text(value: str | None) -> bool:
    """True only for a non-blank string (a whitespace-only column is 'empty')."""
    return bool(value and value.strip())


# --------------------------------------------------------------------------- #
# Audio sub-blocks — the ``audio`` field is ``null`` when no GeneratedAudio row
# exists, otherwise an object (with ``available=True``). The list item carries a
# lightweight block; the detail adds ``format``.
# --------------------------------------------------------------------------- #
class HistoryEntryAudio(BaseModel):
    """Audio block on a list entry: availability + mode + duration."""

    available: bool
    output_mode: OutputMode
    duration_seconds: float


class HistoryDetailAudio(HistoryEntryAudio):
    """Audio block on the detail view: adds the container format."""

    format: str


# --------------------------------------------------------------------------- #
# List item + paginated envelope
# --------------------------------------------------------------------------- #
class HistoryEntry(BaseModel):
    """One row of the user's history (a joined file + its processing outcome)."""

    file_id: int
    original_filename: str
    created_at: datetime
    status: ProcessingStatus
    file_type: FileType
    category: FileCategory
    # Presence flags (never the content itself) so the list stays lightweight.
    has_extracted_text: bool
    has_summary: bool
    has_explanation: bool
    audio: HistoryEntryAudio | None

    @field_validator("created_at")
    @classmethod
    def _ensure_aware(cls, v: datetime) -> datetime:
        return _aware(v)

    @classmethod
    def from_aggregate(cls, agg: "HistoryAggregate") -> "HistoryEntry":
        uf, pc, audio = agg.uploaded_file, agg.processed_content, agg.generated_audio
        return cls(
            file_id=uf.id,
            original_filename=uf.original_filename,
            created_at=uf.created_at,
            status=pc.status if pc is not None else ProcessingStatus.UPLOADED,
            file_type=uf.file_type,
            category=uf.category,
            has_extracted_text=(
                agg.has_extracted_text
                if agg.has_extracted_text is not None
                else (_has_text(pc.extracted_text) if pc is not None else False)
            ),
            has_summary=(
                agg.has_summary
                if agg.has_summary is not None
                else (_has_text(pc.summary) if pc is not None else False)
            ),
            has_explanation=(
                agg.has_explanation
                if agg.has_explanation is not None
                else (_has_text(pc.explanation) if pc is not None else False)
            ),
            audio=(
                None
                if audio is None
                else HistoryEntryAudio(
                    available=True,
                    output_mode=audio.output_mode,
                    duration_seconds=audio.duration_seconds,
                )
            ),
        )


class HistoryList(BaseModel):
    """Paginated envelope for the history list (FR-20)."""

    items: list[HistoryEntry]
    total: int
    limit: int
    offset: int


# --------------------------------------------------------------------------- #
# Full single-entry aggregate (mirrors FileDetail)
# --------------------------------------------------------------------------- #
class HistoryDetail(BaseModel):
    """Full aggregate for one history entry — the join as a single record."""

    model_config = ConfigDict(from_attributes=True)

    file_id: int
    original_filename: str
    created_at: datetime
    updated_at: datetime | None
    status: ProcessingStatus
    file_type: FileType
    category: FileCategory
    extracted_text: str | None
    summary: str | None
    explanation: str | None
    extraction_method: ExtractionMethod | None
    # Mirrors ``FileDetail`` (§12.7) so a history entry discloses the same
    # equation caveat the result page showed — computed, not stored.
    math_notation_warning: str | None
    audio: HistoryDetailAudio | None

    @field_validator("created_at")
    @classmethod
    def _ensure_aware(cls, v: datetime) -> datetime:
        return _aware(v)

    @field_validator("updated_at")
    @classmethod
    def _ensure_aware_updated(cls, v: datetime | None) -> datetime | None:
        return _aware(v)

    @classmethod
    def from_aggregate(cls, agg: "HistoryAggregate") -> "HistoryDetail":
        uf, pc, audio = agg.uploaded_file, agg.processed_content, agg.generated_audio
        return cls(
            file_id=uf.id,
            original_filename=uf.original_filename,
            created_at=uf.created_at,
            updated_at=pc.updated_at if pc is not None else None,
            status=pc.status if pc is not None else ProcessingStatus.UPLOADED,
            file_type=uf.file_type,
            category=uf.category,
            extracted_text=pc.extracted_text if pc is not None else None,
            summary=pc.summary if pc is not None else None,
            explanation=pc.explanation if pc is not None else None,
            extraction_method=pc.extraction_method if pc is not None else None,
            math_notation_warning=math_notation_warning(
                pc.extracted_text if pc is not None else None
            ),
            audio=(
                None
                if audio is None
                else HistoryDetailAudio(
                    available=True,
                    output_mode=audio.output_mode,
                    duration_seconds=audio.duration_seconds,
                    format=audio.audio_format,
                )
            ),
        )
