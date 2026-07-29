"""Piper TTS engine (Tier C — §8.6).

Piper is the low-end king: fast neural voices that run well on very weak hardware,
tiny footprint, pure CPU, and it emits 16-bit PCM directly (no float conversion).

Package + voice model (the build-time confirm point — Gap note 9), **confirmed
against piper-tts 1.6.0**:

* package : ``piper-tts`` (import name ``piper``)
* voice   : an ``en_US`` voice from the ``rhasspy/piper-voices`` HF repo, whose
            ``.onnx`` + ``.onnx.json`` pair the setup download manager fetches
            into ``MODELS_DIR/weights/piper-voice/`` (§7.3).

Two API details this wrapper depends on, both verified against the installed
package rather than assumed:

* ``PiperVoice.load()`` takes a **filesystem path to the .onnx model**, not a
  voice name, and guesses its JSON config as ``<model_path>.json`` — which is
  exactly how the files are named in the Hugging Face repo.
* ``voice.synthesize(text)`` yields ``AudioChunk`` objects; each exposes
  ``audio_int16_bytes`` (already the PCM this module needs) and ``sample_rate``.
  The older ``synthesize_stream_raw()`` no longer exists.

The package import and the voice load are both lazy, so importing this module (and
the factory) never requires ``piper-tts`` to be installed — tests use a fake engine.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from app.core.config import settings
from app.services.audio.tts.base import AudioData
from app.services.models.errors import ModelUnavailableError

# Voice identity — confirmed/adjusted at build time (same role as the Ollama tags).
VOICE_REPO = "rhasspy/piper-voices"
VOICE_NAME = "en_US-lessac-medium"

# Where the setup download manager places this artifact (provisioner._weights_dir).
_WEIGHTS_SUBDIR = "piper-voice"

# Piper's medium voices are 22.05 kHz; the loaded voice's own config wins at runtime.
_DEFAULT_SAMPLE_RATE = 22050


def find_voice_model(voice_name: str = VOICE_NAME) -> Path | None:
    """Locate the downloaded ``<voice_name>.onnx`` under the local models dir.

    The Hugging Face repo is laid out ``en/en_US/lessac/medium/...``, so the file
    sits several levels below the artifact root; searching for it keeps this
    wrapper independent of that layout (and of any future voice choice).
    """
    root = Path(settings.MODELS_DIR) / "weights" / _WEIGHTS_SUBDIR
    if not root.is_dir():
        return None
    return next(iter(sorted(root.rglob(f"{voice_name}.onnx"))), None)


class PiperEngine:
    """Tier C voice. Loads the ONNX voice lazily; frees it on ``close``."""

    name = "piper"
    sample_rate = _DEFAULT_SAMPLE_RATE

    def __init__(self, voice_name: str = VOICE_NAME, model_path: str | Path | None = None) -> None:
        self._voice_name = voice_name
        self._model_path = Path(model_path) if model_path else None
        self._voice: Any = None

    def synthesize(self, text: str) -> AudioData:
        voice = self._load()
        # Piper streams AudioChunks; each already carries int16 PCM bytes, so the
        # whole utterance is a plain byte-join (no float conversion, per §8.6).
        pcm = bytearray()
        rate: int | None = None
        for chunk in voice.synthesize(text):
            pcm += chunk.audio_int16_bytes
            if rate is None:
                rate = getattr(chunk, "sample_rate", None)
        return AudioData(
            pcm=bytes(pcm), sample_rate=rate or _voice_sample_rate(voice) or self.sample_rate
        )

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

        model_path = self._model_path or find_voice_model(self._voice_name)
        if model_path is None or not Path(model_path).is_file():
            raise ModelUnavailableError(
                f"The Piper voice '{self._voice_name}' is not downloaded. Run the "
                f"first-run setup to fetch it from {VOICE_REPO} into "
                f"{settings.MODELS_DIR}/weights/{_WEIGHTS_SUBDIR}."
            )

        try:
            self._voice = PiperVoice.load(str(model_path))
        except Exception as exc:  # noqa: BLE001 - missing/corrupt voice model file
            raise ModelUnavailableError(
                f"The Piper voice '{self._voice_name}' could not be loaded from "
                f"{model_path}. Re-run the first-run setup to download it again."
            ) from exc
        return self._voice


def _voice_sample_rate(voice: Any) -> int | None:
    """Best-effort read of the loaded voice's native sample rate."""
    config = getattr(voice, "config", None)
    return getattr(config, "sample_rate", None) if config is not None else None
