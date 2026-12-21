"""A small in-process rate limiter for the unauthenticated surface.

Guards OTP issuance and the contact form against a script hammering them. It is
deliberately **in-memory**: VoxMind is a local-first, single-server application
(Impl. Ref. §9), so pulling in Redis for this would add a network dependency and
a second service to run — for a limiter protecting one process. If the documented
scale-out path is ever taken, this is the seam to swap.

Honest boundary: because the window lives in process memory, restarting the
server resets it, and a multi-worker deployment would keep one window per worker.
That is acceptable for its purpose — slowing down abuse — and it is not, and must
not be treated as, an authentication control.
"""

from __future__ import annotations

import threading
import time
from collections import defaultdict, deque


class SlidingWindowLimiter:
    """Allows at most ``limit`` hits per ``window_seconds`` for each key."""

    def __init__(self, limit: int, window_seconds: int) -> None:
        self._limit = limit
        self._window = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def check(self, key: str) -> tuple[bool, int]:
        """Record a hit for ``key``.

        Returns ``(allowed, retry_after_seconds)``. When the caller is over the
        limit nothing is recorded, so a blocked client cannot push its own
        window further out by continuing to hammer the endpoint.
        """
        now = time.monotonic()
        cutoff = now - self._window
        with self._lock:
            hits = self._hits[key]
            while hits and hits[0] <= cutoff:
                hits.popleft()
            if len(hits) >= self._limit:
                retry_after = int(hits[0] + self._window - now) + 1
                return False, max(retry_after, 1)
            hits.append(now)
            return True, 0

    def is_limited(self, key: str) -> tuple[bool, int]:
        """Inspect whether ``key`` is currently over the limit without recording a hit."""
        now = time.monotonic()
        cutoff = now - self._window
        with self._lock:
            hits = self._hits[key]
            while hits and hits[0] <= cutoff:
                hits.popleft()
            if len(hits) >= self._limit:
                retry_after = int(hits[0] + self._window - now) + 1
                return True, max(retry_after, 1)
            return False, 0

    def record(self, key: str) -> None:
        """Record a hit (e.g. a failed credential attempt) for ``key``."""
        now = time.monotonic()
        cutoff = now - self._window
        with self._lock:
            hits = self._hits[key]
            while hits and hits[0] <= cutoff:
                hits.popleft()
            if len(hits) < self._limit:
                hits.append(now)

    def reset(self, key: str | None = None) -> None:
        """Clear one key, or every key. Used by tests."""
        with self._lock:
            if key is None:
                self._hits.clear()
            else:
                self._hits.pop(key, None)


def client_ip(request) -> str:
    """Best-effort client identity for rate limiting.

    Trusts ``X-Forwarded-For`` only for its first entry, and falls back to the
    socket address. This identifies a caller for throttling; it is never used
    for authorization, so spoofing it gains nothing but a fresh window.
    """
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"
