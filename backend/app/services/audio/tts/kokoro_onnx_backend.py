"""Kokoro ONNX + DirectML accelerated TTS backend (with CPU fallback).

Reuses the exact voice IDs and 24 kHz 16-bit mono PCM output contract as
``KokoroEngine`` (zero quality loss in FP32, plus an optional compact FP16
weight variant). When DirectML is present in ``onnxruntime``, inference runs
hardware-accelerated across NVIDIA, AMD, and Intel GPUs without requiring a
~4 GB CUDA PyTorch installation.
"""

from __future__ import annotations

import gc
import importlib.util
import json
import logging
import os
import re
import shutil
import threading
from pathlib import Path
from typing import Any

from app.core.config import settings
from app.services.audio.tts.base import ChunkTiming, pcm16_from_float

logger = logging.getLogger(__name__)

_SAMPLE_RATE = 24000
_SENTENCE_SPLIT_RE = re.compile(r'[^.!?]+(?:[.!?]+["\')\]]?(?=\s+|$)|$)')
_MAX_SENTENCE_CHARS = 350

_TTS_ARTIFACT_NAMES = frozenset(
    {"kokoro-onnx-voices", "kokoro-onnx-fp32", "kokoro-onnx-fp16"}
)
_FP32_TOTAL_MB = 338
_FP16_TOTAL_MB = 196

_ONNX_LOCK = threading.RLock()
_ONNX_CACHE: dict[str, tuple[Any, str]] = {}
_dml_runtime_failed = False
_dml_runtime_reason: str | None = None


def _weights_root() -> Path:
    return Path(settings.MODELS_DIR) / "weights"


def _config_path() -> Path:
    return _weights_root() / "kokoro-onnx-config.json"


def voices_path() -> Path:
    name = Path(settings.KOKORO_ONNX_VOICES_URL).name or "voices-v1.0.bin"
    return _weights_root() / "kokoro-onnx-voices" / name


def model_path_for(precision: str) -> Path:
    norm = (precision or "fp32").strip().lower()
    if norm == "fp16":
        filename = Path(settings.KOKORO_ONNX_FP16_URL).name or "kokoro-v1.0.fp16.onnx"
        return _weights_root() / "kokoro-onnx-fp16" / filename
    filename = Path(settings.KOKORO_ONNX_FP32_URL).name or "kokoro-v1.0.onnx"
    return _weights_root() / "kokoro-onnx-fp32" / filename


def is_package_installed() -> bool:
    return (
        importlib.util.find_spec("kokoro_onnx") is not None
        and importlib.util.find_spec("onnxruntime") is not None
    )


def available_providers() -> list[str]:
    try:
        import onnxruntime as ort  # type: ignore[import-not-found]

        return [str(p) for p in ort.get_available_providers()]
    except Exception:  # noqa: BLE001
        return []


def is_directml_available() -> bool:
    return "DmlExecutionProvider" in available_providers()


def read_config() -> dict[str, Any]:
    default_prec = (settings.KOKORO_ONNX_PRECISION or "fp32").strip().lower()
    if default_prec not in ("fp32", "fp16"):
        default_prec = "fp32"
    base = {"enabled": True, "precision": default_prec, "use_gpu": True}
    cfg_file = _config_path()
    try:
        if cfg_file.is_file():
            raw = json.loads(cfg_file.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                if isinstance(raw.get("enabled"), bool):
                    base["enabled"] = raw["enabled"]
                if raw.get("precision") in ("fp32", "fp16"):
                    base["precision"] = raw["precision"]
                if isinstance(raw.get("use_gpu"), bool):
                    base["use_gpu"] = raw["use_gpu"]
    except Exception:  # noqa: BLE001
        logger.debug("Could not read %s; using defaults.", cfg_file, exc_info=True)
    return base


def write_config(
    *,
    enabled: bool | None = None,
    precision: str | None = None,
    use_gpu: bool | None = None,
) -> dict[str, Any]:
    cur = read_config()
    if enabled is not None:
        cur["enabled"] = bool(enabled)
    if precision is not None:
        norm = precision.strip().lower()
        if norm not in ("fp32", "fp16"):
            raise ValueError(f"Invalid Kokoro ONNX precision: {precision!r}")
        cur["precision"] = norm
    if use_gpu is not None:
        cur["use_gpu"] = bool(use_gpu)

    cfg_file = _config_path()
    cfg_file.parent.mkdir(parents=True, exist_ok=True)
    tmp = cfg_file.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(cur, indent=2), encoding="utf-8")
    os.replace(tmp, cfg_file)
    return cur


