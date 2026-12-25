"""Piper Neural Light ONNX ("Turbo Audiobook") TTS engine (B4).

Provides an ultra-fast ~0.03x-0.05x real-time CPU neural voice (~60 MB ONNX)
using the exact ``onnxruntime`` + ``espeakng-loader``/``phonemizer`` packages
already bundled for ``kokoro-onnx`` — zero additional Python dependencies.
Turns a 100-page CPU audiobook from ~15-50 minutes into under ~60-90 seconds
on laptops and Tier B/C/D devices while keeping Kokoro-82M as the studio default.
"""

from __future__ import annotations

import gc
import importlib.util
import json
import logging
import os
import re
import shutil
import threading
from pathlib import Path
from typing import Any

from app.core.config import settings
from app.services.audio.tts.base import AudioData, ChunkTiming, pcm16_from_float
from app.services.models.errors import ModelUnavailableError

logger = logging.getLogger(__name__)

_SENTENCE_BOUNDARY_RE = re.compile(r'[.!?]+["\'\u201d\u2019\u00bb)\]]*(?=\s+|$)')
_PIPER_ARTIFACT_NAMES = frozenset({"piper-turbo-onnx", "piper-turbo-config"})
_PIPER_APPROX_MB = 63

_LOCK = threading.RLock()
_ESPEAK_LOCK = threading.Lock()
_ESPEAK_CONFIGURED = False
_ESPEAK_BACKENDS: dict[str, Any] = {}
_SESSION_CACHE: dict[str, tuple[Any, dict[str, Any], bool]] = {}
_WORKER_LOCAL = threading.local()
_WORKER_SESSION_REGISTRY: list[tuple[dict[str, Any], str]] = []


def _weights_root() -> Path:
    return Path(settings.MODELS_DIR) / "weights"


def model_path() -> Path:
    name = Path(settings.PIPER_TURBO_ONNX_URL).name or f"{settings.PIPER_TURBO_VOICE_ID}.onnx"
    return _weights_root() / "piper-turbo-onnx" / name


def config_path() -> Path:
    name = Path(settings.PIPER_TURBO_CONFIG_URL).name or f"{settings.PIPER_TURBO_VOICE_ID}.onnx.json"
    return _weights_root() / "piper-turbo-config" / name


def is_runtime_available() -> bool:
    return importlib.util.find_spec("onnxruntime") is not None


def is_installed() -> bool:
    return is_runtime_available() and model_path().is_file() and config_path().is_file()


def evict_sessions() -> int:
    with _LOCK:
        n = len(_SESSION_CACHE)
        _SESSION_CACHE.clear()
        for cache_dict, key in _WORKER_SESSION_REGISTRY:
            if key in cache_dict:
                cache_dict.pop(key, None)
                n += 1
        _WORKER_SESSION_REGISTRY.clear()
    if n:
        gc.collect()
    return n


def delete_weights() -> dict[str, Any]:
    evict_sessions()
    for sub in ("piper-turbo-onnx", "piper-turbo-config"):
        d = _weights_root() / sub
        if d.is_dir():
            shutil.rmtree(d, ignore_errors=True)
    return status_dict()


def status_dict() -> dict[str, Any]:
    from app.services.provisioning import provisioner

    return {
        "voice_id": settings.PIPER_TURBO_VOICE_ID,
        "runtime_available": is_runtime_available(),
        "installed": is_installed(),
        "downloading": provisioner.is_running_for(_PIPER_ARTIFACT_NAMES),
        "approx_size_mb": _PIPER_APPROX_MB,
    }


def _get_espeak_backend(espeak_voice: str = "en-us") -> Any | None:
    """Return a cached EspeakBackend instance (avoids per-sentence C library re-init)."""
    global _ESPEAK_CONFIGURED
    voice_key = (espeak_voice or "en-us").strip() or "en-us"
    cached = _ESPEAK_BACKENDS.get(voice_key)
    if cached is not None:
        return cached
    try:
        import espeakng_loader  # type: ignore[import-not-found]
        from phonemizer.backend import EspeakBackend  # type: ignore[import-not-found]
        from phonemizer.backend.espeak.wrapper import EspeakWrapper  # type: ignore[import-not-found]

        if not _ESPEAK_CONFIGURED:
            if hasattr(espeakng_loader, "get_library_path"):
                EspeakWrapper.set_library(espeakng_loader.get_library_path())
            if hasattr(espeakng_loader, "get_data_path"):
                EspeakWrapper.set_data_path(espeakng_loader.get_data_path())
            _ESPEAK_CONFIGURED = True
        backend = EspeakBackend(
            language=voice_key,
            preserve_punctuation=True,
            with_stress=True,
        )
        _ESPEAK_BACKENDS[voice_key] = backend
        return backend
    except Exception:
        return None


