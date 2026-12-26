"""Isolated subprocess worker for CUDA / OpenVINO Kokoro ONNX inference.

Runs inside a separate Python child process with ``--runtime-dir`` prepended to
``sys.path`` and DLL search paths so downloaded ``onnxruntime-gpu`` or
``onnxruntime-openvino`` wheels never collide with the base environment's
bundled ``onnxruntime`` package and release 100% of GPU VRAM on worker exit.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sys
from pathlib import Path

_SAMPLE_RATE = 24000
_SENTENCE_BOUNDARY_RE = re.compile(r'[.!?]+["\'\u201d\u2019\u00bb)\]]*(?=\s+|$)')
_MAX_SENTENCE_CHARS = 350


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


_NON_TERMINAL_ABBREVS = frozenset(
    {
        "mr", "mrs", "ms", "mx", "dr", "prof", "rev", "fr", "sr", "jr", "st", "mt", "ft",
        "gen", "col", "maj", "capt", "lt", "sgt", "cpl", "pvt", "gov", "sen", "rep", "hon", "pres",
        "vs", "etc", "al", "fig", "eq", "no", "vol", "ch", "sec", "ref", "p", "pp", "ed", "eds",
        "inc", "ltd", "corp", "co", "bros",
        "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
    }
)
_DOTTED_ABBREV_TAIL_RE = re.compile(r'(?:^|[\s(\["\u201c\u2018])(?:[A-Za-z]{1,2}\.){2,}$')
_SINGLE_ABBREV_TAIL_RE = re.compile(r'(?:^|[\s(\["\u201c\u2018\u2014\u2013\-])([A-Za-z]{1,6})\.$')


def _is_abbrev_dot(text: str, dot_index: int, match_text: str) -> bool:
    if match_text != ".":
        return False
    before = text[max(0, dot_index - 16) : dot_index + 1]
    if _DOTTED_ABBREV_TAIL_RE.search(before):
        return True
    m_w = _SINGLE_ABBREV_TAIL_RE.search(before)
    if not m_w:
        return False
    tok = m_w.group(1)
    if tok.lower() in _NON_TERMINAL_ABBREVS:
        return True
    if len(tok) == 1 and "A" <= tok <= "Z":
        after = text[dot_index + 1 :].lstrip()
        if after and "A" <= after[0] <= "Z":
            return True
    return False


def _split_sentences(text: str) -> list[str]:
    if not text:
        return []
    raw_matches: list[str] = []
    cursor = 0
    for m in _SENTENCE_BOUNDARY_RE.finditer(text):
        if _is_abbrev_dot(text, m.start(), m.group(0)):
            continue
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


def _register_runtime_paths(runtime_dir: Path, dll_handles: list[object]) -> None:
    resolved = str(runtime_dir.resolve())
    if resolved not in sys.path:
        sys.path.insert(0, resolved)

    dll_dirs: list[str] = []
    seen: set[str] = set()
    for root, _dirs, files in os.walk(runtime_dir):
        if any(f.lower().endswith((".dll", ".pyd", ".so")) for f in files):
            abs_dir = str(Path(root).resolve())
            if abs_dir not in seen:
                seen.add(abs_dir)
                dll_dirs.append(abs_dir)

    # Also register shared VoxMind CUDA Ollama DLL dirs when present so
    # cublas/cudart/nvrtc DLLs are reused without 435 MB duplicate downloads.
    local_app = os.environ.get("LOCALAPPDATA")
    if local_app:
        for sub in ("cuda_v13", "cuda_v12"):
            shared = Path(local_app) / "VoxMind" / "ollama-cuda" / "lib" / "ollama" / sub
            if shared.is_dir():
                abs_shared = str(shared.resolve())
                if abs_shared not in seen:
                    seen.add(abs_shared)
                    dll_dirs.append(abs_shared)

    if dll_dirs:
        cur_path = os.environ.get("PATH", "")
        os.environ["PATH"] = os.pathsep.join(dll_dirs + ([cur_path] if cur_path else []))
        add_dll = getattr(os, "add_dll_directory", None)
        if callable(add_dll):
            for d in dll_dirs:
                try:
                    dll_handles.append(add_dll(d))
                except OSError:
                    pass


def _create_kokoro_session(backend: str, model_file: Path, voices_file: Path):
    import onnxruntime as ort  # type: ignore[import-not-found]
    import kokoro_onnx  # type: ignore[import-not-found]
    import numpy as np

    opts = ort.SessionOptions()
    opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL

    if backend == "cuda":
        opts.enable_mem_pattern = True
        sess = ort.InferenceSession(
            str(model_file),
            sess_options=opts,
            providers=["CUDAExecutionProvider", "CPUExecutionProvider"],
            provider_options=[{"cudnn_conv_algo_search": "HEURISTIC"}, {}],
        )
        active = sess.get_providers()[0] if sess.get_providers() else ""
        if active != "CUDAExecutionProvider":
            raise RuntimeError(f"CUDAExecutionProvider inactive (active={active or 'none'}).")
        inst = kokoro_onnx.Kokoro.from_session(sess, str(voices_file))
        # Warm up first run so broken Blackwell/CUDA DLL setups fail fast here.
        _samples, _sr = inst.create("Warm up.", voice="af_heart", speed=1.0, lang="en-us")
        return inst, "CUDAExecutionProvider", np

    if backend == "openvino":
        # Prefer Intel GPU (Iris Xe), then OpenVINO CPU optimization.
        last_err: Exception | None = None
        for dev in ("GPU", "CPU"):
            try:
                ov_opts = ort.SessionOptions()
                ov_opts.enable_mem_pattern = False
                ov_opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
                sess = ort.InferenceSession(
                    str(model_file),
                    sess_options=ov_opts,
                    providers=["OpenVINOExecutionProvider", "CPUExecutionProvider"],
                    provider_options=[{"device_type": dev}, {}],
                )
                active = sess.get_providers()[0] if sess.get_providers() else ""
                if active != "OpenVINOExecutionProvider":
                    raise RuntimeError(f"OpenVINOExecutionProvider inactive (active={active}).")
                inst = kokoro_onnx.Kokoro.from_session(sess, str(voices_file))
                _samples, _sr = inst.create("Warm up.", voice="af_heart", speed=1.0, lang="en-us")
                return inst, f"OpenVINOExecutionProvider:{dev}", np
            except Exception as exc:  # noqa: BLE001
                last_err = exc
        raise RuntimeError(f"OpenVINO init failed: {last_err}")

    raise ValueError(f"Unsupported worker backend: {backend!r}")


def _pcm16_bytes(np_mod, samples) -> bytes:
    arr = np_mod.asarray(samples, dtype=np_mod.float32).reshape(-1)
    if arr.size == 0:
        return b""
    clipped = np_mod.clip(arr, -1.0, 1.0)
    return (clipped * 32767.0).astype("<i2").tobytes()


def _silence_bytes(duration_ms: int, sample_rate: int) -> bytes:
    if duration_ms <= 0 or sample_rate <= 0:
        return b""
    frames = int(round(sample_rate * (duration_ms / 1000.0)))
    return b"\x00" * (frames * 2) if frames > 0 else b""


def _resolve_voice_arg(inst, np_mod, base_voice: str, unit: dict[str, object]):
    """Resolve explicit character voice or linear style-vector blend for Kokoro."""
    override = unit.get("voice_override")
    target = str(override).strip() if override else base_voice
    blend_with = unit.get("voice_blend_with")
    blend_weight = float(unit.get("voice_blend_weight") or 0.0)
    if blend_with and 0.0 < blend_weight < 1.0 and hasattr(inst, "get_voice_style"):
        try:
            v_base = np_mod.asarray(inst.get_voice_style(target), dtype=np_mod.float32)
            v_alt = np_mod.asarray(inst.get_voice_style(str(blend_with)), dtype=np_mod.float32)
            if v_base.shape == v_alt.shape:
                blended = (1.0 - blend_weight) * v_base + blend_weight * v_alt
                return blended, target
        except Exception:
            pass
    return target, target


def _create_kokoro_audio(inst, text: str, voice_arg, speed: float, lang: str, clause_pause: float):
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


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="VoxMind isolated ONNX TTS worker")
    parser.add_argument("--backend", required=True, choices=["cuda", "openvino"])
    parser.add_argument("--runtime-dir", required=True)
    args = parser.parse_args(argv)

    proto_out = sys.stdout
    sys.stdout = sys.stderr

    dll_handles: list[object] = []
    _register_runtime_paths(Path(args.runtime_dir), dll_handles)

    def _emit(obj: dict[str, object]) -> None:
        proto_out.write(json.dumps(obj) + "\n")
        proto_out.flush()

    cached_key: str | None = None
    cached_inst = None
    cached_provider = ""
    np_mod = None

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            _emit({"ok": False, "error": f"Invalid JSON: {exc}"})
            continue

        cmd = req.get("cmd")
        if cmd == "quit":
            _emit({"ok": True})
            break
        if cmd == "ping":
            _emit({"ok": True, "backend": args.backend})
            continue
        if cmd != "synth":
            _emit({"ok": False, "error": f"Unknown cmd: {cmd}"})
            continue

        try:
            model_file = Path(req["model_file"])
            voices_file = Path(req["voices_file"])
            key = f"{model_file}:{voices_file}"
            if cached_inst is None or cached_key != key:
                cached_inst, cached_provider, np_mod = _create_kokoro_session(
                    args.backend, model_file, voices_file
                )
                cached_key = key

            voice = str(req["voice"])
            lang = str(req["lang"])
            raw_units = req.get("units")
            pcm_parts: list[bytes] = []
            timings: list[dict[str, object]] = []
            cursor = 0.0

            if isinstance(raw_units, list) and raw_units:
                for unit in raw_units:
                    if not isinstance(unit, dict):
                        continue
                    sentence = str(unit.get("text") or "").strip()
                    if not sentence:
                        continue
                    speed = max(0.75, min(1.35, float(unit.get("speed") or 1.0)))
                    clause_pause = max(0.05, min(0.45, float(unit.get("clause_pause") or 0.12)))
                    pb_ms = max(0, min(2500, int(unit.get("pause_before_ms") or 0)))
                    pa_ms = max(0, min(2500, int(unit.get("pause_after_ms") or 0)))
                    voice_arg, resolved_id = _resolve_voice_arg(cached_inst, np_mod, voice, unit)
                    unit_lang = "en-gb" if resolved_id.lower().startswith("b") else "en-us"
                    samples, sr = _create_kokoro_audio(
                        cached_inst, sentence, voice_arg, speed, unit_lang, clause_pause
                    )
                    arr = np_mod.asarray(samples, dtype=np_mod.float32).reshape(-1)
                    if arr.size == 0:
                        continue
                    rate = int(sr or _SAMPLE_RATE)
                    pb_bytes = _silence_bytes(pb_ms, rate)
                    pa_bytes = _silence_bytes(pa_ms, rate)
                    pb_dur = float(len(pb_bytes) // 2) / float(rate)
                    pa_dur = float(len(pa_bytes) // 2) / float(rate)
                    dur = float(arr.size) / float(rate)
                    if pb_bytes:
                        pcm_parts.append(pb_bytes)
                    pcm_parts.append(_pcm16_bytes(np_mod, arr))
                    if pa_bytes:
                        pcm_parts.append(pa_bytes)
                    start_t = cursor + pb_dur
                    timings.append(
                        {
                            "text": sentence,
                            "start_time": round(start_t, 3),
                            "end_time": round(start_t + dur, 3),
                        }
                    )
                    cursor += pb_dur + dur + pa_dur
            else:
                sentences = _split_sentences(str(req["text"]))
                for sentence in sentences:
                    samples, sr = cached_inst.create(sentence, voice=voice, speed=1.0, lang=lang)
                    arr = np_mod.asarray(samples, dtype=np_mod.float32).reshape(-1)
                    if arr.size == 0:
                        continue
                    rate = int(sr or _SAMPLE_RATE)
                    dur = float(arr.size) / float(rate)
                    pcm_parts.append(_pcm16_bytes(np_mod, arr))
                    timings.append(
                        {
                            "text": sentence,
                            "start_time": round(cursor, 3),
                            "end_time": round(cursor + dur, 3),
                        }
                    )
                    cursor += dur

            pcm_b64 = base64.b64encode(b"".join(pcm_parts)).decode("ascii")
            _emit(
                {
                    "ok": True,
                    "pcm_b64": pcm_b64,
                    "timings": timings,
                    "provider": cached_provider,
                }
            )
        except Exception as exc:  # noqa: BLE001
            _emit({"ok": False, "error": str(exc)[:300]})

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
