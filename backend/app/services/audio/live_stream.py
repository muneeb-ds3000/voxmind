"""In-memory + on-disk chunk coordinator for progressive live audio playback.

While ``run_audio_generation`` synthesizes a long document segment-by-segment,
chunks are atomically written to ``STORAGE_DIR/audio/<user_id>/<pc_id>/<mode>_live``
so the frontend `<audio>` player can start speaking within seconds while the
remaining chapters synthesize in the background. Once the final full WAV is
committed, expired live sessions are pruned and temp chunk folders are cleaned.
"""

from __future__ import annotations

import os
import shutil
import threading
import time
import uuid
import wave
from dataclasses import dataclass, field
from pathlib import Path

from app.core.config import settings
from app.models.enums import OutputMode
from app.services import event_bus

_DONE_TTL_SECONDS = 120.0
_LOCK = threading.Lock()
_SESSIONS: dict[tuple[int, str], "LiveAudioSession"] = {}


@dataclass(frozen=True)
class LiveChunk:
    index: int
    path: Path
    duration_seconds: float
    start_offset: float


@dataclass
class LiveAudioSession:
    job_id: str
    user_id: int
    pc_id: int
    mode: str
    live_dir: Path
    total_segments: int
    completed_segments: int = 0
    chunks: list[LiveChunk] = field(default_factory=list)
    timings: list[dict[str, object]] = field(default_factory=list)
    ready_duration: float = 0.0
    done: bool = False
    cancelled: bool = False
    failed: bool = False
    finished_at: float | None = None
    priority_queue: list[int] = field(default_factory=list)
    priority_chunks: dict[int, LiveChunk] = field(default_factory=dict)


def _live_dir(user_id: int, pc_id: int, mode: str) -> Path:
    return (
        Path(settings.STORAGE_DIR).resolve()
        / settings.AUDIO_STORAGE_SUBDIR
        / str(user_id)
        / str(pc_id)
        / f"{mode}_live"
    )


def _prune_locked(now: float | None = None) -> None:
    ts = time.monotonic() if now is None else now
    expired_keys = [
        k
        for k, sess in _SESSIONS.items()
        if sess.finished_at is not None and (ts - sess.finished_at) > _DONE_TTL_SECONDS
    ]
    for k in expired_keys:
        sess = _SESSIONS.pop(k, None)
        if sess is not None:
            shutil.rmtree(sess.live_dir, ignore_errors=True)


def begin_session(
    user_id: int, pc_id: int, mode: OutputMode, total_segments: int
) -> LiveAudioSession:
    """Create a fresh progressive chunk session, clearing any prior run."""
    key = (int(pc_id), mode.value)
    dest_dir = _live_dir(user_id, pc_id, mode.value)
    shutil.rmtree(dest_dir, ignore_errors=True)
    dest_dir.mkdir(parents=True, exist_ok=True)
    sess = LiveAudioSession(
        job_id=uuid.uuid4().hex,
        user_id=user_id,
        pc_id=int(pc_id),
        mode=mode.value,
        live_dir=dest_dir,
        total_segments=max(0, int(total_segments)),
    )
    with _LOCK:
        _prune_locked()
        _SESSIONS[key] = sess
    return sess


