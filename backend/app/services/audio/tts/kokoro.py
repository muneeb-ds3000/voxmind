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

from app.services.audio.tts.base import AudioData, pcm16_from_float
from app.services.models.errors import ModelUnavailableError

# Model + voice identity — confirmed/adjusted at build time.
MODEL_REPO = "hexgrad/Kokoro-82M"
LANG_CODE = "a"          # 'a' = American English
VOICE = "af_heart"

_SAMPLE_RATE = 24000


class KokoroEngine:
    """Tier B / Tier A-CPU voice. Builds the pipeline lazily; frees it on ``close``."""

    name = "kokoro"
    sample_rate = _SAMPLE_RATE

    def __init__(self, voice: str = VOICE, lang_code: str = LANG_CODE) -> None:
        self._voice = voice
        self._lang_code = lang_code
        self._pipeline: Any = None

    def synthesize(self, text: str) -> AudioData:
        pipeline = self._load()
        # Kokoro yields (graphemes, phonemes, audio) tuples; we keep the float
        # audio of each and concatenate. Exact tuple shape is the build-time
        # confirm point for the installed kokoro version.
        chunks = [audio for _, _, audio in pipeline(text, voice=self._voice)]
        pcm = _concat_float_to_pcm(chunks)
        return AudioData(pcm=pcm, sample_rate=self.sample_rate)

    def close(self) -> None:
        self._pipeline = None

    def _load(self) -> Any:
        if self._pipeline is not None:
            return self._pipeline
        try:
            from kokoro import KPipeline
        except ImportError as exc:
            raise ModelUnavailableError(
                "This tier's voice requires Kokoro-82M — run `pip install kokoro "
                f"soundfile` (model {MODEL_REPO}, downloaded once at setup)."
            ) from exc
        try:
            self._pipeline = KPipeline(lang_code=self._lang_code)
        except Exception as exc:  # noqa: BLE001 - missing/corrupt model weights
            raise ModelUnavailableError(
                f"The Kokoro model ({MODEL_REPO}) could not be loaded. Download it "
                "once at setup into the local models directory."
            ) from exc
        return self._pipeline


def _concat_float_to_pcm(chunks: list[Any]) -> bytes:
    """Concatenate float audio chunks and convert to int16 PCM bytes."""
    if not chunks:
        return b""
    import numpy as np

    return pcm16_from_float(np.concatenate([np.asarray(c).reshape(-1) for c in chunks]))
