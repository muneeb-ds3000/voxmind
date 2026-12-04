"""Offline local speech-to-text transcription for Voice Q&A.

Prioritizes a cached local ``faster-whisper`` model when installed with
``local_files_only=True`` (never dialing HuggingFace Hub at runtime), and
otherwise uses Windows built-in offline ``System.Speech.Recognition`` via
PowerShell without leaving the local machine.
"""

from __future__ import annotations

import importlib.util
import io
import json
import logging
import subprocess
import sys
import tempfile
import threading
import wave
from pathlib import Path
from typing import Any

from app.core.config import settings

logger = logging.getLogger(__name__)

_WHISPER_LOCK = threading.Lock()
_WHISPER_CACHE: dict[str, Any] = {}


class SpeechToTextUnavailableError(RuntimeError):
    """Raised when no offline speech recognition engine can transcribe audio."""


def _validate_wav_bytes(wav_bytes: bytes) -> tuple[int, float]:
    """Verify uploaded bytes form a readable WAV stream; return (sample_rate, seconds)."""
    try:
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            frames = wf.getnframes()
            rate = wf.getframerate()
            if rate <= 0 or frames <= 0:
                raise SpeechToTextUnavailableError("Recorded audio clip is empty.")
            return rate, frames / float(rate)
    except wave.Error as exc:
        raise SpeechToTextUnavailableError(
            "Unsupported audio upload: expected uncompressed WAV audio."
        ) from exc


