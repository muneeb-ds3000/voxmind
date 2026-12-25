"""Kokoro ONNX accelerated TTS backend (parallel CPU workers + CUDA / OpenVINO runtimes).

Reuses the exact voice IDs and 24 kHz 16-bit mono PCM output contract as
``KokoroEngine`` (zero quality loss in FP32, compact FP16, and ultra-fast INT8
for CPU devices). Avoids ``onnxruntime-directml`` due to Microsoft DirectML's
upstream ``ConvTranspose`` failure (`80070057`) on Kokoro-82M, instead offering:
1. Optional isolated NVIDIA CUDA (``onnxruntime-gpu``) or Intel OpenVINO runtime.
2. Thread-local multi-worker CPU ONNX sessions paired with concurrent
   segment synthesis in ``audio_file.py``.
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
from app.services.audio.tts import accel_runtime
from app.services.audio.tts.base import ChunkTiming, pcm16_from_float

logger = logging.getLogger(__name__)

_SAMPLE_RATE = 24000
_SENTENCE_BOUNDARY_RE = re.compile(r'[.!?]+["\'\u201d\u2019\u00bb)\]]*(?=\s+|$)')
_MAX_SENTENCE_CHARS = 350

_TTS_ARTIFACT_NAMES = frozenset(
    {"kokoro-onnx-voices", "kokoro-onnx-fp32", "kokoro-onnx-fp16", "kokoro-onnx-int8"}
)
_FP32_TOTAL_MB = 338
_FP16_TOTAL_MB = 196
_INT8_TOTAL_MB = 115

_ONNX_LOCK = threading.RLock()
_ONNX_CACHE: dict[str, tuple[Any, str]] = {}
_CPU_SESSION_REGISTRY: list[Any] = []
_WORKER_LOCAL = threading.local()

_hw_runtime_failed = False
_hw_runtime_reason: str | None = None
# Kept strictly for backward compatibility with older tests/payloads.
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
    if norm == "int8":
        filename = Path(settings.KOKORO_ONNX_INT8_URL).name or "kokoro-v1.0.int8.onnx"
        return _weights_root() / "kokoro-onnx-int8" / filename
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
    # DirectML is intentionally bypassed because onnxruntime-directml fails on
    # Kokoro-82M's ConvTranspose layer; hardware acceleration uses CUDA/OpenVINO.
    return False


def read_config() -> dict[str, Any]:
    default_prec = (settings.KOKORO_ONNX_PRECISION or "fp32").strip().lower()
    if default_prec not in ("fp32", "fp16", "int8"):
        default_prec = "fp32"
    base = {"enabled": True, "precision": default_prec, "use_gpu": True}
    cfg_file = _config_path()
    try:
        if cfg_file.is_file():
            raw = json.loads(cfg_file.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                if isinstance(raw.get("enabled"), bool):
                    base["enabled"] = raw["enabled"]
                if raw.get("precision") in ("fp32", "fp16", "int8"):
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
        if norm not in ("fp32", "fp16", "int8"):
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
    order = [preferred] + [p for p in ("fp32", "fp16", "int8") if p != preferred]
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


def recommended_cpu_workers() -> int:
    cores = _physical_threads() or (os.cpu_count() or 2)
    if cores >= 6:
        return 3
    if cores >= 4:
        return 2
    return 1


def _active_hw_runtime_kind(cfg: dict[str, Any]) -> str | None:
    if not cfg.get("use_gpu", True) or _hw_runtime_failed:
        return None
    rec = accel_runtime.detect_recommended_hw_runtime()
    if rec and accel_runtime.is_runtime_installed(rec["kind"]):
        return str(rec["kind"])
    return None


def uses_isolated_hw_runtime(*, requested_device: str | None = None) -> bool:
    if requested_device == "cpu" or not should_use_onnx(requested_device=requested_device):
        return False
    return _active_hw_runtime_kind(read_config()) is not None


def _get_or_create_cpu_worker_instance(
    model_file: Path,
    voices_file: Path,
    *,
    workers_hint: int | None = None,
) -> Any:
    """Return a thread-local ONNX CPU instance for zero-lock parallel segment synthesis."""
    import kokoro_onnx  # type: ignore[import-not-found]
    import onnxruntime as ort  # type: ignore[import-not-found]

    workers = max(1, workers_hint or recommended_cpu_workers())
    threads = max(1, (_physical_threads() or (os.cpu_count() or 2)) // workers)
    key = f"{model_file}:{voices_file}:cpu:w{workers}"

    cache: dict[str, Any] | None = getattr(_WORKER_LOCAL, "sessions", None)
    if cache is None:
        cache = {}
        _WORKER_LOCAL.sessions = cache
    if key in cache:
        return cache[key]

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = threads
    if hasattr(ort, "ExecutionMode"):
        opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    sess = ort.InferenceSession(
        str(model_file),
        sess_options=opts,
        providers=["CPUExecutionProvider"],
    )
    inst = kokoro_onnx.Kokoro.from_session(sess, str(voices_file))
    cache[key] = inst
    with _ONNX_LOCK:
        _CPU_SESSION_REGISTRY.append((cache, key))
    return inst


def load_session(
    model_file: Path,
    voices_file: Path,
    *,
    use_gpu: bool = True,
) -> tuple[Any, str]:
    """Load or reuse an ONNX ``kokoro_onnx.Kokoro`` CPU instance."""
    _ = use_gpu
    import kokoro_onnx  # type: ignore[import-not-found]
    import onnxruntime as ort  # type: ignore[import-not-found]

    with _ONNX_LOCK:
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
            cut = max(
                clean.rfind(",", start + max_chars // 2, end),
                clean.rfind(" ", start + max_chars // 2, end),
            )
            if cut > start:
                end = cut + (1 if clean[cut] == "," else 0)
        piece = clean[start:end].strip()
        if piece:
            parts.append(piece)
        start = max(end, start + 1)
    return parts


def _split_sentences(text: str) -> list[str]:
    if not text:
        return []
    raw_matches: list[str] = []
    cursor = 0
    for m in _SENTENCE_BOUNDARY_RE.finditer(text):
        end = m.end()
        piece = text[cursor:end].strip()
        if piece:
            raw_matches.append(piece)
        cursor = end
    tail = text[cursor:].strip()
    if tail:
        raw_matches.append(tail)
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
    workers_hint: int | None = None,
) -> tuple[bytes, tuple[ChunkTiming, ...], str]:
    """Synthesize ``text`` via ``kokoro-onnx``, returning ``(pcm16, timings, engine_label)``."""
    global _hw_runtime_failed, _hw_runtime_reason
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

    hw_kind = _active_hw_runtime_kind({**cfg, "use_gpu": eff_gpu}) if eff_gpu else None
    if hw_kind is not None:
        try:
            client = accel_runtime.get_worker_client(hw_kind)
            pcm, timings, _prov = client.synthesize(
                model_file=model_file,
                voices_file=vfile,
                text=text,
                voice=voice,
                lang=lang,
            )
            return pcm, timings, f"kokoro-onnx-{hw_kind}"
        except Exception as exc:  # noqa: BLE001
            _hw_runtime_failed = True
            _hw_runtime_reason = str(exc).strip()[:200] or exc.__class__.__name__
            logger.warning(
                "Hardware speech runtime (%s) failed (%s); falling back to parallel CPU.",
                hw_kind,
                _hw_runtime_reason,
            )
            accel_runtime.stop_active_worker()

    eff_workers = max(1, workers_hint or recommended_cpu_workers())
    if eff_workers > 1:
        inst = _get_or_create_cpu_worker_instance(model_file, vfile, workers_hint=eff_workers)
    else:
        inst, _prov = load_session(model_file, vfile, use_gpu=False)

    pcm_parts: list[bytes] = []
    timings: list[ChunkTiming] = []
    cursor = 0.0
    for sentence in sentences:
        samples, sr = inst.create(sentence, voice=voice, speed=1.0, lang=lang)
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

    return b"".join(pcm_parts), tuple(timings), "kokoro-onnx-cpu"


def _resolve_kokoro_voice(inst: Any, np_mod: Any, base_voice: str, unit: Any) -> tuple[Any, str]:
    target = str(getattr(unit, "voice_override", None) or base_voice).strip() or base_voice
    blend_with = getattr(unit, "voice_blend_with", None)
    blend_weight = float(getattr(unit, "voice_blend_weight", 0.0) or 0.0)
    if blend_with and 0.0 < blend_weight < 1.0 and hasattr(inst, "get_voice_style"):
        try:
            v_base = np_mod.asarray(inst.get_voice_style(target), dtype=np_mod.float32)
            v_alt = np_mod.asarray(inst.get_voice_style(str(blend_with)), dtype=np_mod.float32)
            if v_base.shape == v_alt.shape:
                return (1.0 - blend_weight) * v_base + blend_weight * v_alt, target
        except Exception:  # noqa: BLE001
            pass
    return target, target


def _create_with_prosody(
    inst: Any,
    text: str,
    voice_arg: Any,
    *,
    speed: float,
    lang: str,
    clause_pause: float,
):
    try:
        return inst.create(
            text,
            voice=voice_arg,
            speed=speed,
            lang=lang,
            clause_pause=clause_pause,
        )
    except TypeError:
        return inst.create(text, voice=voice_arg, speed=speed, lang=lang)


def synthesize_prosody_units(
    units: list[Any] | tuple[Any, ...],
    base_voice: str,
    lang_code: str,
    *,
    use_gpu: bool | None = None,
    workers_hint: int | None = None,
) -> tuple[bytes, tuple[ChunkTiming, ...], str]:
    """Synthesize structured ``ProsodyUnit`` directives with dynamic pauses, pacing & voices."""
    global _hw_runtime_failed, _hw_runtime_reason
    import numpy as np
    from app.services.audio.narration_prosody import pcm_silence_bytes

    active_units = [u for u in units if getattr(u, "text", "").strip()]
    if not active_units:
        return b"", (), "kokoro-onnx-cpu"

    cfg = read_config()
    eff_gpu = cfg["use_gpu"] if use_gpu is None else bool(use_gpu)
    _prec, model_file = _resolved_model_for_config(cfg)
    vfile = voices_path()
    if model_file is None or not vfile.is_file():
        raise FileNotFoundError("Kokoro ONNX weights are not installed.")

    lang = "en-gb" if (lang_code or "a").lower().startswith("b") else "en-us"
    hw_kind = _active_hw_runtime_kind({**cfg, "use_gpu": eff_gpu}) if eff_gpu else None
    if hw_kind is not None:
        try:
            client = accel_runtime.get_worker_client(hw_kind)
            pcm, timings, _prov = client.synthesize(
                model_file=model_file,
                voices_file=vfile,
                text=" ".join(u.text for u in active_units),
                voice=base_voice,
                lang=lang,
                units=[u.to_dict() for u in active_units],
            )
            return pcm, timings, f"kokoro-onnx-{hw_kind}"
        except Exception as exc:  # noqa: BLE001
            _hw_runtime_failed = True
            _hw_runtime_reason = str(exc).strip()[:200] or exc.__class__.__name__
            logger.warning(
                "Hardware speech runtime (%s) failed (%s); falling back to parallel CPU.",
                hw_kind,
                _hw_runtime_reason,
            )
            accel_runtime.stop_active_worker()

    eff_workers = max(1, workers_hint or recommended_cpu_workers())
    if eff_workers > 1:
        inst = _get_or_create_cpu_worker_instance(model_file, vfile, workers_hint=eff_workers)
    else:
        inst, _prov = load_session(model_file, vfile, use_gpu=False)

    pcm_parts: list[bytes] = []
    timings: list[ChunkTiming] = []
    cursor = 0.0
    for unit in active_units:
        sentence = str(unit.text).strip()
        speed = max(0.75, min(1.35, float(getattr(unit, "speed", 1.0) or 1.0)))
        clause_pause = max(0.05, min(0.45, float(getattr(unit, "clause_pause", 0.12) or 0.12)))
        pb_ms = max(0, min(2500, int(getattr(unit, "pause_before_ms", 0) or 0)))
        pa_ms = max(0, min(2500, int(getattr(unit, "pause_after_ms", 0) or 0)))
        voice_arg, resolved_id = _resolve_kokoro_voice(inst, np, base_voice, unit)
        unit_lang = "en-gb" if resolved_id.lower().startswith("b") else "en-us"

        samples, sr = _create_with_prosody(
            inst,
            sentence,
            voice_arg,
            speed=speed,
            lang=unit_lang,
            clause_pause=clause_pause,
        )
        arr = np.asarray(samples, dtype=np.float32).reshape(-1)
        if arr.size == 0:
            continue
        rate = int(sr or _SAMPLE_RATE)
        pb_bytes = pcm_silence_bytes(pb_ms, rate)
        pa_bytes = pcm_silence_bytes(pa_ms, rate)
        pb_dur = float(len(pb_bytes) // 2) / float(rate)
        pa_dur = float(len(pa_bytes) // 2) / float(rate)
        dur = float(arr.size) / float(rate)
        if pb_bytes:
            pcm_parts.append(pb_bytes)
        pcm_parts.append(pcm16_from_float(arr))
        if pa_bytes:
            pcm_parts.append(pa_bytes)
        start_t = cursor + pb_dur
        timings.append(
            ChunkTiming(
                text=sentence,
                start_time=round(start_t, 3),
                end_time=round(start_t + dur, 3),
            )
        )
        cursor += pb_dur + dur + pa_dur

    return b"".join(pcm_parts), tuple(timings), "kokoro-onnx-cpu"


def evict_onnx_sessions(*, gpu_only: bool = False) -> int:
    """Release cached ONNX sessions / GPU worker subprocesses from memory/VRAM."""
    removed = accel_runtime.stop_active_worker(gpu_only=gpu_only)
    if gpu_only:
        return removed
    with _ONNX_LOCK:
        removed += len(_ONNX_CACHE)
        _ONNX_CACHE.clear()
        for sess_map, key in _CPU_SESSION_REGISTRY:
            if sess_map.pop(key, None) is not None:
                removed += 1
        _CPU_SESSION_REGISTRY.clear()
    if removed:
        gc.collect()
    return removed


def delete_weights(precision: str = "all") -> dict[str, Any]:
    """Evict ONNX sessions and remove downloaded Kokoro ONNX weight folders."""
    norm = (precision or "all").strip().lower()
    if norm not in ("fp32", "fp16", "int8", "all"):
        raise ValueError(f"Unsupported precision to delete: {precision!r}")
    evict_onnx_sessions(gpu_only=False)
    targets = (
        ["kokoro-onnx-fp32", "kokoro-onnx-fp16", "kokoro-onnx-int8", "kokoro-onnx-voices"]
        if norm == "all"
        else [f"kokoro-onnx-{norm}"]
    )
    for sub in targets:
        d = _weights_root() / sub
        if d.is_dir():
            shutil.rmtree(d, ignore_errors=True)
    if (
        not model_path_for("fp32").is_file()
        and not model_path_for("fp16").is_file()
        and not model_path_for("int8").is_file()
    ):
        vdir = _weights_root() / "kokoro-onnx-voices"
        if vdir.is_dir():
            shutil.rmtree(vdir, ignore_errors=True)
    return status_dict()


def active_onnx_summary() -> list[str]:
    with _ONNX_LOCK:
        items = [f"{k}({prov})" for k, (_inst, prov) in sorted(_ONNX_CACHE.items())]
        if _CPU_SESSION_REGISTRY:
            items.append(f"cpu_worker_sessions={len(_CPU_SESSION_REGISTRY)}")
    items.extend(accel_runtime.active_worker_summary())
    return items


def status_dict() -> dict[str, Any]:
    from app.services.provisioning import provisioner

    cfg = read_config()
    pkg = is_package_installed()
    providers = available_providers()
    fp32_ok = model_path_for("fp32").is_file()
    fp16_ok = model_path_for("fp16").is_file()
    int8_ok = model_path_for("int8").is_file()
    voices_ok = voices_path().is_file()
    resolved_prec, resolved_model = _resolved_model_for_config(cfg)
    backend_pref = (settings.KOKORO_BACKEND or "auto").strip().lower()
    cpu_workers = recommended_cpu_workers()

    rec_hw = accel_runtime.detect_recommended_hw_runtime()
    hw_kind = rec_hw["kind"] if rec_hw else None
    hw_label = rec_hw["label"] if rec_hw else None
    hw_size_mb = rec_hw["approx_size_mb"] if rec_hw else 0
    hw_installed = accel_runtime.is_runtime_installed(hw_kind) if hw_kind else False
    hw_downloading = provisioner.is_running_for({"tts-runtime-cuda", "tts-runtime-openvino"})

    if pkg and voices_ok and resolved_model is not None and cfg["enabled"] and backend_pref != "pytorch":
        if cfg["use_gpu"] and hw_kind and hw_installed and not _hw_runtime_failed:
            active_backend = f"kokoro-onnx-{hw_kind}"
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
        "directml_available": False,
        "providers": providers,
        "fp32_installed": fp32_ok,
        "fp16_installed": fp16_ok,
        "int8_installed": int8_ok,
        "voices_installed": voices_ok,
        "enabled": bool(cfg["enabled"]),
        "precision": resolved_prec or cfg["precision"],
        "use_gpu": bool(cfg["use_gpu"]),
        "active_backend": active_backend,
        "downloading": provisioner.is_running_for(_TTS_ARTIFACT_NAMES),
        "dml_fallback_active": False,
        "dml_fallback_reason": None,
        "fp32_size_mb": _FP32_TOTAL_MB,
        "fp16_size_mb": _FP16_TOTAL_MB,
        "int8_size_mb": _INT8_TOTAL_MB,
        "cpu_workers": cpu_workers,
        "hw_runtime_kind": hw_kind,
        "hw_runtime_label": hw_label,
        "hw_runtime_size_mb": hw_size_mb,
        "hw_runtime_installed": hw_installed,
        "hw_runtime_downloading": hw_downloading,
        "hw_fallback_active": bool(_hw_runtime_failed),
        "hw_fallback_reason": _hw_runtime_reason,
    }
