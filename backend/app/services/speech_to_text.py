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
_MOONSHINE_LOCK = threading.Lock()
_MOONSHINE_CACHE: dict[str, Any] = {}
_MOONSHINE_ARTIFACT_NAMES = frozenset(
    {"moonshine-tiny-encoder", "moonshine-tiny-decoder", "moonshine-tiny-tokenizer"}
)


def _moonshine_paths() -> tuple[Path, Path, Path]:
    root = Path(settings.MODELS_DIR) / "weights"
    enc = root / "moonshine-tiny-encoder" / (
        Path(settings.MOONSHINE_ENCODER_URL).name or "encoder_model_quantized.onnx"
    )
    dec = root / "moonshine-tiny-decoder" / (
        Path(settings.MOONSHINE_DECODER_URL).name or "decoder_model_merged_quantized.onnx"
    )
    tok = root / "moonshine-tiny-tokenizer" / (
        Path(settings.MOONSHINE_TOKENIZER_URL).name or "tokenizer.json"
    )
    return enc, dec, tok


def is_moonshine_installed() -> bool:
    if importlib.util.find_spec("onnxruntime") is None:
        return False
    enc, dec, tok = _moonshine_paths()
    return enc.is_file() and dec.is_file() and tok.is_file()


def delete_moonshine_weights() -> dict[str, Any]:
    import shutil

    evict_whisper_cache()
    root = Path(settings.MODELS_DIR) / "weights"
    for sub in ("moonshine-tiny-encoder", "moonshine-tiny-decoder", "moonshine-tiny-tokenizer"):
        d = root / sub
        if d.is_dir():
            shutil.rmtree(d, ignore_errors=True)
    return stt_status_dict()


def _trim_silence_vad(pcm_16k: Any, *, frame_ms: int = 30, rms_thresh: float = 0.008) -> Any:
    """Fast zero-dependency energy VAD trimmer eliminating dead leading/trailing silence."""
    import numpy as np

    arr = np.asarray(pcm_16k, dtype=np.float32).reshape(-1)
    if arr.size < 1600:
        return arr
    frame_len = max(160, int(16000 * frame_ms / 1000))
    n_frames = arr.size // frame_len
    if n_frames <= 2:
        return arr
    frames = arr[: n_frames * frame_len].reshape(n_frames, frame_len)
    rms = np.sqrt(np.mean(frames * frames, axis=1))
    voiced = np.where(rms >= rms_thresh)[0]
    if voiced.size == 0:
        return arr
    # Keep a 150ms speech pad on each side so initial consonants aren't clipped.
    pad = max(1, int(150 / frame_ms))
    start_f = max(0, int(voiced[0]) - pad)
    end_f = min(n_frames, int(voiced[-1]) + 1 + pad)
    trimmed = arr[start_f * frame_len : end_f * frame_len]
    return trimmed if trimmed.size >= 800 else arr


def _decode_moonshine_tokens(token_ids: list[int], tok_json: dict[str, Any]) -> str:
    vocab = (tok_json.get("model") or {}).get("vocab") or {}
    id_to_tok: dict[int, str] = {}
    if isinstance(vocab, dict):
        for piece, idx in vocab.items():
            id_to_tok[int(idx)] = str(piece)
    elif isinstance(vocab, list):
        for idx, item in enumerate(vocab):
            if isinstance(item, (list, tuple)) and item:
                id_to_tok[idx] = str(item[0])
    pieces = [id_to_tok.get(i, "") for i in token_ids if i not in (0, 1, 2)]
    text = "".join(pieces).replace("\u2581", " ").replace("Ġ", " ")
    return " ".join(text.split()).strip()


