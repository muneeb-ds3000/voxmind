"""Pydantic schemas for the refinement conversation (§12.9).

Response shapes only. A thread is identified by the file plus the output mode, so
Summarize and Explain each have their own independent conversation.
"""

from __future__ import annotations

from datetime import datetime, timezone

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.config import settings
from app.models.enums import OutputMode


def _aware(value: datetime | None) -> datetime | None:
    """Attach UTC to naive timestamps (SQLite returns naive; we store UTC)."""
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


class RefineRequest(BaseModel):
    """A single instruction, e.g. "make this shorter" or "use bullet points"."""

    instruction: str = Field(min_length=1, max_length=settings.REFINE_MAX_INSTRUCTION_CHARS)

    @field_validator("instruction")
    @classmethod
    def _not_blank(cls, v: str) -> str:
        text = v.strip()
        if not text:
            raise ValueError("Instruction must not be blank.")
        return text


class RefinementTurnRead(BaseModel):
    """One exchange in the thread.

    ``instruction`` is null when nobody typed anything — the baseline (the output
    as first generated) and restores. ``restored_from_turn_index`` distinguishes
    the two and tells the UI which version was re-instated.
    """

    model_config = ConfigDict(from_attributes=True)

    id: int
    turn_index: int
    instruction: str | None
    restored_from_turn_index: int | None
    result: str
    created_at: datetime

    @field_validator("created_at")
    @classmethod
    def _ensure_aware(cls, v: datetime) -> datetime:
        return _aware(v)


class RefinementThread(BaseModel):
    """The whole conversation for one (file, mode) pair.

    ``available`` is false on tiers with no instruction-following model, where
    ``reason`` carries the same honest message the endpoint returns — so the UI can
    disable the box and explain why rather than letting the user hit an error.
    """

    file_id: int
    mode: OutputMode
    available: bool
    reason: str | None = None
    turns: list[RefinementTurnRead]
    current: str | None


class RewriteSelectionRequest(BaseModel):
    """Inline selection AI rewrite request."""

    mode: OutputMode
    selection: str = Field(..., min_length=1, max_length=12_000)
    instruction: str = Field(..., min_length=1, max_length=settings.REFINE_MAX_INSTRUCTION_CHARS)
    context_before: str | None = Field(default=None, max_length=2_000)
    context_after: str | None = Field(default=None, max_length=2_000)

    @field_validator("selection", "instruction")
    @classmethod
    def _not_blank_text(cls, v: str) -> str:
        text = v.strip()
        if not text:
            raise ValueError("Field must not be blank.")
        return text


class RewriteSelectionResponse(BaseModel):
    """Rewritten excerpt returned for preview/apply inside the editor."""

    rewritten: str
