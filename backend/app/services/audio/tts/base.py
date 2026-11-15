"""The ``TTSEngine`` protocol and the ``AudioData`` value type.

``AudioData`` carries **mono, signed 16-bit little-endian PCM** frames plus the
sample rate. 16-bit PCM is the lingua franca of the stdlib ``wave`` module, so
concatenation is a plain byte-join and writing a WAV needs no third-party encoder
(Audio brief Gap note 1). Each engine emits at its own native rate — Piper
~22.05 kHz, Kokoro/Chatterbox 24 kHz — which is written verbatim (no resampling).

Neural engines (Kokoro/Chatterbox) natively produce float arrays; their wrappers
convert to int16 PCM via ``pcm16_from_float`` (which lazy-imports numpy — present
whenever a real neural engine is installed). Piper yields int16 PCM directly.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class ChunkTiming:
    """Frame-accurate alignment span emitted by a neural TTS chunk."""

    text: str
    start_time: float
    end_time: float


@dataclass(frozen=True)
class AudioData:
    """A block of mono PCM audio: raw 16-bit little-endian frames + sample rate."""

    pcm: bytes
    sample_rate: int
    sample_width: int = 2   # bytes per sample (16-bit)
    channels: int = 1
    timings: tuple[ChunkTiming, ...] = ()

    @property
    def frame_count(self) -> int:
        """Number of audio frames (samples per channel)."""
        bytes_per_frame = self.sample_width * self.channels
        return len(self.pcm) // bytes_per_frame if bytes_per_frame else 0

    @property
    def duration_seconds(self) -> float:
        """Playback length in seconds (``frames / sample_rate``)."""
        return self.frame_count / self.sample_rate if self.sample_rate else 0.0


class TTSEngine(Protocol):
    """A tier's text-to-speech voice.

    Implementations lazy-load their heavy model on first ``synthesize`` and expose
    an optional ``close()`` so the sequential loader can free it (§6.4). ``name``
    is persisted to ``generated_audio.engine``; ``sample_rate`` is the engine's
    native rate.
    """

    name: str
    sample_rate: int

    def synthesize(self, text: str) -> AudioData:
        """Synthesize ``text`` into a single ``AudioData`` block."""
        ...


def pcm16_from_float(samples) -> bytes:
    """Convert float samples in [-1, 1] to little-endian int16 PCM ``bytes``.

    Used by the neural engine wrappers (Kokoro/Chatterbox) to normalize their
    float output into the common PCM representation. numpy is imported lazily —
    it is only reached on the real-engine path, where numpy is always installed
    (it backs those TTS packages); the stdlib WAV path never needs it.
    """
    import numpy as np

    arr = np.asarray(samples, dtype=np.float32).reshape(-1)
    arr = np.clip(arr, -1.0, 1.0)
    return (arr * 32767.0).round().astype("<i2").tobytes()
