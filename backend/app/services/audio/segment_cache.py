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
from pathlib import Path

from app.core.config import settings
from app.services.audio.tts.base import AudioData, ChunkTiming

logger = logging.getLogger(__name__)

_CACHE_VERSION = "v1"
_MAX_CACHE_ENTRIES = 2000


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
) -> str:
    name = str(getattr(engine, "name", "tts") or "tts").strip().lower()
    voice = str(getattr(engine, "_voice", getattr(engine, "voice", "default")) or "default").strip().lower()
    lang = str(getattr(engine, "_lang_code", getattr(engine, "lang_code", "a")) or "a").strip().lower()
    rate = int(getattr(engine, "sample_rate", 24000) or 24000)
    raw = f"{_CACHE_VERSION}|{name}|{voice}|{lang}|{rate}|{text.strip()}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _paths_for(key: str) -> tuple[Path, Path]:
    bucket = _cache_root() / key[:2]
    return bucket / f"{key}.pcm", bucket / f"{key}.json"


def load_cached_segment(engine: object, text: str) -> AudioData | None:
    """Return cached ``AudioData`` (PCM16 + timings) if present and valid."""
    if not _is_cacheable_engine(engine):
        return None
    key = segment_cache_key(engine, text)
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


def save_cached_segment(engine: object, text: str, audio: AudioData) -> None:
    """Atomically store one synthesized segment's PCM + timings on disk."""
    if not _is_cacheable_engine(engine) or not audio.pcm:
        return
    key = segment_cache_key(engine, text)
    pcm_path, meta_path = _paths_for(key)
    pid = os.getpid()
    tmp_pcm = pcm_path.with_name(f".{key}.{pid}.tmp.pcm")
    tmp_meta = meta_path.with_name(f".{key}.{pid}.tmp.json")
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
    except Exception as exc:
        logger.debug("TTS segment cache write skipped for %s: %s", key[:12], exc)
        tmp_pcm.unlink(missing_ok=True)
        tmp_meta.unlink(missing_ok=True)


def clear_cache() -> int:
    """Delete cached TTS segments and return number of removed entries."""
    root = _cache_root()
    if not root.is_dir():
        return 0
    count = 0
    for f in root.rglob("*.pcm"):
        try:
            f.unlink(missing_ok=True)
            f.with_suffix(".json").unlink(missing_ok=True)
            count += 1
        except OSError:
            pass
    return count
