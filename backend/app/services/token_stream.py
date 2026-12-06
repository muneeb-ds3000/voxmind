"""Live text from a running generation, so the page can show it as it arrives.

Summarizing a long document takes over a minute, and none of that can be made
faster — the ceiling is the model's decode rate. What *can* change is that the
user watches it happen instead of watching a bar. First text lands in about two
seconds rather than at the end.

Deliberately shaped like ``job_progress``: in-memory, keyed by
``ProcessedContent`` id, never persisted, never migrated. This is a view of
something happening right now, not a record of it — the finished text goes to
the database exactly as before, through exactly the same code. If a client never
connects, or the stream breaks, the generation is unaffected and the result
still lands. Streaming is an observer here, not a delivery mechanism, which is
what keeps it from becoming a second way for work to succeed or fail.

Everything is local: the producer is the background task in this process and the
consumer is the browser on the same machine. No connection leaves the device.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Iterator
from dataclasses import dataclass, field

# One consumer waking on one producer, so a Condition rather than a busy poll.
_lock = threading.Condition()


@dataclass
class _Stream:
    """Text produced so far, and whether the producer has finished."""

    chunks: list[str] = field(default_factory=list)
    done: bool = False
    error: str | None = None
    finished_at: float | None = None


_streams: dict[int, _Stream] = {}
_FINISHED_TTL_SECONDS = 300.0
_MAX_STREAMS = 128

# A reader that has caught up waits this long before rechecking. Only reached if
# the producer stops notifying (a crashed worker), so it bounds how long a dead
# stream holds a connection rather than pacing the normal case.
_WAIT_SECONDS = 5.0


def _prune_locked(now: float | None = None) -> None:
    """Caller must hold ``_lock``."""
    ts = time.monotonic() if now is None else now
    expired = [
        k
        for k, s in _streams.items()
        if s.finished_at is not None and (ts - s.finished_at) > _FINISHED_TTL_SECONDS
    ]
    for k in expired:
        _streams.pop(k, None)
    if len(_streams) > _MAX_STREAMS:
        finished = sorted(
            ((s.finished_at or 0.0, k) for k, s in _streams.items() if s.finished_at is not None)
        )
        for _, k in finished[: max(0, len(_streams) - _MAX_STREAMS)]:
            _streams.pop(k, None)


def start(processed_content_id: int) -> None:
    """Begin a stream, discarding any previous one for this record."""
    with _lock:
        _prune_locked()
        _streams[processed_content_id] = _Stream()
        _lock.notify_all()


def publish(processed_content_id: int, delta: str) -> None:
    """Append newly generated text. Silently ignored if nothing is streaming."""
    if not delta:
        return
    with _lock:
        stream = _streams.get(processed_content_id)
        if stream is None or stream.done:
            return
        stream.chunks.append(delta)
        _lock.notify_all()


def finish(processed_content_id: int, error: str | None = None) -> None:
    """Mark the stream complete. Readers get the rest, then stop."""
    with _lock:
        stream = _streams.get(processed_content_id)
        if stream is None:
            return
        now = time.monotonic()
        stream.done = True
        stream.error = error
        stream.finished_at = now
        _prune_locked(now)
        _lock.notify_all()


def clear(processed_content_id: int) -> None:
    """Drop a stream. Safe for one that was never started."""
    with _lock:
        _streams.pop(processed_content_id, None)


def is_active(processed_content_id: int) -> bool:
    with _lock:
        stream = _streams.get(processed_content_id)
        return stream is not None and not stream.done


#: How long a reader waits for a stream that has not been registered yet.
#:
#: The client necessarily starts the job and then connects, but the job runs in
#: a background task that begins only after the POST response is sent — so a
#: fast client connects first and would otherwise be told "nothing here" and
#: give up microseconds before the text starts. Measured: the reader arrived
#: ~0.3s ahead of the producer.
_START_GRACE_SECONDS = 15.0


def follow(processed_content_id: int) -> Iterator[tuple[str, str | None]]:
    """Yield ``(delta, error)`` until the generation finishes.

    Late joiners get everything so far in one piece, so refreshing mid-job shows
    the text already produced rather than only what happens next.

    Ends when the producer finishes, or when no stream appears within the grace
    period — so asking about a job that already completed does not hang.
    """
    sent = 0
    deadline = time.monotonic() + _START_GRACE_SECONDS

    with _lock:
        while processed_content_id not in _streams:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return
            _lock.wait(timeout=remaining)

    while True:
        with _lock:
            stream = _streams.get(processed_content_id)
            if stream is None:
                return

            while len(stream.chunks) == sent and not stream.done:
                # Waiting releases the lock, so the producer can append.
                if not _lock.wait(timeout=_WAIT_SECONDS):
                    if _streams.get(processed_content_id) is not stream:
                        return  # replaced by a newer run

            pending = "".join(stream.chunks[sent:])
            sent = len(stream.chunks)
            done, error = stream.done, stream.error

        if pending:
            yield pending, None
        if done:
            if error:
                yield "", error
            return
