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
    with _LOCK:
        sess = _SESSIONS.get(key)
        if sess is None or sess.cancelled or sess.failed:
            final_path.unlink(missing_ok=True)
            return None
        sess.chunks.append(chunk)
        sess.timings.extend(chunk_timings)
        sess.ready_duration = round(sess.ready_duration + float(duration_seconds), 3)
        sess.completed_segments = int(completed_segments)
    return chunk


def mark_done(pc_id: int, mode: OutputMode) -> None:
    key = (int(pc_id), mode.value)
    with _LOCK:
        sess = _SESSIONS.get(key)
        if sess is not None:
            sess.done = True
            sess.completed_segments = max(sess.completed_segments, sess.total_segments)
            sess.finished_at = time.monotonic()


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