def _phonemize_batch(sentences: list[str], espeak_voice: str = "en-us") -> list[str]:
    """Batch-phonemize sentences using a cached EspeakBackend under a short lock."""
    if not sentences:
        return []
    cleaned = [(s or "").strip() for s in sentences]
    try:
        with _ESPEAK_LOCK:
            backend = _get_espeak_backend(espeak_voice)
            if backend is not None:
                out = backend.phonemize(cleaned, strip=True)
                if out and len(out) == len(cleaned):
                    return [str(p or "").strip() for p in out]
    except Exception:
        pass
    return [c.lower() for c in cleaned]


def _phonemize_sentence(text: str, espeak_voice: str = "en-us") -> str:
    """Convert English text to IPA phonemes using cached espeak-ng/phonemizer."""
    cleaned = (text or "").strip()
    if not cleaned:
        return ""
    res = _phonemize_batch([cleaned], espeak_voice=espeak_voice)
    return res[0] if res else cleaned.lower()


def _phonemes_to_ids(phonemes: str, id_map: dict[str, list[int]]) -> list[int]:
    bos = id_map.get("^", [1])
    eos = id_map.get("$", [2])
    pad = id_map.get("_", [0])
    ids: list[int] = list(bos)
    for ch in phonemes:
        mapped = id_map.get(ch)
        if mapped:
            ids.extend(mapped)
            ids.extend(pad)
    ids.extend(eos)
    return ids


