"""ProcessedContent ORM model — table ``processed_content``.

The one-to-one companion of an ``UploadedFile`` (Impl. Ref. §10.1). It carries
the processing ``status`` and the ``extracted_text`` produced by this module.

The ``summary`` and ``explanation`` columns are created here but left NULL: the
Text Understanding module fills them later. Defining them now means no schema
change is needed when that module is built (Impl. Ref. §10.1 implementation
note — the three-output-mode design requires no migration).
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import TYPE_CHECKING

from sqlalchemy import (
    Boolean,
    DateTime,
    Enum,
    ForeignKey,
    Integer,
    String,
    Text,
    false,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base
from app.models.enums import ExtractionMethod, ProcessingStatus

if TYPE_CHECKING:  # pragma: no cover - typing only
    from app.models.refinement_turn import RefinementTurn
    from app.models.uploaded_file import UploadedFile


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class ProcessedContent(Base):
    __tablename__ = "processed_content"

    id: Mapped[int] = mapped_column(primary_key=True)

    # One-to-one with UploadedFile: unique + not null.
    uploaded_file_id: Mapped[int] = mapped_column(
        ForeignKey("uploaded_files.id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
    )

    status: Mapped[ProcessingStatus] = mapped_column(
        Enum(ProcessingStatus, name="processingstatus"),
        nullable=False,
        default=ProcessingStatus.UPLOADED,
        server_default=ProcessingStatus.UPLOADED.value,
    )

    # Raw extracted text (this module returns RAW text; cleaning/normalization
    # is the Text Understanding module's job — FR-04/FR-10).
    extracted_text: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Filled later by the Text Understanding module — left NULL here.
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    explanation: Mapped[str | None] = mapped_column(Text, nullable=True)

    embedded_image_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )

    # Pages in the source document. Recorded during extraction (PDF) or from the
    # rasterized page count (scanned PDF); NULL for formats without a page model
    # (DOCX/TXT/EPUB/Markdown) and for standalone images, where "pages" is not a
    # meaningful number to show.
    page_count: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # How ``extracted_text`` was produced (Image Understanding). Nullable: NULL
    # until this module (or a later optional Document Input follow-up) sets it.
    extraction_method: Mapped[ExtractionMethod | None] = mapped_column(
        Enum(ExtractionMethod, name="extractionmethod"), nullable=True
    )

    # Idempotency guard for the embedded-image description pass (§3.3): set True
    # once a DOCUMENT's embedded images have been described (or skipped on Tier C)
    # so a re-run never double-appends.
    embedded_images_described: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )

    # --- Freshness timestamps -------------------------------------------- #
    # Summarize and Explain are derived from ``extracted_text``, and the image
    # pass REWRITES that text (it folds descriptions in). An output produced
    # before the latest image pass therefore describes a document that no longer
    # matches what the user sees.
    #
    # A single ``updated_at`` cannot express this — it is bumped by every write,
    # so it can never say which of two things happened first. These three
    # per-event stamps make the comparison exact rather than inferred: an output
    # is stale iff its stamp predates ``image_analysis_completed_at``.
    image_analysis_completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    summary_generated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    explanation_generated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    # Which section labels narration should leave unspoken, as JSON:
    # ``{"hash": <of the text judged>, "skip": [<normalised heading>, ...]}``.
    #
    # Cached because deciding costs a language-model call, and the answer is a
    # property of the text rather than of any one recording — regenerating audio,
    # or switching voice, must not pay for it again. The hash is what makes that
    # safe: edit the text and the entry no longer matches, so it is recomputed
    # rather than applied to content it was never judged against.
    narration_labels: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Sanitized, user-facing message on failure (FR-21 — never a stack trace).
    error_message: Mapped[str | None] = mapped_column(String(1000), nullable=True)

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

    # --- relationship ---
    uploaded_file: Mapped["UploadedFile"] = relationship(
        back_populates="processed_content"
    )

    # Refinement threads belong to this row and die with it.
    #
    # The relationship exists for the cascade, not for reads — refine.py queries
    # turns directly, and RefinementTurn keeps its own forward-only link. Without
    # it, deleting a file left every turn behind: the table declared
    # ``ondelete="CASCADE"`` but SQLite ignores foreign keys unless the pragma is
    # set (see db/session.py), so nothing enforced it. Orphans then outlived
    # their parent and, because SQLite reuses ids, could resurface under a
    # different document.
    #
    # No ``passive_deletes``: the ORM should delete the children itself rather
    # than trust the database cascade, so this holds even if the pragma is ever
    # lost.
    refinement_turns: Mapped[list["RefinementTurn"]] = relationship(
        "RefinementTurn",
        back_populates="processed_content",
        cascade="all, delete-orphan",
    )

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return (
            f"<ProcessedContent id={self.id} "
            f"uploaded_file_id={self.uploaded_file_id} status={self.status}>"
        )
