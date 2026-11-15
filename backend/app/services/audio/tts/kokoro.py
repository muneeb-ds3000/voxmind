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

from typing import Any

from app.services.audio.tts import voices
from app.services.audio.tts.base import AudioData, pcm16_from_float
from app.services.models.errors import ModelUnavailableError

# Model + voice identity — confirmed/adjusted at build time.
MODEL_REPO = "hexgrad/Kokoro-82M"
VOICE = voices.DEFAULT_VOICE

_SAMPLE_RATE = 24000
_PIPELINE_CACHE: dict[str, Any] = {}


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

    def synthesize(self, text: str) -> AudioData:
        pipeline = self._load()
        # Kokoro yields Result objects whose __iter__ deliberately unpacks as
        # (graphemes, phonemes, audio) — confirmed against kokoro 0.9.4. A chunk's
        # audio is None when a segment produced no speech, so those are dropped.
        chunks = [
            audio for _, _, audio in pipeline(text, voice=self._voice)
            if audio is not None
        ]
        pcm = _concat_float_to_pcm(chunks)
        return AudioData(pcm=pcm, sample_rate=self.sample_rate)

    def set_voice(self, voice: str | None) -> None:
        """Switch voice without rebuilding the pipeline.

        Kokoro takes the voice per call, not at construction, so one loaded
        pipeline serves every voice of the same accent. That matters for the
        Settings previews: building a fresh engine per voice made each new
        preview pay the model load again (measured at ~80s), when only the first
        one needs to.

        Returns silently for a voice from the other accent — the caller checks
        ``lang_code`` when that matters.
        """
        self._voice = voices.resolve(voice)

    @property
    def lang_code(self) -> str:
        return self._lang_code

    def close(self) -> None:
        self._pipeline = None

    def _load(self) -> Any:
        if self._pipeline is not None:
            return self._pipeline
        cache_key = f"{self._lang_code}:{self._device}"
        if cache_key in _PIPELINE_CACHE:
            self._pipeline = _PIPELINE_CACHE[cache_key]
            return self._pipeline
        try:
            from kokoro import KPipeline
        except ImportError as exc:
            raise ModelUnavailableError(
                "This tier's voice requires Kokoro-82M — run `pip install kokoro "
                f"soundfile` (model {MODEL_REPO}, downloaded once at setup)."
            ) from exc
        try:
            import os
            # First attempt offline to guarantee instant local execution with 0 network latency
            os.environ["HF_HUB_OFFLINE"] = "1"
            os.environ["HF_HUB_DISABLE_SYMLINKS_WARNING"] = "1"
            self._pipeline = KPipeline(
                lang_code=self._lang_code,
                repo_id=MODEL_REPO,
                device=self._device,
            )
            _PIPELINE_CACHE[cache_key] = self._pipeline
        except Exception as offline_exc:
            msg_lower = str(offline_exc).lower()
            if isinstance(offline_exc, MemoryError) or "not enough memory" in msg_lower or "out of memory" in msg_lower:
                raise ModelUnavailableError(
                    f"Not enough system RAM or GPU VRAM right now to load Kokoro-82M ({MODEL_REPO}). "
                    "Close unused apps or wait for heavy models to release memory and retry."
                ) from offline_exc
            # Fall back to online mode if weights need initial retrieval
            try:
                import os
                os.environ.pop("HF_HUB_OFFLINE", None)
                self._pipeline = KPipeline(
                    lang_code=self._lang_code,
                    repo_id=MODEL_REPO,
                    device=self._device,
                )
                _PIPELINE_CACHE[cache_key] = self._pipeline
            except Exception as exc:  # noqa: BLE001 - missing/corrupt model weights
                raise ModelUnavailableError(
                    f"The Kokoro model ({MODEL_REPO}) could not be loaded. Download it "
                    "once at setup into the local models directory."
                ) from exc
        return self._pipeline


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


def _to_host(chunk: Any) -> Any:
    """Detach a torch tensor and move it to CPU so numpy can read it."""
    for attr in ("detach", "cpu"):
        method = getattr(chunk, attr, None)
        if callable(method):
            chunk = method()
    return chunk
