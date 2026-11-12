"""Database access for the refinement conversation (``crud/refinement.py``).

One thread per (``ProcessedContent``, ``OutputMode``). ``turn_index`` 0 is the
baseline — the output as first generated — and is seeded lazily the first time a
document is refined, so the timeline is complete without the generation path
having to know this feature exists.

Every accepted turn also writes the live ``summary``/``explanation`` column, so
the display, audio, and export paths keep reading the single place they always
have while these rows accumulate beside them as history.
"""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.enums import OutputMode
from app.models.processed_content import ProcessedContent
from app.models.refinement_turn import RefinementTurn
from app.services.audio import narration_prefs

# Which column each output mode keeps its live output in.
_LIVE_COLUMN = {
    OutputMode.FULL_TEXT: "extracted_text",
    OutputMode.SUMMARIZE: "summary",
    OutputMode.EXPLAIN: "explanation",
}
_STAMP_COLUMN = {
    OutputMode.SUMMARIZE: "summary_generated_at",
    OutputMode.EXPLAIN: "explanation_generated_at",
}


def refinable_modes() -> tuple[OutputMode, ...]:
    """The modes that can be refined by the AI — FULL_TEXT is only edited by hand."""
    return (OutputMode.SUMMARIZE, OutputMode.EXPLAIN)


def live_output(pc: ProcessedContent, mode: OutputMode) -> str | None:
    """The current text for ``mode`` (the column the rest of the app reads)."""
    return getattr(pc, _LIVE_COLUMN[mode], None)


def _apply_live_update(pc: ProcessedContent, mode: OutputMode, text: str) -> None:
    """Promote ``text`` onto the live column and update mode-specific freshness/mutes."""
    setattr(pc, _LIVE_COLUMN[mode], text)
    if mode in _STAMP_COLUMN:
        setattr(pc, _STAMP_COLUMN[mode], datetime.now(timezone.utc))
        if mode is OutputMode.SUMMARIZE:
            narration_prefs.mark_study_pack_dirty_if_unhashed(pc)
    elif mode is OutputMode.FULL_TEXT:
        narration_prefs.prune_muted_lines(pc, text)
        narration_prefs.mark_full_text_edited(pc)


def list_turns(
    db: Session, processed_content_id: int, mode: OutputMode
) -> list[RefinementTurn]:
    """The whole thread in order (baseline first)."""
    return list(
        db.scalars(
            select(RefinementTurn)
            .where(
                RefinementTurn.processed_content_id == processed_content_id,
                RefinementTurn.output_mode == mode,
            )
            .order_by(RefinementTurn.turn_index)
        )
    )


def next_turn_index(db: Session, processed_content_id: int, mode: OutputMode) -> int:
    """One past the highest ``turn_index`` in this thread (0 when empty)."""
    highest = db.scalar(
        select(RefinementTurn.turn_index)
        .where(
            RefinementTurn.processed_content_id == processed_content_id,
            RefinementTurn.output_mode == mode,
        )
        .order_by(RefinementTurn.turn_index.desc())
        .limit(1)
    )
    return 0 if highest is None else highest + 1


def ensure_baseline(
    db: Session, pc: ProcessedContent, mode: OutputMode
) -> RefinementTurn | None:
    """Record the current output as ``turn_index`` 0 if the thread is empty.

    Called before the first refinement so the history shows where it started.
    Returns ``None`` when a baseline already exists or there is nothing to record.
    """
    if next_turn_index(db, pc.id, mode) != 0:
        return None
    current = (live_output(pc, mode) or "").strip()
    if not current:
        return None
    return _append(db, pc.id, mode, turn_index=0, instruction=None, result=current)


def add_turn(
    db: Session, pc: ProcessedContent, mode: OutputMode, instruction: str, result: str
) -> RefinementTurn:
    """Append a turn and promote its result to the live column."""
    turn = _append(
        db,
        pc.id,
        mode,
        turn_index=next_turn_index(db, pc.id, mode),
        instruction=instruction,
        result=result,
    )

    _apply_live_update(pc, mode, result)
    db.add(pc)
    db.commit()
    db.refresh(turn)
    return turn


def get_turn(
    db: Session, processed_content_id: int, mode: OutputMode, turn_index: int
) -> RefinementTurn | None:
    """One turn of a thread by its index, or ``None``."""
    return db.scalar(
        select(RefinementTurn).where(
            RefinementTurn.processed_content_id == processed_content_id,
            RefinementTurn.output_mode == mode,
            RefinementTurn.turn_index == turn_index,
        )
    )


def restore_turn(
    db: Session, pc: ProcessedContent, mode: OutputMode, turn: RefinementTurn
) -> RefinementTurn:
    """Re-instate an earlier version by **appending** a new turn that carries its text.

    Deliberately additive: nothing after the restored turn is deleted, so going
    back is itself recorded and the history stays complete. ``instruction`` is left
    NULL (no one typed anything) and ``restored_from_turn_index`` records where the
    text came from — see the column's note for why this is not a synthetic
    instruction string.

    Needs no model, so it works on every tier: a Tier C machine cannot create new
    refinements but can still navigate a thread made earlier.
    """
    restored = _append(
        db,
        pc.id,
        mode,
        turn_index=next_turn_index(db, pc.id, mode),
        instruction=None,
        result=turn.result,
        restored_from_turn_index=turn.turn_index,
    )

    _apply_live_update(pc, mode, turn.result)
    db.add(pc)
    db.commit()
    db.refresh(restored)
    return restored


def clear_thread(db: Session, processed_content_id: int, mode: OutputMode) -> int:
    """Delete a thread's turns (the "start over" action). Returns rows removed.

    The live column is left alone — discarding the conversation does not discard
    the text the user currently has.
    """
    turns = list_turns(db, processed_content_id, mode)
    for turn in turns:
        db.delete(turn)
    db.commit()
    return len(turns)


def _append(
    db: Session,
    processed_content_id: int,
    mode: OutputMode,
    *,
    turn_index: int,
    instruction: str | None,
    result: str,
    restored_from_turn_index: int | None = None,
) -> RefinementTurn:
    turn = RefinementTurn(
        processed_content_id=processed_content_id,
        output_mode=mode,
        turn_index=turn_index,
        instruction=instruction,
        result=result,
        restored_from_turn_index=restored_from_turn_index,
    )
    db.add(turn)
    db.commit()
    db.refresh(turn)
    return turn
