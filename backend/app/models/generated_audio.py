"""GeneratedAudio ORM model — table ``generated_audio``.

Implements the last remaining core ERD entity (Impl. Ref. §10.1: "ProcessedContent
-> GeneratedAudio: one-to-one; stores audio file path and duration"). One row per
``ProcessedContent`` that has had audio generated for it.

**One-to-one is honored** via a ``unique`` FK to ``processed_content`` (the ERD's
1:1). Regenerating audio for a *different* output mode updates this single row in
place (old file deleted, new path/duration/mode stored) — so exactly one audio
exists per file at a time, tagged with the mode it currently speaks (see the
Audio brief's Gap notes).

Relationship note: like ``UploadedFile.user`` (which deliberately forward-references
the finalized ``User`` without a reverse attribute), this references
``ProcessedContent`` **forward-only** — no back-reference is added to the finalized
``ProcessedContent`` model. The 1:1 is enforced by the unique FK; lookups go through
``crud.audio`` by ``processed_content_id`` directly.

Columns beyond the ERD's "path + duration" (``output_mode``, ``audio_format``,
``engine``) are additive implementation columns, the same pattern used elsewhere
(e.g. auth's extra User columns); the official ERD is not altered.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import TYPE_CHECKING

from sqlalchemy import (
    DateTime,
    Enum,
    Float,
    ForeignKey,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base
from app.models.enums import OutputMode

if TYPE_CHECKING:  # pragma: no cover - typing only
    from app.models.processed_content import ProcessedContent


def _utcnow() -> datetime:
    """Timezone-aware UTC now (portable Python-side default)."""
    return datetime.now(timezone.utc)


class GeneratedAudio(Base):
    __tablename__ = "generated_audio"

    id: Mapped[int] = mapped_column(primary_key=True)

    # One row per (document, output mode) — NOT the ERD's original 1:1.
    #
    # The 1:1 meant a document could hold exactly one audio file, so generating
    # a summary reading destroyed the full-text reading that was already there,
    # and the UI had no way to say which of the three modes had audio: it read a
    # single document-level status, and so showed "Listen" complete for all
    # three the moment any one of them was generated.
    #
    # Uniqueness moves to the pair (see __table_args__). Files on disk were
    # already per-mode ("audio/<user>/<pc>/full_text.wav"), so nothing collides.
    processed_content_id: Mapped[int] = mapped_column(
        ForeignKey("processed_content.id", ondelete="CASCADE"),
        nullable=False,
    )

    # Which of the three output modes this audio currently represents (§3.4).
    # ``values_callable`` stores the enum's lowercase *value* ("full_text"), not
    # its member name ("FULL_TEXT"), so the DB matches the API contract and stays
    # human-readable/consistent end-to-end (this enum is the first where name !=
    # value, so it is also the first to need this).
    output_mode: Mapped[OutputMode] = mapped_column(
        Enum(
            OutputMode,
            name="outputmode",
            values_callable=lambda enum_cls: [member.value for member in enum_cls],
        ),
        nullable=False,
    )

    # Path RELATIVE to settings.STORAGE_DIR (never an absolute path, never a
    # public URL). Resolved to bytes only through authenticated endpoints.
    file_path: Mapped[str] = mapped_column(String(512), nullable=False)

    duration_seconds: Mapped[float] = mapped_column(Float, nullable=False)

    audio_format: Mapped[str] = mapped_column(
        String(10), nullable=False, default="wav", server_default="wav"
    )

    # Which TTS engine produced it (piper / kokoro / chatterbox) — an
    # implementation detail, nullable.
    engine: Mapped[str | None] = mapped_column(String(50), nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        onupdate=_utcnow,
        server_default=func.now(),
    )

    __table_args__ = (
        # One audio per document per mode. Full text, a summary reading, and an
        # explanation reading now coexist instead of overwriting one another.
        UniqueConstraint(
            "processed_content_id",
            "output_mode",
            name="uq_generated_audio_content_mode",
        ),
    )

    # --- relationship ---
    # Forward-only to the finalized ProcessedContent (no reverse attribute added
    # to that model — same discipline as UploadedFile.user).
    processed_content: Mapped["ProcessedContent"] = relationship("ProcessedContent")

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return (
            f"<GeneratedAudio id={self.id} "
            f"processed_content_id={self.processed_content_id} "
            f"mode={self.output_mode} engine={self.engine!r}>"
        )
