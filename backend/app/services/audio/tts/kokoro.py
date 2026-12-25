"""Kokoro-82M TTS engine (Tier B primary, Tier A CPU-only fallback — §8.6).

Kokoro is the best quality-per-size neural voice: ~82M params, faster than
real-time even on CPU, 24 kHz output, no GPU required — which is exactly why it is
Tier B's primary and the fallback for CPU-only Tier A machines (§8.6's one-role,
two-levels note). It produces float32 arrays, converted here to int16 PCM.

Package + model (the build-time confirm point — Gap note 9):
* package : ``kokoro`` (+ ``soundfile`` for the real WAV path; numpy for arrays)
* model   : ``hexgrad/Kokoro-82M`` (HF), downloaded once at setup; voice + language
            code are configurable.

The package import and the pipeline build are lazy, so importing this module never
requires ``kokoro`` to be installed — tests use a fake engine.
"""

from __future__ import annotations

from contextlib import contextmanager
import sys
import threading
from typing import Any, Iterator
import weakref

from app.services.audio.tts import voices
from app.services.audio.tts.base import AudioData, pcm16_from_float
from app.services.models.errors import ModelUnavailableError

# Model + voice identity — confirmed/adjusted at build time.
MODEL_REPO = "hexgrad/Kokoro-82M"
VOICE = voices.DEFAULT_VOICE

_SAMPLE_RATE = 24000
_KOKORO_LOCK = threading.RLock()
_PIPELINE_CACHE: dict[str, Any] = {}
_LIVE_ENGINES: "weakref.WeakSet[Any]" = weakref.WeakSet()


@contextmanager
def _hf_offline_scope(offline: bool = True) -> Iterator[None]:
    """Enforce huggingface_hub offline state before importing/calling Kokoro, then restore."""
    import os

    was_loaded = "huggingface_hub.constants" in sys.modules
    prev_env = os.environ.get("HF_HUB_OFFLINE")
    os.environ["HF_HUB_OFFLINE"] = "1" if offline else "0"
    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
    hf_constants = None
    prev_const = str(prev_env or "").strip().lower() in ("1", "true", "yes", "on")
    try:
        import huggingface_hub.constants as hf_constants  # type: ignore[import-not-found]

        if was_loaded:
            prev_const = bool(getattr(hf_constants, "HF_HUB_OFFLINE", False))
        hf_constants.HF_HUB_OFFLINE = offline
    except ImportError:
        hf_constants = None
    try:
        yield
    finally:
        if prev_env is None:
            os.environ.pop("HF_HUB_OFFLINE", None)
        else:
            os.environ["HF_HUB_OFFLINE"] = prev_env
        if hf_constants is not None:
            hf_constants.HF_HUB_OFFLINE = prev_const


