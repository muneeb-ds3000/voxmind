"""Lightweight JSONL performance telemetry writer (``logs/perf.jsonl``).

Logs per-call timings (Ollama load/prefill/eval durations, vision image resize
metadata, PDF extraction, TTS synthesis, summarize/explain/diagram timing) with
zero runtime impact and defensive error handling.
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys
import threading
from typing import Any

from app.core.desktop_bootstrap import resolve_desktop_data_dir

_PERF_LOCK = threading.Lock()
_MAX_BYTES = 10 * 1024 * 1024


def _perf_log_path() -> Path | None:
    explicit = os.environ.get("VOXMIND_PERF_LOG", "").strip()
    if explicit:
        return Path(explicit).expanduser().resolve()
    if "pytest" in sys.modules:
        return None
    return resolve_desktop_data_dir() / "logs" / "perf.jsonl"


def _field(obj: Any, name: str) -> Any:
    if obj is None:
        return None
    if isinstance(obj, dict):
        return obj.get(name)
    return getattr(obj, name, None)


def _ns_to_ms(ns: Any) -> float | None:
    if ns is None:
        return None
    try:
        val = float(ns)
    except (TypeError, ValueError):
        return None
    if val <= 0:
        return 0.0
    return round(val / 1_000_000.0, 1)


def ollama_timing_fields(resp: Any) -> dict[str, Any]:
    """Extract normalized millisecond timing fields from an Ollama response/chunk."""
    if resp is None:
        return {}
    out: dict[str, Any] = {}
    prompt_tokens = _field(resp, "prompt_eval_count")
    eval_tokens = _field(resp, "eval_count")
    load_ms = _ns_to_ms(_field(resp, "load_duration"))
    prompt_eval_ms = _ns_to_ms(_field(resp, "prompt_eval_duration"))
    eval_ms = _ns_to_ms(_field(resp, "eval_duration"))
    total_ms = _ns_to_ms(_field(resp, "total_duration"))
    done_reason = _field(resp, "done_reason")

    if prompt_tokens is not None:
        out["prompt_tokens"] = int(prompt_tokens)
    if eval_tokens is not None:
        out["eval_tokens"] = int(eval_tokens)
    if load_ms is not None:
        out["load_ms"] = load_ms
    if prompt_eval_ms is not None:
        out["prompt_eval_ms"] = prompt_eval_ms
    if eval_ms is not None:
        out["eval_ms"] = eval_ms
    if total_ms is not None:
        out["total_ms"] = total_ms
    if done_reason is not None:
        out["done_reason"] = str(done_reason)
    return out


def record_perf(event: str, **fields: Any) -> None:
    """Append one compact JSON record to ``perf.jsonl`` (never raises)."""
    path = _perf_log_path()
    if path is None:
        return

    payload: dict[str, Any] = {
        "ts": datetime.now(timezone.utc).isoformat(),
        "event": event,
    }
    for key, value in fields.items():
        if value is not None:
            payload[key] = value

    try:
        line = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
    except Exception:  # noqa: BLE001 - never let non-JSON fields break execution
        return

    with _PERF_LOCK:
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            if path.exists() and path.stat().st_size >= _MAX_BYTES:
                backup = path.with_name(path.name + ".1")
                os.replace(path, backup)
            with path.open("a", encoding="utf-8") as fh:
                fh.write(line)
        except OSError:
            pass
