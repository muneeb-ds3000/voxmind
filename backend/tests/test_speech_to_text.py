"""Tests for offline speech-to-text decoding, Whisper caching, and engine detection."""

from __future__ import annotations

import io
import wave

import numpy as np
import pytest

from app.core.config import settings
from app.services import speech_to_text


def _make_wav_bytes(
    *,
    sample_rate: int = 48000,
    channels: int = 2,
    seconds: float = 0.25,
    amplitude: int = 8000,
) -> bytes:
    num_frames = max(1, int(sample_rate * seconds))
    sample_seq = np.full(num_frames * channels, amplitude, dtype=np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(sample_seq.tobytes())
    return buf.getvalue()


def test_wav_bytes_to_float32_16k_resamples_stereo_and_avoids_av():
    wav = _make_wav_bytes(sample_rate=48000, channels=2, seconds=0.5, amplitude=16384)
    samples = speech_to_text._wav_bytes_to_float32_16k(wav)
    assert samples.dtype == np.float32
    assert samples.ndim == 1
    assert 7900 <= samples.size <= 8100
    assert float(samples.mean()) == pytest.approx(0.5, abs=0.01)


def test_resolve_local_whisper_and_engine_label(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "MODELS_DIR", str(tmp_path))
    assert speech_to_text._resolve_local_whisper_target() is None

    # Empty whisper folder without model.bin must not report faster-whisper ready
    whisper_dir = tmp_path / "whisper"
    whisper_dir.mkdir(parents=True)
    assert speech_to_text._resolve_local_whisper_target() is None

    # Creating model.bin makes local weights discoverable
    (whisper_dir / "model.bin").write_bytes(b"stub-ctranslate2-weights")
    resolved = speech_to_text._resolve_local_whisper_target()
    assert resolved == str(whisper_dir.resolve())
    assert speech_to_text.active_stt_engine_label() == "faster-whisper-local"


def test_transcribe_wav_bytes_prefers_local_faster_whisper_with_singleton(
    tmp_path, monkeypatch
):
    whisper_dir = tmp_path / "whisper"
    whisper_dir.mkdir(parents=True)
    (whisper_dir / "model.bin").write_bytes(b"stub")
    monkeypatch.setattr(settings, "MODELS_DIR", str(tmp_path))
    monkeypatch.setattr(speech_to_text, "_WHISPER_CACHE", {})

    calls: list[object] = []

    class FakeSegment:
        def __init__(self, text: str) -> None:
            self.text = text

    class FakeModel:
        def transcribe(self, audio, **kwargs):
            calls.append((type(audio), kwargs))
            return [FakeSegment("Explain the Decorator"), FakeSegment("Design Pattern.")], None

    monkeypatch.setattr(speech_to_text, "_get_whisper_model", lambda _id: FakeModel())

    wav = _make_wav_bytes(sample_rate=48000, channels=1, seconds=0.2)
    text, engine = speech_to_text.transcribe_wav_bytes(wav)
    assert engine == "faster-whisper-local"
    assert text == "Explain the Decorator Design Pattern."
    assert calls[0][0] is np.ndarray
    assert calls[0][1]["language"] == "en"
    assert calls[0][1]["vad_filter"] is True


def test_transcribe_wav_bytes_rejects_empty_and_overlong():
    with pytest.raises(speech_to_text.SpeechToTextUnavailableError):
        speech_to_text.transcribe_wav_bytes(b"")

    long_wav = _make_wav_bytes(sample_rate=16000, channels=1, seconds=121.0, amplitude=0)
    with pytest.raises(speech_to_text.SpeechToTextUnavailableError):
        speech_to_text.transcribe_wav_bytes(long_wav)
