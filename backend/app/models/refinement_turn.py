"""RefinementTurn ORM model — table ``refinement_turns``.

Backs the per-document refinement conversation: after Summarize or Explain has
produced an output, the user can ask for changes ("make this shorter", "add more
detail on tides", "restructure as bullet points") and see the running history of
what was asked and what came back.

**One row = one exchange**, not one chat message. Each refinement is an
instruction that produces a complete new version of the output, so storing the
pair together keeps every version addressable — the history doubles as a version
timeline, which is what makes "go back through what changed" possible.

**Threads are per (document, mode).** A summary conversation and an explanation
conversation are independent, mirroring the fact that the two outputs live in
separate columns and are separate features (§3.4). ``output_mode`` is therefore
constrained to SUMMARIZE / EXPLAIN — FULL_TEXT is the raw extracted text and has
nothing to refine.

**The live output still lives on ``ProcessedContent``.** Each accepted turn also
writes ``summary``/``explanation``, so display, audio, and export keep reading the
one place they always have; these rows are the additive audit trail beside it.
``turn_index`` 0 is the baseline — the originally generated output, recorded with
no instruction — so the timeline is complete and the user can see where it began.

Relationship note: forward-only to ``ProcessedContent``, the same discipline used
by ``GeneratedAudio`` and ``UploadedFile.user`` — no reverse attribute is added to
the finalized model. This is an additive implementation table; the §10.1 ERD is
not altered.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import TYPE_CHECKING

from sqlalchemy import DateTime, Enum, ForeignKey, Index, Integer, Text, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base
from app.models.enums import OutputMode

if TYPE_CHECKING:  # pragma: no cover - typing only
    from app.models.processed_content import ProcessedContent


def _utcnow() -> datetime:
    """Timezone-aware UTC now (portable Python-side default)."""
    return datetime.now(timezone.utc)


class RefinementTurn(Base):
    __tablename__ = "refinement_turns"

    id: Mapped[int] = mapped_column(primary_key=True)

    # Many turns per ProcessedContent (deliberately NOT unique, unlike
    # generated_audio) — the whole point is a history.
    processed_content_id: Mapped[int] = mapped_column(
        ForeignKey("processed_content.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )

    # Which output this thread refines. Only SUMMARIZE / EXPLAIN are valid; the
    # enum is shared so the stored strings match the API contract exactly (see the
    # ``values_callable`` note on ``GeneratedAudio.output_mode``).
    output_mode: Mapped[OutputMode] = mapped_column(
        Enum(
            OutputMode,
            name="outputmode",
            values_callable=lambda enum_cls: [member.value for member in enum_cls],
        ),
        nullable=False,
    )

    # Position within this (document, mode) thread. 0 = the baseline output as
    # first generated; 1..n = successive refinements.
    turn_index: Mapped[int] = mapped_column(Integer, nullable=False)

    # What the user asked for, verbatim. NULL when no instruction produced this
    # turn — the baseline, and restores.
    instruction: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Set when this turn is a RESTORE of an earlier one: the turn_index that was
    # restored. Restoring appends rather than truncating, so going back is itself
    # part of the auditable history and nothing is ever destroyed.
    #
    # This is a separate column rather than a synthetic ``instruction`` string on
    # purpose: ``instruction`` is replayed into the model's prompt as the user's
    # own words, and "Restored version 2" is not an editing instruction — feeding
    # it back would mislead the model on the next turn.
    restored_from_turn_index: Mapped[int | None] = mapped_column(
        Integer, nullable=True
    )

    # The full output produced by this turn (not a diff) — so any point in the
    # timeline can be shown or restored without replaying anything.
    result: Mapped[str] = mapped_column(Text, nullable=False)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        server_default=func.now(),
    )

    # --- relationship ---
    processed_content: Mapped["ProcessedContent"] = relationship(
        "ProcessedContent",
        back_populates="refinement_turns",
    )

    __table_args__ = (
        # Every read is "the thread for this document and mode, in order".
        Index(
            "ix_refinement_turns_thread",
            "processed_content_id",
            "output_mode",
            "turn_index",
        ),
    )

    @property
    def is_baseline(self) -> bool:
        """True only for the originally generated output at the head of the thread."""
        return self.turn_index == 0

    @property
    def is_restore(self) -> bool:
        """True when this turn re-instated an earlier version."""
        return self.restored_from_turn_index is not None

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return (
            f"<RefinementTurn id={self.id} pc={self.processed_content_id} "
            f"mode={self.output_mode} turn={self.turn_index}>"
        )
