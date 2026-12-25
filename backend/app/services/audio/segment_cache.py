"""Content-addressed per-segment TTS synthesis cache.

Keyed by ``sha256(engine_key | voice | sample_rate | segment_text)``. When a
user edits one paragraph, mutes one header, or toggles code narration and
regenerates an audiobook, unchanged segments hit this cache in <1ms instead of
re-synthesizing an entire 100-page book.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import shutil
import threading
import uuid
from pathlib import Path

from app.core.config import settings
from app.services.audio.tts.base import AudioData, ChunkTiming

logger = logging.getLogger(__name__)

_CACHE_VERSION = "v2"
_MAX_CACHE_ENTRIES = 2000
_MAX_CACHE_BYTES = 500 * 1024 * 1024  # 500 MB automatic LRU disk ceiling
_PRUNE_LOCK = threading.Lock()
_WRITES_SINCE_PRUNE = 0
_PRUNE_EVERY_N_WRITES = 20


def _cache_root() -> Path:
    return Path(settings.STORAGE_DIR).resolve() / "cache" / "tts_segments" / _CACHE_VERSION


def _is_cacheable_engine(engine: object) -> bool:
    """Cache real neural TTS engines (or engines opting in via ``enable_segment_cache``)."""
    if getattr(engine, "enable_segment_cache", False):
        return True
    name = str(getattr(engine, "name", "") or "").strip().lower()
    return name.startswith(("kokoro", "piper"))


def segment_cache_key(
    engine: object,
    text: str,
    *,
    key_override: str | None = None,
) -> str:
    name = str(getattr(engine, "name", "tts") or "tts").strip().lower()
    voice = str(getattr(engine, "_voice", getattr(engine, "voice", "default")) or "default").strip().lower()
    lang = str(getattr(engine, "_lang_code", getattr(engine, "lang_code", "a")) or "a").strip().lower()
    rate = int(getattr(engine, "sample_rate", 24000) or 24000)
    payload = key_override if key_override is not None else text.strip()
    raw = f"{_CACHE_VERSION}|{name}|{voice}|{lang}|{rate}|{payload}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _paths_for(key: str) -> tuple[Path, Path]:
    bucket = _cache_root() / key[:2]
    return bucket / f"{key}.pcm", bucket / f"{key}.json"


def load_cached_segment(
    engine: object, text: str, *, key_override: str | None = None
) -> AudioData | None:
    """Return cached ``AudioData`` (PCM16 + timings) if present and valid."""
    if not _is_cacheable_engine(engine):
        return None
    key = segment_cache_key(engine, text, key_override=key_override)
    pcm_path, meta_path = _paths_for(key)
    if not (pcm_path.is_file() and meta_path.is_file()):
        return None
    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        pcm = pcm_path.read_bytes()
        if not pcm:
            return None
        timings = tuple(
            ChunkTiming(
                text=str(t["text"]),
                start_time=float(t["start"]),
                end_time=float(t["end"]),
            )
            for t in (meta.get("timings") or [])
            if isinstance(t, dict) and "text" in t
        )
        return AudioData(
            pcm=pcm,
            sample_rate=int(meta.get("sample_rate") or getattr(engine, "sample_rate", 24000)),
            sample_width=int(meta.get("sample_width") or 2),
            channels=int(meta.get("channels") or 1),
            timings=timings,
        )
    except Exception as exc:
        logger.debug("TTS segment cache miss/corrupt for %s: %s", key[:12], exc)
        return None


def _prune_cache_if_needed(*, force: bool = False) -> int:
    """Enforce ``_MAX_CACHE_ENTRIES`` and ``_MAX_CACHE_BYTES`` via oldest-mtime LRU eviction."""
    global _WRITES_SINCE_PRUNE
    if not _PRUNE_LOCK.acquire(blocking=force):
        return 0
    try:
        if not force:
            _WRITES_SINCE_PRUNE += 1
            if _WRITES_SINCE_PRUNE < _PRUNE_EVERY_N_WRITES:
                return 0
        _WRITES_SINCE_PRUNE = 0
        root = _cache_root()
        if not root.is_dir():
            return 0
        entries: list[tuple[float, int, Path]] = []
        total_bytes = 0
        for pcm_file in root.rglob("*.pcm"):
            if pcm_file.name.startswith("."):
                continue
            try:
                st = pcm_file.stat()
                sz = int(st.st_size)
                entries.append((st.st_mtime, sz, pcm_file))
                total_bytes += sz
            except OSError:
                continue
        if len(entries) <= _MAX_CACHE_ENTRIES and total_bytes <= _MAX_CACHE_BYTES:
            return 0
        entries.sort(key=lambda item: item[0])  # oldest first
        removed = 0
        remaining = len(entries)
        for _mtime, sz, pcm_file in entries:
            if remaining <= _MAX_CACHE_ENTRIES and total_bytes <= _MAX_CACHE_BYTES:
                break
            try:
                pcm_file.unlink(missing_ok=True)
                pcm_file.with_suffix(".json").unlink(missing_ok=True)
                total_bytes = max(0, total_bytes - sz)
                remaining -= 1
                removed += 1
            except OSError:
                pass
        return removed
    finally:
        _PRUNE_LOCK.release()


def cache_stats() -> dict[str, int]:
    """Return current on-disk byte size and segment count of the TTS segment cache."""
    root = _cache_root()
    if not root.is_dir():
        return {"bytes": 0, "entries": 0}
    total_bytes = 0
    entries = 0
    for p in root.rglob("*"):
        if not p.is_file() or p.name.startswith("."):
            continue
        try:
            total_bytes += int(p.stat().st_size)
            if p.suffix == ".pcm":
                entries += 1
        except OSError:
            pass
    return {"bytes": total_bytes, "entries": entries}


def save_cached_segment(
    engine: object,
    text: str,
    audio: AudioData,
    *,
    key_override: str | None = None,
) -> None:
    """Atomically store one synthesized segment's PCM + timings on disk."""
    if not _is_cacheable_engine(engine) or not audio.pcm:
        return
    key = segment_cache_key(engine, text, key_override=key_override)
    pcm_path, meta_path = _paths_for(key)
    nonce = f"{os.getpid()}.{threading.get_ident()}.{uuid.uuid4().hex[:8]}"
    tmp_pcm = pcm_path.with_name(f".{key}.{nonce}.tmp.pcm")
    tmp_meta = meta_path.with_name(f".{key}.{nonce}.tmp.json")
    try:
        pcm_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_pcm.write_bytes(audio.pcm)
        meta_payload = {
            "sample_rate": audio.sample_rate,
            "sample_width": audio.sample_width,
            "channels": audio.channels,
            "timings": [
                {"text": t.text, "start": t.start_time, "end": t.end_time}
                for t in (audio.timings or ())
            ],
        }
        tmp_meta.write_text(json.dumps(meta_payload), encoding="utf-8")
        os.replace(tmp_pcm, pcm_path)
        os.replace(tmp_meta, meta_path)
        _prune_cache_if_needed()
    except Exception as exc:
        logger.debug("TTS segment cache write skipped for %s: %s", key[:12], exc)
        tmp_pcm.unlink(missing_ok=True)
        tmp_meta.unlink(missing_ok=True)


def clear_cache() -> int:
    """Delete cached TTS segments and return number of removed entries."""
    root = _cache_root()
    if not root.is_dir():
        return 0
    count = sum(1 for p in root.rglob("*.pcm") if not p.name.startswith("."))
    shutil.rmtree(root, ignore_errors=True)
    return count