def _resolved_model_for_config(cfg: dict[str, Any]) -> tuple[str, Path] | tuple[None, None]:
    if not voices_path().is_file():
        return None, None
    preferred = cfg.get("precision", "fp32")
    order = ["fp16", "fp32"] if preferred == "fp16" else ["fp32", "fp16"]
    for prec in order:
        p = model_path_for(prec)
        if p.is_file():
            return prec, p
    return None, None


def should_use_onnx(*, requested_device: str | None = None) -> bool:
    backend_pref = (settings.KOKORO_BACKEND or "auto").strip().lower()
    if backend_pref == "pytorch":
        return False
    if not is_package_installed():
        return False
    cfg = read_config()
    if backend_pref != "onnx" and not cfg["enabled"]:
        return False
    _prec, model_file = _resolved_model_for_config(cfg)
    return model_file is not None and requested_device != "__force_pytorch__"


def _physical_threads() -> int | None:
    try:
        import psutil

        cnt = psutil.cpu_count(logical=False)
        return max(1, int(cnt)) if cnt else None
    except Exception:  # noqa: BLE001
        return None


def load_session(
    model_file: Path,
    voices_file: Path,
    *,
    use_gpu: bool = True,
) -> tuple[Any, str]:
    """Load or reuse an ONNX ``kokoro_onnx.Kokoro`` instance.

    DirectML requires ``enable_mem_pattern = False`` and ``ORT_SEQUENTIAL``.
    Automatically falls back to ``CPUExecutionProvider`` if DirectML setup fails.
    """
    global _dml_runtime_failed, _dml_runtime_reason
    import kokoro_onnx  # type: ignore[import-not-found]
    import onnxruntime as ort  # type: ignore[import-not-found]

    with _ONNX_LOCK:
        want_dml = bool(use_gpu and is_directml_available() and not _dml_runtime_failed)
        cache_key = f"{model_file}:{voices_file}:{'dml' if want_dml else 'cpu'}"
        if cache_key in _ONNX_CACHE:
            return _ONNX_CACHE[cache_key]

        if want_dml:
            try:
                opts = ort.SessionOptions()
                opts.enable_mem_pattern = False
                opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
                sess = ort.InferenceSession(
                    str(model_file),
                    sess_options=opts,
                    providers=["DmlExecutionProvider", "CPUExecutionProvider"],
                )
                active = "DmlExecutionProvider" if (sess.get_providers() and sess.get_providers()[0] == "DmlExecutionProvider") else "CPUExecutionProvider"
                inst = kokoro_onnx.Kokoro.from_session(sess, str(voices_file))
                _ONNX_CACHE[cache_key] = (inst, active)
                return inst, active
            except Exception as exc:  # noqa: BLE001
                _dml_runtime_failed = True
                _dml_runtime_reason = str(exc).strip()[:200] or exc.__class__.__name__
                logger.warning(
                    "Kokoro ONNX DirectML initialization failed (%s); falling back to CPUExecutionProvider.",
                    _dml_runtime_reason,
                )

        cpu_key = f"{model_file}:{voices_file}:cpu"
        if cpu_key in _ONNX_CACHE:
            return _ONNX_CACHE[cpu_key]

        cpu_opts = ort.SessionOptions()
        threads = _physical_threads()
        if threads is not None:
            cpu_opts.intra_op_num_threads = threads
        sess = ort.InferenceSession(
            str(model_file),
            sess_options=cpu_opts,
            providers=["CPUExecutionProvider"],
        )
        inst = kokoro_onnx.Kokoro.from_session(sess, str(voices_file))
        _ONNX_CACHE[cpu_key] = (inst, "CPUExecutionProvider")
        return inst, "CPUExecutionProvider"


