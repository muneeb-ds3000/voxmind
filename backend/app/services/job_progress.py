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
from dataclasses import dataclass

# One entry per in-flight job. A dict rather than a cache: entries are removed
# when the job ends, so it cannot grow without bound.
_jobs: dict[int, "JobProgress"] = {}

# BackgroundTasks may run on a worker thread, so mutation is guarded. The
# critical sections are a few field writes — contention is not a concern.
_lock = threading.Lock()


@dataclass
class JobProgress:
    """How far a job has got, and since when."""

    stage: str          # user-facing label, e.g. "Summarizing"
    current: int        # completed units
    total: int          # total units; > 1 only when genuinely countable
    started_at: float   # monotonic seconds, for elapsed time

    @property
    def elapsed_seconds(self) -> float:
        return max(0.0, time.monotonic() - self.started_at)

    @property
    def determinate(self) -> bool:
        """True only when there is more than one unit to count.

        A one-step job is honestly indeterminate: reporting 0/1 then 1/1 would
        render as a bar that sits at zero and then jumps to done.
        """
        return self.total > 1


def start(processed_content_id: int, stage: str, total: int = 1) -> None:
    """Begin tracking a job, replacing any previous entry for this record."""
    with _lock:
        _jobs[processed_content_id] = JobProgress(
            stage=stage, current=0, total=max(1, total), started_at=time.monotonic()
        )


def advance(processed_content_id: int, by: int = 1) -> None:
    """Mark ``by`` more units complete. Never exceeds the declared total."""
    with _lock:
        job = _jobs.get(processed_content_id)
        if job is not None:
            job.current = min(job.total, job.current + by)


def set_stage(processed_content_id: int, stage: str) -> None:
    """Rename the current phase without disturbing the counts."""
    with _lock:
        job = _jobs.get(processed_content_id)
        if job is not None:
            job.stage = stage


def get(processed_content_id: int) -> JobProgress | None:
    """Current progress, or ``None`` when nothing is being tracked."""
    with _lock:
        return _jobs.get(processed_content_id)


def clear(processed_content_id: int) -> None:
    """Stop tracking. Safe to call for a job that was never started."""
    with _lock:
        _jobs.pop(processed_content_id, None)
