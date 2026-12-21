"""Step progress for long-running jobs (§5.14).

The status endpoint used to report only a state name, so the UI could say
"Thinking" but never how far along. This adds real step counts **where real steps
exist** — and deliberately reports nothing where they do not.

That distinction is the whole design. A long document is summarized chunk by
chunk, and audio is synthesized segment by segment, so those have genuine
countable units. A short document is a single blocking model call: there is no
second unit to count, and inventing a percentage that creeps forward on a timer
would be a lie the user can catch the moment it stalls at 90%. Jobs with one step
report no progress, and the UI falls back to an indeterminate bar.

State lives in memory, keyed by ``processed_content_id``. That is correct rather
than lazy: the work runs in ``BackgroundTasks``, in this same process, and the
progress of a job that died with the process is meaningless — a restart should
show nothing, not a stale 40%. Nothing here is persisted or migrated.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass

from app.services import event_bus


def _emit_snapshot(processed_content_id: int, job: "JobProgress") -> None:
    """Publish a lightweight snapshot to the multiplexed SSE bus (never blocks)."""
    pc_id = int(processed_content_id)
    owner_id = _owners.get(pc_id)
    file_id = _file_ids.get(pc_id)
    event_bus.publish(
        "job_progress",
        {
            "processed_content_id": pc_id,
            "file_id": file_id,
            "stage": job.stage,
            "current": job.current,
            "total": job.total,
            "determinate": job.determinate,
            "done": job.done,
            "cancelled": job.cancelled,
            "queued": job.queued,
            "queue_position": job.queue_position,
            "waiting_for": job.waiting_for,
            "elapsed_seconds": round(job.elapsed_seconds, 2),
            "eta_seconds": job.eta_seconds,
        },
        user_id=owner_id,
    )

# One entry per in-flight job. A dict rather than a cache: entries are removed
# when the job ends, so it cannot grow without bound.
_jobs: dict[int, "JobProgress"] = {}
_owners: dict[int, int] = {}
_file_ids: dict[int, int] = {}
_deleted_ids: dict[int, float] = {}
_abort_callbacks: dict[int, Callable[[], None]] = {}
_FINISHED_TTL_SECONDS = 300.0
_DELETED_TTL_SECONDS = 600.0
_MAX_JOBS = 256
_ACTIVE_JOB_ID: ContextVar[int | None] = ContextVar("voxmind_active_job_id", default=None)

# BackgroundTasks may run on a worker thread, so mutation is guarded. The
# critical sections are a few field writes — contention is not a concern.
_lock = threading.RLock()


def set_owner(
    processed_content_id: int,
    user_id: int | None,
    *,
    file_id: int | None = None,
) -> None:
    """Associate a job with its owning ``user_id`` (and optional ``file_id``) for SSE."""
    with _lock:
        pc_id = int(processed_content_id)
        if user_id is not None:
            _owners[pc_id] = int(user_id)
        if file_id is not None:
            _file_ids[pc_id] = int(file_id)


class JobCancelledError(RuntimeError):
    """Raised cooperatively inside a background worker when a user cancels a job."""


def _prune_locked(now: float | None = None) -> None:
    """Caller must hold ``_lock``."""
    ts = time.monotonic() if now is None else now
    expired = [
        k
        for k, job in _jobs.items()
        if job.finished_at is not None and (ts - job.finished_at) > _FINISHED_TTL_SECONDS
    ]
    for k in expired:
        _jobs.pop(k, None)
        _owners.pop(k, None)
        _file_ids.pop(k, None)
    stale_deleted = [
        k for k, deleted_ts in _deleted_ids.items() if (ts - deleted_ts) > _DELETED_TTL_SECONDS
    ]
    for k in stale_deleted:
        _deleted_ids.pop(k, None)
    if len(_jobs) > _MAX_JOBS:
        finished = sorted(
            ((job.finished_at or 0.0, k) for k, job in _jobs.items() if job.finished_at is not None)
        )
        for _, k in finished[: max(0, len(_jobs) - _MAX_JOBS)]:
            _jobs.pop(k, None)
            _owners.pop(k, None)
            _file_ids.pop(k, None)


@dataclass
class JobProgress:
    """How far a job has got, and since when."""

    stage: str          # user-facing label, e.g. "Summarizing"
    current: int        # completed units
    total: int          # total units; > 1 only when genuinely countable
    started_at: float   # monotonic seconds, for elapsed time
    # Set once by ``finish``: how long the job took, frozen. ``None`` while it
    # is still running, which is also how the UI tells the two apart.
    finished_seconds: float | None = None
    finished_at: float | None = None
    cancelled: bool = False
    work_started_at: float | None = None
    last_unit_at: float | None = None
    ema_unit_seconds: float | None = None
    queued: bool = False
    queue_position: int = 0
    waiting_for: str | None = None

    @property
    def elapsed_seconds(self) -> float:
        """Time since the start, or the final duration once finished."""
        if self.finished_seconds is not None:
            return self.finished_seconds
        return max(0.0, time.monotonic() - self.started_at)

    @property
    def done(self) -> bool:
        return self.finished_seconds is not None

    @property
    def determinate(self) -> bool:
        """True only when there is more than one unit to count.

        A one-step job is honestly indeterminate: reporting 0/1 then 1/1 would
        render as a bar that sits at zero and then jumps to done.
        """
        return self.total > 1

    @property
    def eta_seconds(self) -> float | None:
        """Moving-average estimated remaining seconds for active multi-unit jobs."""
        if (
            self.done
            or self.queued
            or not self.determinate
            or self.current <= 0
            or self.current >= self.total
        ):
            return None
        now = time.monotonic()
        work_start = self.work_started_at if self.work_started_at is not None else self.started_at
        elapsed_work = max(0.05, now - work_start)
        avg = elapsed_work / float(self.current)
        if self.ema_unit_seconds is None or self.current < 2:
            rate = avg
        else:
            rate = 0.65 * self.ema_unit_seconds + 0.35 * avg
        last_tick = self.last_unit_at if self.last_unit_at is not None else work_start
        in_flight = max(0.0, now - last_tick)
        est = rate * float(self.total - self.current) - min(in_flight, rate * 0.85)
        return round(max(1.0, est), 1)


def start(processed_content_id: int, stage: str, total: int = 1) -> None:
    """Begin tracking a job, replacing any previous entry for this record."""
    now = time.monotonic()
    with _lock:
        _prune_locked(now)
        _deleted_ids.pop(processed_content_id, None)
        _abort_callbacks.pop(processed_content_id, None)
        job = JobProgress(
            stage=stage,
            current=0,
            total=max(1, total),
            started_at=now,
            work_started_at=now,
            last_unit_at=now,
        )
        _jobs[processed_content_id] = job
    _emit_snapshot(processed_content_id, job)


def ensure_started(processed_content_id: int, stage: str, total: int = 1) -> None:
    """Start tracking only if no active (in-flight) job exists for this record.

    Replaces any finished entry from an earlier job so stale durations never bleed
    into a newly scheduled run, while preserving ``started_at`` if the endpoint
    already initialized the entry moments before the background task started.
    """
    now = time.monotonic()
    with _lock:
        _prune_locked(now)
        job = _jobs.get(processed_content_id)
        if job is None or job.finished_seconds is not None:
            _jobs[processed_content_id] = JobProgress(
                stage=stage,
                current=0,
                total=max(1, total),
                started_at=now,
                work_started_at=now,
                last_unit_at=now,
            )


def configure(processed_content_id: int, stage: str, total: int = 1) -> None:
    """Set stage and unit count without resetting the clock if already running.

    If no active job exists (e.g. a finished entry or direct service call), starts
    a fresh entry. Keeps ``total=1`` honest (``determinate == False``) while
    recording real elapsed time and enabling ``finish()`` duration badges.
    """
    norm_total = max(1, total)
    now = time.monotonic()
    with _lock:
        _prune_locked(now)
        job = _jobs.get(processed_content_id)
        if job is None or job.finished_seconds is not None:
            _jobs[processed_content_id] = JobProgress(
                stage=stage,
                current=0,
                total=norm_total,
                started_at=now,
                work_started_at=now,
                last_unit_at=now,
            )
            return
        job.stage = stage
        job.total = norm_total
        job.current = min(job.current, norm_total)
        if job.current == 0:
            # Exclude setup/queue wait time from per-unit ETA once units begin.
            job.work_started_at = now
            job.last_unit_at = now
            job.ema_unit_seconds = None


def advance(processed_content_id: int, by: int = 1) -> None:
    """Mark ``by`` more units complete. Never exceeds the declared total."""
    now = time.monotonic()
    snap: JobProgress | None = None
    with _lock:
        job = _jobs.get(processed_content_id)
        if job is not None:
            prev_ts = job.last_unit_at or job.work_started_at or job.started_at
            dt = max(0.01, now - prev_ts)
            steps = max(1, by)
            unit_time = dt / float(steps)
            if job.ema_unit_seconds is None:
                job.ema_unit_seconds = unit_time
            else:
                alpha = 0.35
                job.ema_unit_seconds = (
                    alpha * unit_time + (1.0 - alpha) * job.ema_unit_seconds
                )
            job.last_unit_at = now
            job.current = min(job.total, job.current + by)
            snap = job
    if snap is not None:
        _emit_snapshot(processed_content_id, snap)


def set_stage(processed_content_id: int, stage: str) -> None:
    """Rename the current phase without disturbing the counts."""
    snap: JobProgress | None = None
    with _lock:
        job = _jobs.get(processed_content_id)
        if job is not None:
            job.stage = stage
            snap = job
    if snap is not None:
        _emit_snapshot(processed_content_id, snap)


def set_queued(
    processed_content_id: int,
    position: int,
    waiting_for: str | None = None,
) -> str | None:
    """Mark an in-flight job as waiting behind an active global queue slot.

    Returns the pre-queue stage label on the first transition into the queue so
    callers can restore it cleanly once dequeued.
    """
    norm_pos = max(1, int(position))
    wait_label = (waiting_for or "").strip() or None
    queue_msg = (
        f"Queued (#{norm_pos}) — waiting for {wait_label}"
        if wait_label
        else f"Queued (#{norm_pos}) — waiting for active AI job"
    )
    with _lock:
        job = _jobs.get(processed_content_id)
        if job is None or job.finished_seconds is not None:
            return None
        prev_stage = None if job.queued else job.stage
        job.queued = True
        job.queue_position = norm_pos
        job.waiting_for = wait_label
        job.stage = queue_msg
        return prev_stage


def mark_dequeued(
    processed_content_id: int,
    stage: str | None = None,
) -> None:
    """Clear queued flags and start the active per-unit work clock."""
    now = time.monotonic()
    with _lock:
        job = _jobs.get(processed_content_id)
        if job is None or job.finished_seconds is not None:
            return
        job.queued = False
        job.queue_position = 0
        job.waiting_for = None
        if stage:
            job.stage = stage
        job.work_started_at = now
        job.last_unit_at = now
        job.ema_unit_seconds = None


def add_total(processed_content_id: int, delta: int) -> None:
    """Expand the declared total when extra dynamic steps (e.g. tree-reduce) are scheduled."""
    if delta <= 0:
        return
    with _lock:
        job = _jobs.get(processed_content_id)
        if job is not None and job.finished_seconds is None:
            job.total += delta


def get(processed_content_id: int) -> JobProgress | None:
    """Current progress, or ``None`` when nothing is being tracked."""
    with _lock:
        return _jobs.get(processed_content_id)


def clear(processed_content_id: int) -> None:
    """Stop tracking. Safe to call for a job that was never started."""
    with _lock:
        _abort_callbacks.pop(processed_content_id, None)
        _jobs.pop(processed_content_id, None)
        _owners.pop(processed_content_id, None)
        _file_ids.pop(processed_content_id, None)


def discard_if_unfinished(processed_content_id: int) -> None:
    """Drop a job unless it completed — the ``finally`` counterpart to ``finish``.

    A job that ended badly must not leave a bar frozen part-way, but one that
    succeeded should keep its duration to report. Calling ``clear`` in a blanket
    ``finally`` would erase both.
    """
    with _lock:
        _abort_callbacks.pop(processed_content_id, None)
        job = _jobs.get(processed_content_id)
        if job is not None and job.finished_seconds is None:
            _jobs.pop(processed_content_id, None)


def finish(processed_content_id: int) -> None:
    """Mark the job complete, keeping how long it took.

    ``clear`` throws the timing away, which meant the one number a user actually
    wants — "that took 90 seconds" — existed for the whole job and then vanished
    at the moment it became meaningful. This freezes the elapsed time instead,
    so the UI can report the result rather than only the wait.

    Still in-memory and still not persisted: it is feedback about something that
    just happened, not a record. A restart forgetting it is correct.
    """
    snap: JobProgress | None = None
    with _lock:
        _abort_callbacks.pop(processed_content_id, None)
        job = _jobs.get(processed_content_id)
        if job is None:
            return
        now = time.monotonic()
        job.queued = False
        job.queue_position = 0
        job.waiting_for = None
        job.finished_seconds = job.elapsed_seconds
        job.finished_at = now
        job.current = job.total
        _prune_locked(now)
        snap = job
    if snap is not None:
        _emit_snapshot(processed_content_id, snap)


def current_job_id() -> int | None:
    """Return the active ``processed_content_id`` bound in the current worker context."""
    return _ACTIVE_JOB_ID.get()


@contextmanager
def job_scope(processed_content_id: int):
    """Bind ``processed_content_id`` to contextvar so inner helpers support cancellation."""
    token = _ACTIVE_JOB_ID.set(int(processed_content_id))
    try:
        yield
    finally:
        clear_abort(processed_content_id)
        _ACTIVE_JOB_ID.reset(token)


def register_abort(processed_content_id: int | None, fn: Callable[[], None]) -> None:
    """Register an active stream/socket close callback for immediate cancellation."""
    if processed_content_id is None or not callable(fn):
        return
    trigger_now = False
    with _lock:
        job = _jobs.get(processed_content_id)
        if job is not None and job.cancelled:
            trigger_now = True
        else:
            _abort_callbacks[processed_content_id] = fn
    if trigger_now:
        try:
            fn()
        except Exception:
            pass


def clear_abort(processed_content_id: int | None) -> None:
    """Remove any registered abort callback once an I/O stream exits."""
    if processed_content_id is None:
        return
    with _lock:
        _abort_callbacks.pop(processed_content_id, None)


def request_cancel(processed_content_id: int) -> bool:
    """Signal cancellation for ``processed_content_id`` and abort any open stream."""
    cb: Callable[[], None] | None = None
    active = False
    with _lock:
        job = _jobs.get(processed_content_id)
        if job is not None and job.finished_seconds is None:
            job.cancelled = True
            job.stage = "Cancelling…"
            active = True
        cb = _abort_callbacks.pop(processed_content_id, None)
    if cb is not None:
        try:
            cb()
        except Exception:
            pass
    return active


def mark_deleted(processed_content_id: int) -> None:
    """Cancel any in-flight worker for a deleted record and tombstone its ID.

    Unlike ``clear()``, keeping a short-lived tombstone ensures a background task
    still running when the DB row and storage folder are deleted immediately
    observes ``is_cancelled(pc_id) == True`` instead of recreating orphan files.
    """
    pc_id = int(processed_content_id)
    request_cancel(pc_id)
    with _lock:
        _deleted_ids[pc_id] = time.monotonic()
        _abort_callbacks.pop(pc_id, None)
        _jobs.pop(pc_id, None)
        _owners.pop(pc_id, None)
        _file_ids.pop(pc_id, None)


def is_cancelled(processed_content_id: int | None = None) -> bool:
    """Return True if the specified (or context-scoped) job has been cancelled."""
    pc_id = processed_content_id if processed_content_id is not None else _ACTIVE_JOB_ID.get()
    if pc_id is None:
        return False
    with _lock:
        if pc_id in _deleted_ids:
            return True
        job = _jobs.get(pc_id)
        return bool(job is not None and job.cancelled)


def raise_if_cancelled(processed_content_id: int | None = None) -> None:
    """Raise ``JobCancelledError`` when the current job was cancelled."""
    if is_cancelled(processed_content_id):
        raise JobCancelledError("Cancelled by user.")