def _split_long_sentence(sentence: str, max_chars: int = _MAX_SENTENCE_CHARS) -> list[str]:
    clean = sentence.strip()
    if len(clean) <= max_chars:
        return [clean] if clean else []
    parts: list[str] = []
    start = 0
    n = len(clean)
    while start < n:
        end = min(start + max_chars, n)
        if end < n:
            cut = max(clean.rfind(",", start + max_chars // 2, end), clean.rfind(" ", start + max_chars // 2, end))
            if cut > start:
                end = cut + (1 if clean[cut] == "," else 0)
        piece = clean[start:end].strip()
        if piece:
            parts.append(piece)
        start = max(end, start + 1)
    return parts


def _split_sentences(text: str) -> list[str]:
    raw_matches = [m.strip() for m in _SENTENCE_SPLIT_RE.findall(text or "") if m and m.strip()]
    out: list[str] = []
    for item in raw_matches:
        out.extend(_split_long_sentence(item))
    return out


def synthesize_sentences(
    text: str,
    voice: str,
    lang_code: str,
    *,
    use_gpu: bool | None = None,
) -> tuple[bytes, tuple[ChunkTiming, ...], str]:
    """Synthesize ``text`` via ``kokoro-onnx``, returning ``(pcm16, timings, engine_label)``."""
    global _dml_runtime_failed, _dml_runtime_reason
    import numpy as np

    cfg = read_config()
    eff_gpu = cfg["use_gpu"] if use_gpu is None else bool(use_gpu)
    _prec, model_file = _resolved_model_for_config(cfg)
    vfile = voices_path()
    if model_file is None or not vfile.is_file():
        raise FileNotFoundError("Kokoro ONNX weights are not installed.")

    lang = "en-gb" if (lang_code or "a").lower().startswith("b") else "en-us"
    sentences = _split_sentences(text)
    if not sentences:
        return b"", (), "kokoro-onnx-cpu"

    pcm_parts: list[bytes] = []
    timings: list[ChunkTiming] = []
    cursor = 0.0
    used_provider = "CPUExecutionProvider"

    with _ONNX_LOCK:
        inst, used_provider = load_session(model_file, vfile, use_gpu=eff_gpu)
        for sentence in sentences:
            try:
                samples, sr = inst.create(sentence, voice=voice, speed=1.0, lang=lang)
            except Exception as exc:  # noqa: BLE001
                if used_provider == "DmlExecutionProvider":
                    _dml_runtime_failed = True
                    _dml_runtime_reason = str(exc).strip()[:200] or exc.__class__.__name__
                    logger.warning(
                        "DirectML inference error (%s); retrying with CPUExecutionProvider.",
                        _dml_runtime_reason,
                    )
                    evict_onnx_sessions(gpu_only=True)
                    inst, used_provider = load_session(model_file, vfile, use_gpu=False)
                    samples, sr = inst.create(sentence, voice=voice, speed=1.0, lang=lang)
                else:
                    raise

            arr = np.asarray(samples, dtype=np.float32).reshape(-1)
            if arr.size == 0:
                continue
            rate = int(sr or _SAMPLE_RATE)
            dur = float(arr.size) / float(rate)
            pcm_parts.append(pcm16_from_float(arr))
            timings.append(
                ChunkTiming(
                    text=sentence,
                    start_time=round(cursor, 3),
                    end_time=round(cursor + dur, 3),
                )
            )
            cursor += dur

    engine_label = "kokoro-onnx-dml" if used_provider == "DmlExecutionProvider" else "kokoro-onnx-cpu"
    return b"".join(pcm_parts), tuple(timings), engine_label


def evict_onnx_sessions(*, gpu_only: bool = False) -> int:
    """Release cached ONNX sessions from memory/VRAM."""
    with _ONNX_LOCK:
        removed = 0
        for key in list(_ONNX_CACHE.keys()):
            _inst, provider = _ONNX_CACHE[key]
            if not gpu_only or provider == "DmlExecutionProvider":
                _ONNX_CACHE.pop(key, None)
                removed += 1
        if removed:
            gc.collect()
        return removed


def delete_weights(precision: str = "all") -> dict[str, Any]:
    """Evict ONNX sessions and remove downloaded Kokoro ONNX weight folders."""
    norm = (precision or "all").strip().lower()
    if norm not in ("fp32", "fp16", "all"):
        raise ValueError(f"Unsupported precision to delete: {precision!r}")
    evict_onnx_sessions(gpu_only=False)
    targets = ["kokoro-onnx-fp32", "kokoro-onnx-fp16", "kokoro-onnx-voices"] if norm == "all" else [f"kokoro-onnx-{norm}"]
    for sub in targets:
        d = _weights_root() / sub
        if d.is_dir():
            shutil.rmtree(d, ignore_errors=True)
    # Remove orphan voices if neither model weight remains.
    if not model_path_for("fp32").is_file() and not model_path_for("fp16").is_file():
        vdir = _weights_root() / "kokoro-onnx-voices"
        if vdir.is_dir():
            shutil.rmtree(vdir, ignore_errors=True)
    return status_dict()


def active_onnx_summary() -> list[str]:
    with _ONNX_LOCK:
        return [f"{k}({prov})" for k, (_inst, prov) in sorted(_ONNX_CACHE.items())]


def status_dict() -> dict[str, Any]:
    from app.services.provisioning import provisioner

    cfg = read_config()
    pkg = is_package_installed()
    providers = available_providers()
    dml = "DmlExecutionProvider" in providers
    fp32_ok = model_path_for("fp32").is_file()
    fp16_ok = model_path_for("fp16").is_file()
    voices_ok = voices_path().is_file()
    resolved_prec, resolved_model = _resolved_model_for_config(cfg)
    backend_pref = (settings.KOKORO_BACKEND or "auto").strip().lower()

    if pkg and voices_ok and resolved_model is not None and cfg["enabled"] and backend_pref != "pytorch":
        if cfg["use_gpu"] and dml and not _dml_runtime_failed:
            active_backend = "kokoro-onnx-dml"
        else:
            active_backend = "kokoro-onnx-cpu"
    else:
        try:
            import torch

            active_backend = (
                "pytorch-cuda"
                if (settings.KOKORO_DEVICE or "auto").lower() != "cpu" and torch.cuda.is_available()
                else "pytorch-cpu"
            )
        except Exception:  # noqa: BLE001
            active_backend = "pytorch-cpu"

    return {
        "package_installed": pkg,
        "directml_available": dml,
        "providers": providers,
        "fp32_installed": fp32_ok,
        "fp16_installed": fp16_ok,
        "voices_installed": voices_ok,
        "enabled": bool(cfg["enabled"]),
        "precision": resolved_prec or cfg["precision"],
        "use_gpu": bool(cfg["use_gpu"]),
        "active_backend": active_backend,
        "downloading": provisioner.is_running_for(_TTS_ARTIFACT_NAMES),
        "dml_fallback_active": bool(_dml_runtime_failed),
        "dml_fallback_reason": _dml_runtime_reason,
        "fp32_size_mb": _FP32_TOTAL_MB,
        "fp16_size_mb": _FP16_TOTAL_MB,
    }
