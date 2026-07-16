"""Chatterbox TTS engine (Tier A + usable GPU — §8.6).

Chatterbox is the premium voice (preferred over leading commercial TTS in blind
testing; zero-shot cloning) but needs a usable GPU for real-time synthesis — which
is why it is the Tier A primary only when a GPU is present, with Kokoro as the
CPU-only Tier A fallback. It is commercial-friendly, unlike the excluded XTTS-v2
(§8.8). Output is a float waveform, converted here to int16 PCM.

Package + model (the build-time confirm point — Gap note 9):
* package : ``chatterbox-tts`` (import ``chatterbox``) — requires PyTorch + CUDA
* model   : ``ResembleAI/chatterbox`` (HF), downloaded once at setup.

The package/torch imports and the model load are lazy, so importing this module
never requires Chatterbox or torch to be installed — tests use a fake engine.
"""

from __future__ import annotations

from typing import Any

from app.services.audio.tts.base import AudioData, pcm16_from_float
from app.services.models.errors import ModelUnavailableError

# Model identity — confirmed/adjusted at build time.
MODEL_REPO = "ResembleAI/chatterbox"

_SAMPLE_RATE = 24000


class ChatterboxEngine:
    """Tier A GPU voice. Loads the model lazily on a CUDA device; frees on ``close``."""

    name = "chatterbox"
    sample_rate = _SAMPLE_RATE

    def __init__(self, device: str | None = None) -> None:
        self._device = device
        self._model: Any = None

    def synthesize(self, text: str) -> AudioData:
        model = self._load()
        wav = model.generate(text)              # float waveform in [-1, 1]
        rate = getattr(model, "sr", self.sample_rate)
        return AudioData(pcm=pcm16_from_float(_to_1d_array(wav)), sample_rate=rate)

    def close(self) -> None:
        self._model = None

    def _load(self) -> Any:
        if self._model is not None:
            return self._model
        try:
            from chatterbox.tts import ChatterboxTTS
        except ImportError as exc:
            raise ModelUnavailableError(
                "The premium Tier A voice requires Chatterbox (with PyTorch + CUDA) "
                f"— run `pip install chatterbox-tts soundfile` (model {MODEL_REPO})."
            ) from exc
        try:
            import torch

            device = self._device or ("cuda" if torch.cuda.is_available() else "cpu")
            self._model = ChatterboxTTS.from_pretrained(device=device)
        except Exception as exc:  # noqa: BLE001 - torch/CUDA/model load failure
            raise ModelUnavailableError(
                f"The Chatterbox model ({MODEL_REPO}) could not be loaded. Ensure a "
                "usable GPU + CUDA build of PyTorch, and that the model is downloaded."
            ) from exc
        return self._model


def _to_1d_array(wav: Any) -> Any:
    """Coerce a torch tensor (or array) waveform to a 1-D numpy array."""
    detached = wav
    for attr in ("detach", "cpu"):
        method = getattr(detached, attr, None)
        if callable(method):
            detached = method()
    numpy_fn = getattr(detached, "numpy", None)
    if callable(numpy_fn):
        detached = numpy_fn()
    import numpy as np

    return np.asarray(detached).reshape(-1)