def _physical_cores() -> int:
    try:
        import psutil

        cnt = psutil.cpu_count(logical=False)
        if cnt:
            return max(1, int(cnt))
    except Exception:
        pass
    return max(1, (os.cpu_count() or 2) // 2)


def _load_session(*, workers_hint: int = 1) -> tuple[Any, dict[str, Any], bool]:
    """Return a thread-local ONNX session sized cleanly for ``workers_hint`` parallel threads."""
    mpath = model_path()
    cpath = config_path()
    if not (mpath.is_file() and cpath.is_file()):
        raise ModelUnavailableError(
            "Piper Turbo voice weights are not downloaded yet. "
            "Download Turbo Audiobook from Settings -> Audio first."
        )
    workers = max(1, int(workers_hint))
    key = f"{mpath}:{cpath}:w{workers}"
    if workers > 1:
        local_cache: dict[str, Any] | None = getattr(_WORKER_LOCAL, "sessions", None)
        if local_cache is None:
            local_cache = {}
            _WORKER_LOCAL.sessions = local_cache
        if key in local_cache:
            return local_cache[key]
        import onnxruntime as ort  # type: ignore[import-not-found]

        cfg = json.loads(cpath.read_text(encoding="utf-8"))
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = max(1, _physical_cores() // workers)
        if hasattr(ort, "ExecutionMode"):
            opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        sess = ort.InferenceSession(
            str(mpath),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
        has_sid = "sid" in {i.name for i in sess.get_inputs()}
        entry = (sess, cfg, has_sid)
        local_cache[key] = entry
        with _LOCK:
            _WORKER_SESSION_REGISTRY.append((local_cache, key))
        return entry

    with _LOCK:
        if key in _SESSION_CACHE:
            return _SESSION_CACHE[key]
        import onnxruntime as ort  # type: ignore[import-not-found]

        cfg = json.loads(cpath.read_text(encoding="utf-8"))
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = max(1, min(4, _physical_cores()))
        if hasattr(ort, "ExecutionMode"):
            opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        sess = ort.InferenceSession(
            str(mpath),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
        has_sid = "sid" in {i.name for i in sess.get_inputs()}
        _SESSION_CACHE[key] = (sess, cfg, has_sid)
        return sess, cfg, has_sid


class PiperTurboEngine:
    """Fast CPU-optimized Piper VITS ONNX narrator implementing ``TTSEngine``."""

    name = "piper-turbo-onnx"
    sample_rate = 22050
    enable_segment_cache = True

    def __init__(self, voice: str | None = None, device: str | None = None) -> None:
        self._voice = voice or settings.PIPER_TURBO_VOICE_ID
        self._device = device or "cpu"
        self._lang_code = "a"

    def parallel_workers(self) -> int:
        cores = _physical_cores()
        if cores >= 6:
            return 3
        if cores >= 4:
            return 2
        return 1

    def set_voice(self, voice: str | None) -> None:
        if voice:
            self._voice = voice

    def synthesize(self, text: str) -> AudioData:
        import numpy as np

        sess, cfg, has_sid = _load_session(workers_hint=self.parallel_workers())
        audio_cfg = cfg.get("audio") or {}
        sr = int(audio_cfg.get("sample_rate") or 22050)
        self.sample_rate = sr
        inf_cfg = cfg.get("inference") or {}
        noise_scale = float(inf_cfg.get("noise_scale", 0.667))
        length_scale = float(inf_cfg.get("length_scale", 1.0))
        noise_w = float(inf_cfg.get("noise_w", 0.8))
        id_map: dict[str, list[int]] = cfg.get("phoneme_id_map") or {}
        espeak_voice = str((cfg.get("espeak") or {}).get("voice") or "en-us")

        sentences: list[str] = []
        raw_text = text or ""
        cursor_split = 0
        for m in _SENTENCE_BOUNDARY_RE.finditer(raw_text):
            end = m.end()
            piece = raw_text[cursor_split:end].strip()
            if piece:
                sentences.append(piece)
            cursor_split = end
        tail = raw_text[cursor_split:].strip()
        if tail:
            sentences.append(tail)
        if not sentences:
            return AudioData(pcm=b"", sample_rate=sr)

        phoneme_batch = _phonemize_batch(sentences, espeak_voice=espeak_voice)
        scales = np.array([noise_scale, length_scale, noise_w], dtype=np.float32)
        sid_arr = np.array([0], dtype=np.int64) if has_sid else None

        pcm_parts: list[bytes] = []
        timings: list[ChunkTiming] = []
        cursor = 0.0
        for sentence, phonemes in zip(sentences, phoneme_batch):
            ids = _phonemes_to_ids(phonemes, id_map)
            if len(ids) <= 2:
                continue
            inp = np.array([ids], dtype=np.int64)
            inp_len = np.array([len(ids)], dtype=np.int64)
            feed: dict[str, Any] = {
                "input": inp,
                "input_lengths": inp_len,
                "scales": scales,
            }
            if sid_arr is not None:
                feed["sid"] = sid_arr
            outputs = sess.run(None, feed)
            wav = np.asarray(outputs[0], dtype=np.float32).reshape(-1)
            if wav.size == 0:
                continue
            dur = float(wav.size) / float(sr)
            pcm_parts.append(pcm16_from_float(wav))
            timings.append(
                ChunkTiming(
                    text=sentence,
                    start_time=round(cursor, 3),
                    end_time=round(cursor + dur, 3),
                )
            )
            cursor += dur

        return AudioData(
            pcm=b"".join(pcm_parts),
            sample_rate=sr,
            timings=tuple(timings),
        )

    def synthesize_units(self, units: list[Any] | tuple[Any, ...]) -> AudioData:
        """Synthesize structured ``ProsodyUnit`` directives using per-unit pacing & exact pauses."""
        import numpy as np
        from app.services.audio.narration_prosody import pcm_silence_bytes

        active = [u for u in units if getattr(u, "text", "").strip()]
        if not active:
            return AudioData(pcm=b"", sample_rate=self.sample_rate)

        sess, cfg, has_sid = _load_session(workers_hint=self.parallel_workers())
        audio_cfg = cfg.get("audio") or {}
        sr = int(audio_cfg.get("sample_rate") or 22050)
        self.sample_rate = sr
        inf_cfg = cfg.get("inference") or {}
        noise_scale = float(inf_cfg.get("noise_scale", 0.667))
        base_length_scale = float(inf_cfg.get("length_scale", 1.0))
        noise_w = float(inf_cfg.get("noise_w", 0.8))
        id_map: dict[str, list[int]] = cfg.get("phoneme_id_map") or {}
        espeak_voice = str((cfg.get("espeak") or {}).get("voice") or "en-us")

        texts = [str(u.text).strip() for u in active]
        phoneme_batch = _phonemize_batch(texts, espeak_voice=espeak_voice)
        sid_arr = np.array([0], dtype=np.int64) if has_sid else None

        pcm_parts: list[bytes] = []
        timings: list[ChunkTiming] = []
        cursor = 0.0
        for unit, sentence, phonemes in zip(active, texts, phoneme_batch):
            ids = _phonemes_to_ids(phonemes, id_map)
            if len(ids) <= 2:
                continue
            speed = max(0.75, min(1.35, float(getattr(unit, "speed", 1.0) or 1.0)))
            unit_len_scale = max(0.75, min(1.35, base_length_scale / speed))
            scales = np.array([noise_scale, unit_len_scale, noise_w], dtype=np.float32)
            inp = np.array([ids], dtype=np.int64)
            inp_len = np.array([len(ids)], dtype=np.int64)
            feed: dict[str, Any] = {
                "input": inp,
                "input_lengths": inp_len,
                "scales": scales,
            }
            if sid_arr is not None:
                feed["sid"] = sid_arr
            outputs = sess.run(None, feed)
            wav = np.asarray(outputs[0], dtype=np.float32).reshape(-1)
            if wav.size == 0:
                continue
            pb_bytes = pcm_silence_bytes(int(getattr(unit, "pause_before_ms", 0) or 0), sr)
            pa_bytes = pcm_silence_bytes(int(getattr(unit, "pause_after_ms", 0) or 0), sr)
            pb_dur = float(len(pb_bytes) // 2) / float(sr)
            pa_dur = float(len(pa_bytes) // 2) / float(sr)
            dur = float(wav.size) / float(sr)
            if pb_bytes:
                pcm_parts.append(pb_bytes)
            pcm_parts.append(pcm16_from_float(wav))
            if pa_bytes:
                pcm_parts.append(pa_bytes)
            start_t = cursor + pb_dur
            timings.append(
                ChunkTiming(
                    text=sentence,
                    start_time=round(start_t, 3),
                    end_time=round(start_t + dur, 3),
                )
            )
            cursor += pb_dur + dur + pa_dur

        return AudioData(
            pcm=b"".join(pcm_parts),
            sample_rate=sr,
            timings=tuple(timings),
        )

    def close(self) -> None:
        pass
