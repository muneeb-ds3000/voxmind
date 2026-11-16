"""Offline local speech-to-text transcription for Voice Q&A.

Prioritizes a cached local ``faster-whisper`` model when installed with
``local_files_only=True`` (never dialing HuggingFace Hub at runtime), and
otherwise uses Windows built-in offline ``System.Speech.Recognition`` via
PowerShell without leaving the local machine.
"""

from __future__ import annotations

import io
import json
import logging
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

from app.core.config import settings

logger = logging.getLogger(__name__)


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


def _transcribe_with_faster_whisper(wav_path: Path) -> str | None:
    """Use local cached faster-whisper weights if available, never downloading."""
    try:
        from faster_whisper import WhisperModel  # type: ignore[import-not-found]
    except ImportError:
        return None

    model_root = Path(settings.MODELS_DIR) / "whisper"
    model_id = str(model_root) if model_root.exists() else "base.en"
    try:
        model = WhisperModel(model_id, device="cpu", compute_type="int8", local_files_only=True)
        segments, _ = model.transcribe(str(wav_path), beam_size=1, vad_filter=True)
        text = " ".join(seg.text.strip() for seg in segments if seg.text).strip()
        return text
    except Exception as exc:
        logger.debug("Offline faster-whisper skipped/unavailable: %s", exc)
        return None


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

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        tmp.write(wav_bytes)
        tmp_path = Path(tmp.name)

    try:
        whisper_text = _transcribe_with_faster_whisper(tmp_path)
        if whisper_text is not None:
            return whisper_text, "faster-whisper-local"
        win_text = _transcribe_with_windows_speech(tmp_path)
        return win_text, "windows-speech-offline"
    finally:
        tmp_path.unlink(missing_ok=True)


def active_stt_engine_label() -> str:
    """Report which offline speech-to-text backend is available on this host."""
    try:
        import importlib.util

        if importlib.util.find_spec("faster_whisper") is not None:
            return "faster-whisper-local"
    except Exception:
        pass
    if sys.platform == "win32":
        return "windows-speech-offline"
    return "unavailable"
