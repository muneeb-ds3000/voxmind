"""Piper TTS engine (Tier C — §8.6).

Piper is the low-end king: fast neural voices that run well on very weak hardware,
tiny footprint, pure CPU, and it emits 16-bit PCM directly (no float conversion).

Package + voice model (the build-time confirm point — Gap note 9):
* package : ``piper-tts`` (import name ``piper``)
* voice   : an ``en_US`` voice from the ``rhasspy/piper-voices`` HF repo, whose
            ``.onnx`` + ``.onnx.json`` pair is downloaded once at setup into the
            local models directory; the exact voice is a configurable choice.

The package import and the voice load are both lazy, so importing this module (and
the factory) never requires ``piper-tts`` to be installed — tests use a fake engine.
"""

from __future__ import annotations

from typing import Any

from app.services.audio.tts.base import AudioData
from app.services.models.errors import ModelUnavailableError

# Voice identity — confirmed/adjusted at build time (same role as the Ollama tags).
VOICE_REPO = "rhasspy/piper-voices"
VOICE_NAME = "en_US-lessac-medium"

# Piper's medium voices are 22.05 kHz; the loaded voice's own config wins at runtime.
_DEFAULT_SAMPLE_RATE = 22050


class PiperEngine:
    """Tier C voice. Loads the ONNX voice lazily; frees it on ``close``."""

    name = "piper"
    sample_rate = _DEFAULT_SAMPLE_RATE

    def __init__(self, voice_name: str = VOICE_NAME) -> None:
        self._voice_name = voice_name
        self._voice: Any = None

    def synthesize(self, text: str) -> AudioData:
        voice = self._load()
        # Piper streams raw 16-bit PCM chunks; join them into one block. The exact
        # streaming method name is the build-time confirm point for the installed
        # piper-tts version.
        pcm = b"".join(voice.synthesize_stream_raw(text))
        rate = _voice_sample_rate(voice) or self.sample_rate
        return AudioData(pcm=pcm, sample_rate=rate)

    def close(self) -> None:
        """Drop the loaded voice so the sequential loader can reclaim its memory."""
        self._voice = None

    def _load(self) -> Any:
        if self._voice is not None:
            return self._voice
        try:
            from piper import PiperVoice
        except ImportError as exc:  # package absent
            raise ModelUnavailableError(
                "Tier C text-to-speech requires Piper — run `pip install piper-tts` "
                f"and download the '{self._voice_name}' voice from {VOICE_REPO}."
            ) from exc
        try:
            self._voice = PiperVoice.load(self._voice_name)
        except Exception as exc:  # noqa: BLE001 - missing/corrupt voice model file
            raise ModelUnavailableError(
                f"The Piper voice '{self._voice_name}' could not be loaded. "
                f"Download it once from {VOICE_REPO} into the local models directory."
            ) from exc
        return self._voice


def _voice_sample_rate(voice: Any) -> int | None:
    """Best-effort read of the loaded voice's native sample rate."""
    config = getattr(voice, "config", None)
    return getattr(config, "sample_rate", None) if config is not None else None