def publish_chunk(
    pc_id: int,
    mode: OutputMode,
    *,
    pcm: bytes,
    sample_rate: int,
    sample_width: int,
    channels: int,
    duration_seconds: float,
    chunk_timings: list[dict[str, object]],
    completed_segments: int,
) -> LiveChunk | None:
    """Atomically write ``chunk_XXXX.wav`` to disk, then append it to session."""
    key = (int(pc_id), mode.value)
    with _LOCK:
        sess = _SESSIONS.get(key)
        if sess is None or sess.cancelled or sess.failed:
            return None
        chunk_idx = len(sess.chunks)
        live_dir = sess.live_dir
        start_offset = round(sess.ready_duration, 3)

    live_dir.mkdir(parents=True, exist_ok=True)
    final_path = live_dir / f"chunk_{chunk_idx:04d}.wav"
    tmp_path = live_dir / f".chunk_{chunk_idx:04d}.{os.getpid()}.tmp.wav"
    try:
        with wave.open(str(tmp_path), "wb") as wav:
            wav.setnchannels(channels)
            wav.setsampwidth(sample_width)
            wav.setframerate(sample_rate)
            wav.writeframes(pcm)
        os.replace(tmp_path, final_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise

    chunk = LiveChunk(
        index=chunk_idx,
        path=final_path,
        duration_seconds=round(float(duration_seconds), 3),
        start_offset=start_offset,
    )
    user_id_for_event: int | None = None
    total_segments_for_event = 0
    ready_duration_for_event = 0.0
    with _LOCK:
        sess = _SESSIONS.get(key)
        if sess is None or sess.cancelled or sess.failed:
            final_path.unlink(missing_ok=True)
            return None
        sess.chunks.append(chunk)
        sess.timings.extend(chunk_timings)
        sess.ready_duration = round(sess.ready_duration + float(duration_seconds), 3)
        sess.completed_segments = int(completed_segments)
        user_id_for_event = sess.user_id
        total_segments_for_event = sess.total_segments
        ready_duration_for_event = sess.ready_duration
    event_bus.publish(
        "audio_live_chunk",
        {
            "processed_content_id": int(pc_id),
            "mode": mode.value,
            "chunk_index": chunk.index,
            "completed_segments": int(completed_segments),
            "total_segments": total_segments_for_event,
            "ready_duration": ready_duration_for_event,
        },
        user_id=user_id_for_event,
    )
    return chunk


def mark_done(pc_id: int, mode: OutputMode) -> None:
    key = (int(pc_id), mode.value)
    user_id_for_event: int | None = None
    with _LOCK:
        sess = _SESSIONS.get(key)
        if sess is not None:
            sess.done = True
            sess.completed_segments = max(sess.completed_segments, sess.total_segments)
            sess.finished_at = time.monotonic()
            user_id_for_event = sess.user_id
    if user_id_for_event is not None:
        event_bus.publish(
            "audio_live_done",
            {"processed_content_id": int(pc_id), "mode": mode.value},
            user_id=user_id_for_event,
        )


def abort_session(
    pc_id: int, mode: OutputMode, *, cancelled: bool = False
) -> None:
    key = (int(pc_id), mode.value)
    with _LOCK:
        sess = _SESSIONS.pop(key, None)
        if sess is not None:
            sess.cancelled = cancelled
            sess.failed = not cancelled
            sess.finished_at = time.monotonic()
            dest = sess.live_dir
        else:
            dest = None
    if dest is not None:
        shutil.rmtree(dest, ignore_errors=True)


def get_session(pc_id: int, mode: OutputMode) -> LiveAudioSession | None:
    key = (int(pc_id), mode.value)
    with _LOCK:
        _prune_locked()
        sess = _SESSIONS.get(key)
        if sess is None:
            return None
        return LiveAudioSession(
            job_id=sess.job_id,
            user_id=sess.user_id,
            pc_id=sess.pc_id,
            mode=sess.mode,
            live_dir=sess.live_dir,
            total_segments=sess.total_segments,
            completed_segments=sess.completed_segments,
            chunks=list(sess.chunks),
            timings=list(sess.timings),
            ready_duration=sess.ready_duration,
            done=sess.done,
            cancelled=sess.cancelled,
            failed=sess.failed,
            finished_at=sess.finished_at,
        )


def get_chunk_path(pc_id: int, mode: OutputMode, chunk_index: int) -> Path | None:
    if chunk_index < 0:
        return None
    sess = get_session(pc_id, mode)
    if sess is None or chunk_index >= len(sess.chunks):
        return None
    return sess.chunks[chunk_index].path


def request_seek_priority(
    pc_id: int, mode: OutputMode, target_segment: int
) -> tuple[bool, int, bool]:
    """Ask the active TTS job to synthesize ``target_segment`` next (Seek-First A2).

    Returns ``(accepted, clamped_segment_index, already_ready)``.
    """
    key = (int(pc_id), mode.value)
    with _LOCK:
        sess = _SESSIONS.get(key)
        if sess is None or sess.done or sess.cancelled or sess.failed or sess.total_segments <= 0:
            return False, max(0, int(target_segment)), False
        clamped = max(0, min(int(target_segment), sess.total_segments - 1))
        already_ready = (
            clamped < sess.completed_segments or clamped in sess.priority_chunks
        )
        if not already_ready:
            # Queue target + 2 lookahead segments so seeking plays smoothly.
            for idx in range(clamped, min(sess.total_segments, clamped + 3)):
                if idx >= sess.completed_segments and idx not in sess.priority_chunks:
                    if idx in sess.priority_queue:
                        sess.priority_queue.remove(idx)
                    sess.priority_queue.insert(0 if idx == clamped else len(sess.priority_queue), idx)
        return True, clamped, already_ready


def pop_seek_priority(pc_id: int, mode: OutputMode) -> int | None:
    """Pop the next user-prioritized segment index for the TTS worker, if any."""
    key = (int(pc_id), mode.value)
    with _LOCK:
        sess = _SESSIONS.get(key)
        if sess is None or not sess.priority_queue:
            return None
        return sess.priority_queue.pop(0)


def publish_priority_segment(
    pc_id: int,
    mode: OutputMode,
    segment_index: int,
    *,
    pcm: bytes,
    sample_rate: int,
    sample_width: int,
    channels: int,
    duration_seconds: float,
) -> LiveChunk | None:
    """Write a seek-prioritized segment WAV immediately for jump-ahead playback."""
    key = (int(pc_id), mode.value)
    with _LOCK:
        sess = _SESSIONS.get(key)
        if sess is None or sess.cancelled or sess.failed:
            return None
        live_dir = sess.live_dir
        user_id_for_event = sess.user_id

    live_dir.mkdir(parents=True, exist_ok=True)
    final_path = live_dir / f"seg_{segment_index:04d}.wav"
    tmp_path = live_dir / f".seg_{segment_index:04d}.{os.getpid()}.tmp.wav"
    try:
        with wave.open(str(tmp_path), "wb") as wav:
            wav.setnchannels(channels)
            wav.setsampwidth(sample_width)
            wav.setframerate(sample_rate)
            wav.writeframes(pcm)
        os.replace(tmp_path, final_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise

    chunk = LiveChunk(
        index=int(segment_index),
        path=final_path,
        duration_seconds=round(float(duration_seconds), 3),
        start_offset=0.0,
    )
    with _LOCK:
        sess = _SESSIONS.get(key)
        if sess is None or sess.cancelled or sess.failed:
            final_path.unlink(missing_ok=True)
            return None
        sess.priority_chunks[int(segment_index)] = chunk
    event_bus.publish(
        "audio_priority_segment",
        {
            "processed_content_id": int(pc_id),
            "mode": mode.value,
            "segment_index": int(segment_index),
            "duration_seconds": chunk.duration_seconds,
        },
        user_id=user_id_for_event,
    )
    return chunk


def get_priority_segment_path(
    pc_id: int, mode: OutputMode, segment_index: int
) -> Path | None:
    key = (int(pc_id), mode.value)
    with _LOCK:
        sess = _SESSIONS.get(key)
        if sess is None:
            return None
        ch = sess.priority_chunks.get(int(segment_index))
        return ch.path if ch is not None else None


def cleanup_for_file(user_id: int, pc_id: int) -> None:
    prefix_dir = (
        Path(settings.STORAGE_DIR).resolve()
        / settings.AUDIO_STORAGE_SUBDIR
        / str(user_id)
        / str(pc_id)
    )
    with _LOCK:
        for k in [k for k in _SESSIONS if k[0] == int(pc_id)]:
            _SESSIONS.pop(k, None)
    if prefix_dir.is_dir():
        for entry in prefix_dir.glob("*_live"):
            if entry.is_dir():
                shutil.rmtree(entry, ignore_errors=True)


def cleanup_all_stale_dirs() -> int:
    """Remove leftover ``*_live`` temp chunk folders after a crash/restart."""
    root = Path(settings.STORAGE_DIR).resolve() / settings.AUDIO_STORAGE_SUBDIR
    if not root.is_dir():
        return 0
    removed = 0
    for entry in root.glob("*/*/*_live"):
        if entry.is_dir():
            shutil.rmtree(entry, ignore_errors=True)
            removed += 1
    return removed