def _transcribe_with_moonshine(wav_bytes: bytes) -> str | None:
    """Linear-time local Moonshine Tiny INT8 ONNX transcription (no 30s Whisper padding, B2)."""
    if not is_moonshine_installed():
        return None
    try:
        import numpy as np
        import onnxruntime as ort  # type: ignore[import-not-found]

        enc_p, dec_p, tok_p = _moonshine_paths()
        with _MOONSHINE_LOCK:
            bundle = _MOONSHINE_CACHE.get("moonshine")
            if bundle is None:
                opts = ort.SessionOptions()
                opts.intra_op_num_threads = 2
                enc_sess = ort.InferenceSession(
                    str(enc_p), sess_options=opts, providers=["CPUExecutionProvider"]
                )
                dec_sess = ort.InferenceSession(
                    str(dec_p), sess_options=opts, providers=["CPUExecutionProvider"]
                )
                tok_json = json.loads(tok_p.read_text(encoding="utf-8"))
                bundle = (enc_sess, dec_sess, tok_json)
                _MOONSHINE_CACHE["moonshine"] = bundle
            enc_sess, dec_sess, tok_json = bundle

        pcm = _trim_silence_vad(_wav_bytes_to_float32_16k(wav_bytes))
        if pcm.size == 0:
            return ""
        audio_in = pcm[None, :].astype(np.float32)
        enc_input_name = enc_sess.get_inputs()[0].name
        enc_hidden = enc_sess.run(None, {enc_input_name: audio_in})[0]

        dec_inputs = {inp.name: inp for inp in dec_sess.get_inputs()}
        bos_id, eos_id = 1, 2
        max_tokens = max(16, min(192, int(round((pcm.size / 16000.0) * 8.0)) + 16))
        tokens = [bos_id]
        # Greedy decode using non-cached merged decoder path (fast for short <15s voice queries).
        past_cache: dict[str, Any] = {}
        for inp_name, inp_meta in dec_inputs.items():
            if inp_name.startswith("past_key_values."):
                shape = [d if isinstance(d, int) and d > 0 else (1 if i == 0 else 0) for i, d in enumerate(inp_meta.shape)]
                past_cache[inp_name] = np.zeros(shape, dtype=np.float32)

        for step in range(max_tokens):
            feed: dict[str, Any] = {}
            if "input_ids" in dec_inputs:
                feed["input_ids"] = np.array([[tokens[-1]]], dtype=np.int64)
            if "encoder_hidden_states" in dec_inputs:
                feed["encoder_hidden_states"] = enc_hidden
            if "use_cache_branch" in dec_inputs:
                feed["use_cache_branch"] = np.array([step > 0], dtype=bool)
            feed.update(past_cache)
            outputs = dec_sess.run(None, feed)
            logits = np.asarray(outputs[0])
            next_id = int(np.argmax(logits[0, -1, :]))
            if next_id == eos_id:
                break
            tokens.append(next_id)
            if len(outputs) > 1 and past_cache:
                out_names = [o.name for o in dec_sess.get_outputs()[1:]]
                for o_name, o_val in zip(out_names, outputs[1:]):
                    p_name = o_name.replace("present.", "past_key_values.", 1)
                    if p_name in past_cache:
                        if step == 0 or ".decoder." in p_name:
                            past_cache[p_name] = o_val
        return _decode_moonshine_tokens(tokens[1:], tok_json)
    except Exception as exc:
        logger.warning("Moonshine ONNX transcription failed cleanly; falling back: %s", exc)
        return None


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


def _resolve_whisper_device() -> tuple[str, str]:
    """Use CUDA float16 on Tier A NVIDIA GPUs when CTranslate2 CUDA is present, else INT8 CPU (B2)."""
    try:
        from app.core.tiers import get_active_tier

        if get_active_tier().gpu_usable:
            import ctranslate2  # type: ignore[import-not-found]

            if int(ctranslate2.get_cuda_device_count()) > 0:
                return "cuda", "float16"
    except Exception:
        pass
    return "cpu", "int8"


def _get_whisper_model(model_id: str) -> Any:
    """Load and cache the CTranslate2 Whisper model (CUDA float16 on GPU, INT8 on CPU)."""
    device, compute_type = _resolve_whisper_device()
    cache_key = f"{model_id}:{device}:{compute_type}"
    with _WHISPER_LOCK:
        cached = _WHISPER_CACHE.get(cache_key)
        if cached is not None:
            return cached
        from faster_whisper import WhisperModel  # type: ignore[import-not-found]

        try:
            model = WhisperModel(
                model_id,
                device=device,
                compute_type=compute_type,
                local_files_only=True,
            )
        except Exception:
            if device != "cpu":
                model = WhisperModel(
                    model_id,
                    device="cpu",
                    compute_type="int8",
                    local_files_only=True,
                )
            else:
                raise
        _WHISPER_CACHE[cache_key] = model
        return model


def evict_whisper_cache() -> int:
    """Free cached Whisper & Moonshine STT models to reclaim system RAM/VRAM."""
    import gc

    with _WHISPER_LOCK:
        count = len(_WHISPER_CACHE)
        _WHISPER_CACHE.clear()
    with _MOONSHINE_LOCK:
        count += len(_MOONSHINE_CACHE)
        _MOONSHINE_CACHE.clear()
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
        audio = _trim_silence_vad(_wav_bytes_to_float32_16k(wav_bytes))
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

    pref = (getattr(settings, "STT_PREFERRED_ENGINE", "auto") or "auto").strip().lower()
    if pref in ("auto", "moonshine"):
        moonshine_text = _transcribe_with_moonshine(wav_bytes)
        if moonshine_text is not None:
            return moonshine_text, "moonshine-onnx-local"

    if pref in ("auto", "faster_whisper", "moonshine"):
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
        pref = (getattr(settings, "STT_PREFERRED_ENGINE", "auto") or "auto").strip().lower()
        if pref in ("auto", "moonshine") and is_moonshine_installed():
            return "moonshine-onnx-local"
        if (
            importlib.util.find_spec("faster_whisper") is not None
            and _resolve_local_whisper_target() is not None
        ):
            dev, _ = _resolve_whisper_device()
            return "faster-whisper-cuda" if dev == "cuda" else "faster-whisper-local"
    except Exception:
        pass
    if sys.platform == "win32":
        return "windows-speech-offline"
    return "unavailable"


def stt_status_dict() -> dict[str, Any]:
    from app.services.provisioning import provisioner

    return {
        "active_engine": active_stt_engine_label(),
        "moonshine_installed": is_moonshine_installed(),
        "moonshine_downloading": provisioner.is_running_for(_MOONSHINE_ARTIFACT_NAMES),
        "moonshine_size_mb": 31,
        "whisper_installed": _resolve_local_whisper_target() is not None,
    }