def _wav_bytes_to_float32_16k(wav_bytes: bytes) -> Any:
    """Decode uncompressed PCM WAV bytes directly into 16 kHz mono float32 numpy samples.

    Decoding with stdlib ``wave`` + ``numpy`` avoids ``faster_whisper.decode_audio``
    calling ``av.open(..., metadata_errors="ignore")``, which breaks on PyAV >= 19.
    """
    import numpy as np

    with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
        channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        sample_rate = wf.getframerate()
        raw_frames = wf.readframes(wf.getnframes())

    if sampwidth == 1:
        pcm = (np.frombuffer(raw_frames, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    elif sampwidth == 2:
        pcm = np.frombuffer(raw_frames, dtype=np.int16).astype(np.float32) / 32768.0
    elif sampwidth == 4:
        pcm = np.frombuffer(raw_frames, dtype=np.int32).astype(np.float32) / 2147483648.0
    else:
        raise ValueError(f"Unsupported WAV sample width: {sampwidth} bytes")

    if channels > 1:
        pcm = pcm.reshape(-1, channels).mean(axis=1)

    if sample_rate != 16000 and pcm.size > 0:
        target_len = max(1, int(round(pcm.size * (16000.0 / float(sample_rate)))))
        pcm = np.interp(
            np.linspace(0.0, float(pcm.size - 1), target_len),
            np.arange(pcm.size, dtype=np.float64),
            pcm,
        ).astype(np.float32)

    return pcm


def _resolve_local_whisper_target() -> str | None:
    """Return local directory path or cached HF repo id if offline Whisper weights exist."""
    model_root = (Path(settings.MODELS_DIR) / "whisper").resolve()
    if (model_root / "model.bin").is_file():
        return str(model_root)

    # Check if base.en was separately cached under MODELS_DIR/hf without hitting network.
    hf_repo_dir = (
        Path(settings.MODELS_DIR) / "hf" / "hub" / "models--Systran--faster-whisper-base.en"
    ).resolve()
    if hf_repo_dir.exists() and any(hf_repo_dir.rglob("model.bin")):
        return "base.en"
    return None


def _get_whisper_model(model_id: str) -> Any:
    """Load and cache the CTranslate2 INT8 Whisper model for low-latency queries."""
    with _WHISPER_LOCK:
        cached = _WHISPER_CACHE.get(model_id)
        if cached is not None:
            return cached
        from faster_whisper import WhisperModel  # type: ignore[import-not-found]

        model = WhisperModel(
            model_id,
            device="cpu",
            compute_type="int8",
            local_files_only=True,
        )
        _WHISPER_CACHE[model_id] = model
        return model


def evict_whisper_cache() -> int:
    """Free cached Whisper models to reclaim system RAM on constrained tiers."""
    import gc

    with _WHISPER_LOCK:
        count = len(_WHISPER_CACHE)
        _WHISPER_CACHE.clear()
    if count:
        gc.collect()
    return count


def _transcribe_with_faster_whisper(wav_bytes: bytes) -> str | None:
    """Use staged offline faster-whisper weights if available, never downloading."""
    if importlib.util.find_spec("faster_whisper") is None:
        return None

    model_id = _resolve_local_whisper_target()
    if model_id is None:
        return None

    should_evict_after = False
    try:
        from app.core.tiers import get_active_profile, get_active_tier
        from app.core.tiers.mapping import RAM_12G_MIN

        decision = get_active_tier()
        prof = get_active_profile()
        if prof.strict_sequential and decision.signals.ram_bytes < RAM_12G_MIN:
            should_evict_after = True
            if prof.model:
                from app.services.models import ollama_client

                ollama_client.unload_model(prof.model)
    except Exception:
        pass

    try:
        audio = _wav_bytes_to_float32_16k(wav_bytes)
        model = _get_whisper_model(model_id)
        segments, _ = model.transcribe(
            audio,
            language="en",
            beam_size=2,
            vad_filter=True,
        )
        text = " ".join(seg.text.strip() for seg in segments if seg.text).strip()
        return text
    except Exception as exc:
        logger.warning("Offline faster-whisper transcription failed cleanly; falling back: %s", exc)
        return None
    finally:
        if should_evict_after:
            evict_whisper_cache()


_WIN_SPEECH_PS = r"""
param([string]$WavPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
Add-Type -ReferencedAssemblies @("System.Speech", "System.Core") -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Speech.Recognition;
using System.Threading;

public static class VoxMindOfflineStt {
    public static string TranscribeFile(string wavPath) {
        var recognizers = SpeechRecognitionEngine.InstalledRecognizers();
        if (recognizers == null || recognizers.Count == 0) {
            throw new InvalidOperationException("No offline Windows speech recognizer installed.");
        }
        using (var rec = new SpeechRecognitionEngine(recognizers[0].Culture))
        using (var done = new ManualResetEvent(false)) {
            var parts = new List<string>();
            Exception asyncErr = null;
            rec.LoadGrammar(new DictationGrammar());
            rec.SpeechRecognized += (s, e) => {
                if (e.Result != null && !string.IsNullOrWhiteSpace(e.Result.Text)) {
                    lock (parts) { parts.Add(e.Result.Text.Trim()); }
                }
            };
            rec.RecognizeCompleted += (s, e) => {
                if (e.Error != null) asyncErr = e.Error;
                done.Set();
            };
            rec.SetInputToWaveFile(wavPath);
            rec.RecognizeAsync(RecognizeMode.Multiple);
            done.WaitOne(18000);
            try { rec.RecognizeAsyncCancel(); } catch { }
            try { rec.SetInputToNull(); } catch { }
            if (asyncErr != null) throw asyncErr;
            return string.Join(" ", parts).Trim();
        }
    }
}
"@
try {
    $cultures = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
    if (-not $cultures -or $cultures.Count -eq 0) {
        Write-Output (@{ ok = $false; error = "No offline Windows speech recognizer installed." } | ConvertTo-Json -Compress)
        exit 0
    }
    $text = [VoxMindOfflineStt]::TranscribeFile($WavPath)
    Write-Output (@{ ok = $true; text = $text } | ConvertTo-Json -Compress)
} catch {
    Write-Output (@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress)
}
"""


def _transcribe_with_windows_speech(wav_path: Path) -> str:
    """Transcribe a local WAV file via Windows built-in offline System.Speech."""
    if sys.platform != "win32":
        raise SpeechToTextUnavailableError(
            "Offline dictation requires Windows Speech Recognition or local faster-whisper."
        )

    with tempfile.NamedTemporaryFile(
        mode="w", suffix=".ps1", delete=False, encoding="utf-8"
    ) as script_file:
        script_file.write(_WIN_SPEECH_PS)
        script_path = Path(script_file.name)

    try:
        proc = subprocess.run(
            [
                "powershell.exe",
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(script_path),
                "-WavPath",
                str(wav_path),
            ],
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise SpeechToTextUnavailableError("Offline voice recognition timed out.") from exc
    finally:
        script_path.unlink(missing_ok=True)

    raw_out = (proc.stdout or "").strip()
    if proc.returncode != 0 or not raw_out:
        err_msg = (proc.stderr or raw_out or "Windows Speech engine failed.").strip()
        raise SpeechToTextUnavailableError(err_msg)

    try:
        payload = json.loads(raw_out.splitlines()[-1])
    except json.JSONDecodeError as exc:
        raise SpeechToTextUnavailableError(
            "Could not parse offline speech recognizer response."
        ) from exc

    if not payload.get("ok"):
        raise SpeechToTextUnavailableError(
            str(payload.get("error") or "Offline Windows speech recognizer unavailable.")
        )
    return str(payload.get("text") or "").strip()


def transcribe_wav_bytes(wav_bytes: bytes) -> tuple[str, str]:
    """Transcribe WAV audio 100% locally and return ``(transcript, engine_name)``."""
    if not wav_bytes:
        raise SpeechToTextUnavailableError("Empty audio upload.")
    _, duration = _validate_wav_bytes(wav_bytes)
    if duration > 120.0:
        raise SpeechToTextUnavailableError("Voice query must be under 2 minutes.")

    whisper_text = _transcribe_with_faster_whisper(wav_bytes)
    if whisper_text is not None:
        return whisper_text, "faster-whisper-local"

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        tmp.write(wav_bytes)
        tmp_path = Path(tmp.name)

    try:
        win_text = _transcribe_with_windows_speech(tmp_path)
        return win_text, "windows-speech-offline"
    finally:
        tmp_path.unlink(missing_ok=True)


def active_stt_engine_label() -> str:
    """Report which offline speech-to-text backend is available on this host."""
    try:
        if (
            importlib.util.find_spec("faster_whisper") is not None
            and _resolve_local_whisper_target() is not None
        ):
            return "faster-whisper-local"
    except Exception:
        pass
    if sys.platform == "win32":
        return "windows-speech-offline"
    return "unavailable"
