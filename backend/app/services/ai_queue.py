"""Global priority-aware concurrency queue for heavy local AI & TTS tasks.

Prevents multiple simultaneous Ollama / VLM / Study / Audio jobs across
different documents from thrashing CPU threads or GPU VRAM at the same time:

- ``llm`` lane (capacity 1): Ollama/VLM generation, summarization, explanation,
  refinement, image description, document Q&A, study packs, diagrams, code
  study, and podcast scripting.
- ``tts`` lane (capacity 1): Audio synthesis on hardware where TTS runs alongside
  non-strict-sequential LLM execution without VRAM eviction. When a profile is
  ``strict_sequential=True`` or uses CUDA TTS, ``audio/pipeline.py`` acquires the
  ``"llm"`` lane so heavy LLM calls never collide with Kokoro VRAM/CPU load.

Interactive requests (chat, diagram, study pack, inline rewrite, `priority=0`)
jump ahead of queued background batch work (`priority=1`), while thread-local
re-entrancy ensures nested calls on the same thread (e.g., Audio -> Summarize,
or an endpoint calling ``ollama_client``) never deadlock.
"""

from __future__ import annotations

import logging
import threading
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Iterator, Literal

from app.services import job_progress

logger = logging.getLogger(__name__)

LaneName = Literal["llm", "tts"]
_VALID_LANES: tuple[LaneName, ...] = ("llm", "tts")

_HELD = threading.local()
_LOCK = threading.Lock()
_SEQ = 0


@dataclass
class _Waiter:
    priority: int
    seq: int
    label: str
    progress_id: int | None
    event: threading.Event = field(default_factory=threading.Event)
    granted: bool = False
    cancelled: bool = False
    saved_stage: str | None = None


@dataclass
class _LaneState:
    busy: bool = False
    active_label: str | None = None
    active_progress_id: int | None = None
    waiters: list[_Waiter] = field(default_factory=list)


_LANES: dict[LaneName, _LaneState] = {
    "llm": _LaneState(),
    "tts": _LaneState(),
}


def _held_depths() -> dict[LaneName, int]:
    depths = getattr(_HELD, "depths", None)
    if depths is None:
        depths = {"llm": 0, "tts": 0}
        _HELD.depths = depths
    return depths


def _sort_waiters(lane: _LaneState) -> None:
    lane.waiters.sort(key=lambda w: (w.priority, w.seq))


def _collect_queue_updates_locked(lane: _LaneState) -> list[tuple[int, int, str | None, _Waiter]]:
    _sort_waiters(lane)
    updates: list[tuple[int, int, str | None, _Waiter]] = []
    pos = 0
    for w in lane.waiters:
        if w.cancelled:
            continue
        pos += 1
        if w.progress_id is not None:
            updates.append((w.progress_id, pos, lane.active_label, w))
    return updates


def _apply_queue_updates(updates: list[tuple[int, int, str | None, _Waiter]]) -> None:
    for pc_id, pos, waiting_for, waiter in updates:
        prior = job_progress.set_queued(pc_id, pos, waiting_for)
        if prior is not None and waiter.saved_stage is None:
            waiter.saved_stage = prior


def _grant_next_locked(lane: _LaneState) -> list[tuple[int, int, str | None, _Waiter]]:
    _sort_waiters(lane)
    while lane.waiters:
        nxt = lane.waiters.pop(0)
        if nxt.cancelled or (nxt.progress_id is not None and job_progress.is_cancelled(nxt.progress_id)):
            nxt.cancelled = True
            nxt.event.set()
            continue
        nxt.granted = True
        lane.busy = True
        lane.active_label = nxt.label
        lane.active_progress_id = nxt.progress_id
        nxt.event.set()
        return _collect_queue_updates_locked(lane)
    lane.busy = False
    lane.active_label = None
    lane.active_progress_id = None
    return []


@contextmanager
def slot(
    lane: LaneName = "llm",
    *,
    priority: int = 1,
    label: str = "AI task",
    progress_id: int | None = None,
) -> Iterator[None]:
    """Acquire an exclusive execution slot in ``lane`` (re-entrant on same thread)."""
    if lane not in _VALID_LANES:
        raise ValueError(f"Unknown ai_queue lane: {lane!r}")

    job_progress.raise_if_cancelled(progress_id)

    depths = _held_depths()
    if depths[lane] > 0:
        depths[lane] += 1
        try:
            yield
        finally:
            depths[lane] -= 1
        return

    global _SEQ
    waiter: _Waiter | None = None
    acquired_directly = False
    queue_updates: list[tuple[int, int, str | None, _Waiter]] = []

    with _LOCK:
        st = _LANES[lane]
        if not st.busy:
            st.busy = True
            st.active_label = label
            st.active_progress_id = progress_id
            acquired_directly = True
        else:
            _SEQ += 1
            waiter = _Waiter(
                priority=int(priority),
                seq=_SEQ,
                label=label,
                progress_id=progress_id,
            )
            st.waiters.append(waiter)
            queue_updates = _collect_queue_updates_locked(st)

    if queue_updates:
        _apply_queue_updates(queue_updates)

    if not acquired_directly:
        assert waiter is not None

        def _abort_wait() -> None:
            waiter.cancelled = True
            waiter.event.set()

        if progress_id is not None:
            job_progress.register_abort(progress_id, _abort_wait)

        try:
            while True:
                waiter.event.wait(timeout=0.5)
                if job_progress.is_cancelled(progress_id) or waiter.cancelled:
                    raise job_progress.JobCancelledError("Cancelled by user.")
                if waiter.granted:
                    break
        except BaseException:
            handed_off_updates: list[tuple[int, int, str | None, _Waiter]] = []
            with _LOCK:
                st = _LANES[lane]
                if waiter in st.waiters:
                    st.waiters.remove(waiter)
                waiter.cancelled = True
                if waiter.granted:
                    # Slot was transferred to us before cancellation was observed; release it.
                    handed_off_updates = _grant_next_locked(st)
                elif st.busy:
                    handed_off_updates = _collect_queue_updates_locked(st)
            if handed_off_updates:
                _apply_queue_updates(handed_off_updates)
            raise
        finally:
            if progress_id is not None:
                job_progress.clear_abort(progress_id)

        if progress_id is not None:
            job_progress.mark_dequeued(progress_id, waiter.saved_stage or label)

    depths[lane] += 1
    try:
        yield
    finally:
        depths[lane] -= 1
        release_updates: list[tuple[int, int, str | None, _Waiter]] = []
        with _LOCK:
            st = _LANES[lane]
            release_updates = _grant_next_locked(st)
        if release_updates:
            _apply_queue_updates(release_updates)


def status_snapshot() -> dict[str, dict[str, object]]:
    """Return a diagnostic snapshot of active & queued jobs across both lanes."""
    with _LOCK:
        out: dict[str, dict[str, object]] = {}
        for name, st in _LANES.items():
            active_waiters = [w for w in st.waiters if not w.cancelled]
            out[name] = {
                "busy": st.busy,
                "active_label": st.active_label,
                "active_progress_id": st.active_progress_id,
                "queued_count": len(active_waiters),
            }
        return out


def reset() -> None:
    """Clear all queue state (intended exclusively for unit test isolation)."""
    with _LOCK:
        for st in _LANES.values():
            for w in st.waiters:
                w.cancelled = True
                w.event.set()
            st.busy = False
            st.active_label = None
            st.active_progress_id = None
            st.waiters.clear()
