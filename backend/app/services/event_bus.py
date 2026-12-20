"""Multiplexed thread-safe Server-Sent Events (SSE) push bus.

Replaces scattered 1500ms HTTP polling loops (``/status``, ``/audio/live``) with
a single lightweight persistent SSE channel (``GET /api/events``) that broadcasts
live job progress, ETA, queue state, and progressive audio chunk readiness.
"""

from __future__ import annotations

import asyncio
import json
import queue
import threading
import time
from collections.abc import AsyncIterator, Iterator
from typing import Any

_LOCK = threading.Lock()
_SUBSCRIBERS: dict[int, list[queue.Queue[dict[str, Any]]]] = {}
_BROADCAST_SUBS: list[queue.Queue[dict[str, Any]]] = []
_MAX_QUEUE_SIZE = 128


def publish(event_type: str, payload: dict[str, Any], *, user_id: int | None = None) -> None:
    """Push an event non-blockingly to connected SSE listeners (never raises)."""
    msg = {
        "event": event_type,
        "ts": round(time.time(), 3),
        "data": payload,
    }
    with _LOCK:
        targets: list[queue.Queue[dict[str, Any]]] = list(_BROADCAST_SUBS)
        if user_id is not None:
            targets.extend(_SUBSCRIBERS.get(int(user_id), ()))
        else:
            for subs in _SUBSCRIBERS.values():
                targets.extend(subs)

    for q in targets:
        try:
            q.put_nowait(msg)
        except queue.Full:
            try:
                q.get_nowait()
                q.put_nowait(msg)
            except Exception:
                pass


def subscribe(*, user_id: int | None = None) -> queue.Queue[dict[str, Any]]:
    q: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=_MAX_QUEUE_SIZE)
    with _LOCK:
        if user_id is not None:
            _SUBSCRIBERS.setdefault(int(user_id), []).append(q)
        else:
            _BROADCAST_SUBS.append(q)
    return q


def unsubscribe(q: queue.Queue[dict[str, Any]], *, user_id: int | None = None) -> None:
    with _LOCK:
        if user_id is not None:
            subs = _SUBSCRIBERS.get(int(user_id))
            if subs and q in subs:
                subs.remove(q)
                if not subs:
                    _SUBSCRIBERS.pop(int(user_id), None)
        elif q in _BROADCAST_SUBS:
            _BROADCAST_SUBS.remove(q)


def iter_sse_events(
    *,
    user_id: int | None = None,
    heartbeat_seconds: float = 15.0,
    max_events: int | None = None,
) -> Iterator[str]:
    """Yield SSE-formatted ``event: ...\\ndata: ...\\n\\n`` frames cleanly."""
    q = subscribe(user_id=user_id)
    sent = 0
    try:
        yield "event: connected\ndata: {\"ok\": true}\n\n"
        while max_events is None or sent < max_events:
            try:
                item = q.get(timeout=heartbeat_seconds)
                ev_name = str(item.get("event") or "message")
                data_json = json.dumps(item.get("data") or {}, default=str)
                yield f"event: {ev_name}\ndata: {data_json}\n\n"
                sent += 1
            except queue.Empty:
                yield ": heartbeat\n\n"
    finally:
        unsubscribe(q, user_id=user_id)


async def aiter_sse_events(
    request: Any = None,
    *,
    user_id: int | None = None,
    heartbeat_seconds: float = 15.0,
    max_events: int | None = None,
) -> AsyncIterator[str]:
    """Async SSE generator using zero sync threadpool workers and instant disconnect cleanup."""
    q = subscribe(user_id=user_id)
    sent = 0
    last_emit = time.monotonic()
    try:
        yield 'event: connected\ndata: {"ok": true}\n\n'
        while max_events is None or sent < max_events:
            if request is not None:
                try:
                    if await request.is_disconnected():
                        break
                except Exception:
                    break
            emitted = False
            while max_events is None or sent < max_events:
                try:
                    item = q.get_nowait()
                except queue.Empty:
                    break
                ev_name = str(item.get("event") or "message")
                data_json = json.dumps(item.get("data") or {}, default=str)
                yield f"event: {ev_name}\ndata: {data_json}\n\n"
                sent += 1
                last_emit = time.monotonic()
                emitted = True
            if max_events is not None and sent >= max_events:
                break
            if not emitted:
                now = time.monotonic()
                if now - last_emit >= heartbeat_seconds:
                    yield ": heartbeat\n\n"
                    last_emit = now
                await asyncio.sleep(0.15)
    finally:
        unsubscribe(q, user_id=user_id)