class KokoroEngine:
    """The voice for every tier. Builds the pipeline lazily; frees it on ``close``."""

    name = "kokoro"
    sample_rate = _SAMPLE_RATE

    def __init__(
        self,
        voice: str | None = None,
        lang_code: str | None = None,
        device: str | None = None,
    ) -> None:
        # The language code is derived from the voice rather than passed
        # alongside it: Kokoro's ids encode their own accent, and a British
        # voice driven by an American pipeline mispronounces. An explicit
        # override stays available for tests.
        self._voice = voices.resolve(voice)
        self._lang_code = lang_code or voices.lang_code_for(self._voice)
        self._device = device
        self._pipeline: Any = None
        with _KOKORO_LOCK:
            _LIVE_ENGINES.add(self)

    def parallel_workers(self) -> int:
        """Return safe segment worker concurrency for the active Kokoro backend."""
        from app.services.audio.tts import kokoro_onnx_backend

        if not kokoro_onnx_backend.should_use_onnx(requested_device=self._device):
            return 1
        if kokoro_onnx_backend.uses_isolated_hw_runtime(requested_device=self._device):
            return 1
        return kokoro_onnx_backend.recommended_cpu_workers()

    def synthesize_with_voice(self, text: str, voice: str | None) -> AudioData:
        """Thread-safe synthesis for an explicit ``voice`` (used by parallel podcast workers)."""
        from app.services.audio.tts import kokoro_onnx_backend

        resolved = voices.resolve(voice) if voice else self._voice
        lang = voices.lang_code_for(resolved)
        if kokoro_onnx_backend.should_use_onnx(requested_device=self._device):
            try:
                use_gpu = None if self._device is None else (self._device != "cpu")
                pcm, timings, engine_label = kokoro_onnx_backend.synthesize_sentences(
                    text,
                    resolved,
                    lang,
                    use_gpu=use_gpu,
                    workers_hint=self.parallel_workers(),
                )
                self.name = engine_label
                return AudioData(
                    pcm=pcm, sample_rate=self.sample_rate, timings=timings
                )
            except Exception as exc:  # noqa: BLE001 - safe PyTorch fallback
                import logging

                logging.getLogger(__name__).warning(
                    "Kokoro ONNX synthesis failed (%s); falling back to PyTorch pipeline.",
                    exc,
                )
                self.name = "kokoro"

        with _KOKORO_LOCK:
            self._voice = resolved
            if lang != self._lang_code:
                self._lang_code = lang
                self._pipeline = None
            return self.synthesize(text)

    def synthesize(self, text: str) -> AudioData:
        from app.services.audio.tts import kokoro_onnx_backend

        if kokoro_onnx_backend.should_use_onnx(requested_device=self._device):
            try:
                use_gpu = None if self._device is None else (self._device != "cpu")
                pcm, timings, engine_label = kokoro_onnx_backend.synthesize_sentences(
                    text,
                    self._voice,
                    self._lang_code,
                    use_gpu=use_gpu,
                    workers_hint=self.parallel_workers(),
                )
                self.name = engine_label
                return AudioData(
                    pcm=pcm, sample_rate=self.sample_rate, timings=timings
                )
            except Exception as exc:  # noqa: BLE001 - safe PyTorch fallback
                import logging

                logging.getLogger(__name__).warning(
                    "Kokoro ONNX synthesis failed (%s); falling back to PyTorch pipeline.",
                    exc,
                )
                self.name = "kokoro"

        with _KOKORO_LOCK:
            pipeline = self._load()
            # Kokoro yields Result objects whose __iter__ deliberately unpacks as
            # (graphemes, phonemes, audio) — confirmed against kokoro 0.9.4. A chunk's
            # audio is None when a segment produced no speech, so those are dropped.
            try:
                with _hf_offline_scope(True):
                    chunks, timings = _collect_kokoro_chunks(
                        pipeline, text, self._voice, self.sample_rate
                    )
            except Exception:
                # Allow fetching a single missing voice tensor if not yet cached.
                with _hf_offline_scope(False):
                    chunks, timings = _collect_kokoro_chunks(
                        pipeline, text, self._voice, self.sample_rate
                    )
        pcm = _concat_float_to_pcm(chunks)
        return AudioData(pcm=pcm, sample_rate=self.sample_rate, timings=tuple(timings))

    def synthesize_units(self, units: list[Any] | tuple[Any, ...]) -> AudioData:
        """Synthesize expressive ``ProsodyUnit`` directives (pauses, pacing & voice depth)."""
        from app.services.audio.narration_prosody import pcm_silence_bytes
        from app.services.audio.tts import kokoro_onnx_backend
        from app.services.audio.tts.base import ChunkTiming

        active = [u for u in units if getattr(u, "text", "").strip()]
        if not active:
            return AudioData(pcm=b"", sample_rate=self.sample_rate, timings=())

        if kokoro_onnx_backend.should_use_onnx(requested_device=self._device):
            try:
                use_gpu = None if self._device is None else (self._device != "cpu")
                pcm, timings, engine_label = kokoro_onnx_backend.synthesize_prosody_units(
                    active,
                    self._voice,
                    self._lang_code,
                    use_gpu=use_gpu,
                    workers_hint=self.parallel_workers(),
                )
                self.name = engine_label
                return AudioData(
                    pcm=pcm, sample_rate=self.sample_rate, timings=timings
                )
            except Exception as exc:  # noqa: BLE001 - safe PyTorch fallback
                import logging

                logging.getLogger(__name__).warning(
                    "Kokoro ONNX prosody synthesis failed (%s); falling back to PyTorch pipeline.",
                    exc,
                )
                self.name = "kokoro"

        pcm_parts: list[bytes] = []
        timings_out: list[ChunkTiming] = []
        cursor = 0.0
        for u in active:
            u_voice = getattr(u, "voice_override", None) or self._voice
            blk = self.synthesize_with_voice(str(u.text), u_voice)
            rate = blk.sample_rate or self.sample_rate
            pb = pcm_silence_bytes(int(getattr(u, "pause_before_ms", 0) or 0), rate)
            pa = pcm_silence_bytes(int(getattr(u, "pause_after_ms", 0) or 0), rate)
            pb_dur = float(len(pb) // 2) / float(rate)
            pa_dur = float(len(pa) // 2) / float(rate)
            if pb:
                pcm_parts.append(pb)
            pcm_parts.append(blk.pcm)
            if pa:
                pcm_parts.append(pa)
            start_t = cursor + pb_dur
            timings_out.append(
                ChunkTiming(
                    text=str(u.text).strip(),
                    start_time=round(start_t, 3),
                    end_time=round(start_t + blk.duration_seconds, 3),
                )
            )
            cursor += pb_dur + blk.duration_seconds + pa_dur
        return AudioData(
            pcm=b"".join(pcm_parts),
            sample_rate=self.sample_rate,
            timings=tuple(timings_out),
        )

    def set_voice(self, voice: str | None) -> None:
        """Switch voice (and reload pipeline automatically if accent switches a <-> b)."""
        resolved = voices.resolve(voice)
        new_lang = voices.lang_code_for(resolved)
        with _KOKORO_LOCK:
            self._voice = resolved
            if new_lang != self._lang_code:
                self._lang_code = new_lang
                self._pipeline = None

    @property
    def lang_code(self) -> str:
        return self._lang_code

    def close(self) -> None:
        with _KOKORO_LOCK:
            self._pipeline = None
            try:
                from app.core.tiers import get_active_profile
                from app.services.models.runtime import should_keep_resident

                if not should_keep_resident() or get_active_profile().strict_sequential:
                    effective_device = _resolve_effective_device(self._device)
                    cache_key = f"{self._lang_code}:{effective_device}"
                    still_in_use = any(
                        eng is not self
                        and getattr(eng, "_pipeline", None) is not None
                        and getattr(eng, "_lang_code", None) == self._lang_code
                        and _resolve_effective_device(getattr(eng, "_device", None))
                        == effective_device
                        for eng in list(_LIVE_ENGINES)
                    )
                    if not still_in_use:
                        _PIPELINE_CACHE.pop(cache_key, None)
                        try:
                            from app.services.audio.tts import kokoro_onnx_backend

                            kokoro_onnx_backend.evict_onnx_sessions(gpu_only=False)
                        except Exception:
                            pass
                        import gc

                        gc.collect()
            except Exception:
                pass

    def _load(self) -> Any:
        with _KOKORO_LOCK:
            if self._pipeline is not None:
                return self._pipeline
            effective_device = _resolve_effective_device(self._device)
            cache_key = f"{self._lang_code}:{effective_device}"
            if cache_key in _PIPELINE_CACHE:
                self._pipeline = _PIPELINE_CACHE[cache_key]
                return self._pipeline
            try:
                with _hf_offline_scope(True):
                    from kokoro import KPipeline

                    self._pipeline = KPipeline(
                        lang_code=self._lang_code,
                        repo_id=MODEL_REPO,
                        device=effective_device,
                    )
                    _PIPELINE_CACHE[cache_key] = self._pipeline
            except ImportError as exc:
                from app.services.audio.tts import kokoro_onnx_backend

                if kokoro_onnx_backend.is_package_installed():
                    raise ModelUnavailableError(
                        "Kokoro ONNX voice weights are not downloaded yet. "
                        "Download them once from Settings -> Audio (Speech Acceleration)."
                    ) from exc
                raise ModelUnavailableError(
                    "This tier's voice requires Kokoro-82M — run `pip install kokoro-onnx "
                    f"onnxruntime soundfile` (model {MODEL_REPO}, downloaded once at setup)."
                ) from exc
            except Exception as offline_exc:
                msg_lower = str(offline_exc).lower()
                if isinstance(offline_exc, MemoryError) or "not enough memory" in msg_lower or "out of memory" in msg_lower:
                    raise ModelUnavailableError(
                        f"Not enough system RAM or GPU VRAM right now to load Kokoro-82M ({MODEL_REPO}). "
                        "Close unused apps or wait for heavy models to release memory and retry."
                    ) from offline_exc
                # Fall back to online mode if weights need initial retrieval
                try:
                    with _hf_offline_scope(False):
                        from kokoro import KPipeline

                        self._pipeline = KPipeline(
                            lang_code=self._lang_code,
                            repo_id=MODEL_REPO,
                            device=effective_device,
                        )
                        _PIPELINE_CACHE[cache_key] = self._pipeline
                except Exception as exc:  # noqa: BLE001 - missing/corrupt model weights
                    raise ModelUnavailableError(
                        f"The Kokoro model ({MODEL_REPO}) could not be loaded. Download it "
                        "once at setup into the local models directory."
                    ) from exc
            return self._pipeline


def _resolve_effective_device(requested_device: str | None) -> str | None:
    """Fall back to CPU if ``cuda`` was requested on a CPU-only PyTorch build."""
    if requested_device == "cuda":
        try:
            import torch

            if not torch.cuda.is_available():
                return "cpu"
        except Exception:  # noqa: BLE001
            return "cpu"
    return requested_device


def _concat_float_to_pcm(chunks: list[Any]) -> bytes:
    """Concatenate float audio chunks and convert to int16 PCM bytes.

    Kokoro emits ``torch.FloatTensor``s on whatever device the pipeline chose,
    and ``KPipeline`` auto-selects **cuda when it is available**. ``np.asarray``
    cannot read a CUDA tensor ("can't convert cuda:0 device type tensor"), so
    each chunk is pulled back to host memory first — the same coercion the
    Chatterbox wrapper does. Plain arrays pass through untouched.
    """
    if not chunks:
        return b""
    import numpy as np

    return pcm16_from_float(
        np.concatenate([np.asarray(_to_host(c)).reshape(-1) for c in chunks])
    )


def _collect_kokoro_chunks(
    pipeline: Any, text: str, voice: str, sample_rate: int
) -> tuple[list[Any], list[Any]]:
    """Run ``pipeline`` once and capture both host float arrays and span timings."""
    import re
    import numpy as np
    from app.services.audio.tts.base import ChunkTiming

    chunks: list[Any] = []
    timings: list[ChunkTiming] = []
    cursor = 0.0
    for graphemes, _, audio in pipeline(text, voice=voice):
        if audio is None:
            continue
        arr = np.asarray(_to_host(audio)).reshape(-1)
        if arr.size == 0:
            continue
        duration = float(arr.size) / float(sample_rate)
        span_text = str(graphemes or "").strip()
        if span_text:
            parts = [
                p.strip()
                for p in re.findall(
                    r'[^.!?]+(?:[.!?]+["\')\]]?(?=\s+|$)|$)', span_text
                )
                if p and p.strip()
            ]
            if len(parts) <= 1:
                timings.append(
                    ChunkTiming(
                        text=span_text,
                        start_time=round(cursor, 3),
                        end_time=round(cursor + duration, 3),
                    )
                )
            else:
                weights = [max(6, len(p) + 4) for p in parts]
                total_w = float(sum(weights))
                pos = cursor
                for idx, part in enumerate(parts):
                    part_end = (
                        cursor + duration
                        if idx == len(parts) - 1
                        else pos + duration * (weights[idx] / total_w)
                    )
                    timings.append(
                        ChunkTiming(
                            text=part,
                            start_time=round(pos, 3),
                            end_time=round(part_end, 3),
                        )
                    )
                    pos = part_end
        cursor += duration
        chunks.append(arr)
    return chunks, timings


def _to_host(chunk: Any) -> Any:
    """Detach a torch tensor and move it to CPU so numpy can read it."""
    for attr in ("detach", "cpu"):
        method = getattr(chunk, attr, None)
        if callable(method):
            chunk = method()
    return chunk


def evict_all_pipelines() -> int:
    """Free all cached Kokoro ``KPipeline`` instances (CPU and CUDA) to reclaim RAM/VRAM."""
    import gc

    with _KOKORO_LOCK:
        onnx_evicted = 0
        try:
            from app.services.audio.tts import kokoro_onnx_backend

            onnx_evicted = kokoro_onnx_backend.evict_onnx_sessions(gpu_only=False)
        except Exception:
            onnx_evicted = 0
        keys = list(_PIPELINE_CACHE.keys())
        for key in keys:
            _PIPELINE_CACHE.pop(key, None)
        evicted_refs = 0
        for eng in list(_LIVE_ENGINES):
            if getattr(eng, "_pipeline", None) is not None:
                eng._pipeline = None
                evicted_refs += 1
        try:
            from app.services.audio import voice_sample

            evicted_refs += voice_sample.evict_engines(cuda_only=False)
        except Exception:
            pass
        if keys or evicted_refs or onnx_evicted:
            gc.collect()
            try:
                import torch

                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:
                pass
        return len(keys) + evicted_refs + onnx_evicted


def evict_cuda_pipelines() -> int:
    """Free any CUDA-resident Kokoro ``KPipeline`` instances to reclaim VRAM.

    Called before Tier-A 12B VRAM-heavy Ollama calls when ``KOKORO_DEVICE`` is
    ``auto``/``cuda`` so Kokoro does not compete with Gemma KV caches. Next TTS
    synthesis lazily reloads the pipeline on demand.
    """
    import gc

    with _KOKORO_LOCK:
        onnx_evicted = 0
        try:
            from app.services.audio.tts import kokoro_onnx_backend

            onnx_evicted = kokoro_onnx_backend.evict_onnx_sessions(gpu_only=True)
        except Exception:
            onnx_evicted = 0
        cuda_keys = [k for k in list(_PIPELINE_CACHE.keys()) if k.endswith(":cuda")]
        for key in cuda_keys:
            _PIPELINE_CACHE.pop(key, None)
        evicted_refs = 0
        for eng in list(_LIVE_ENGINES):
            if getattr(eng, "_device", None) == "cuda" and getattr(eng, "_pipeline", None) is not None:
                eng._pipeline = None
                evicted_refs += 1
        try:
            from app.services.audio import voice_sample

            evicted_refs += voice_sample.evict_engines(cuda_only=True)
        except Exception:
            pass
        if cuda_keys or evicted_refs or onnx_evicted:
            gc.collect()
            try:
                import torch

                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:
                pass
        return len(cuda_keys) + evicted_refs + onnx_evicted


def active_device_summary() -> dict[str, Any]:
    """Return currently cached Kokoro pipeline devices for diagnostics."""
    from app.core.config import settings
    from app.services.audio.tts import kokoro_onnx_backend

    return {
        "configured_device": settings.KOKORO_DEVICE,
        "cached_pipelines": sorted(_PIPELINE_CACHE.keys()),
        "onnx_sessions": kokoro_onnx_backend.active_onnx_summary(),
    }
