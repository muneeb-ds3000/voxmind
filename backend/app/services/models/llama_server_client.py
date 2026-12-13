"""Direct ``llama-server.exe`` inference engine with KV prefix reuse & speculative decoding (B1).

Reuses the ``llama-server.exe`` binary already bundled inside Ollama's ``lib/ollama``
directory and resolves GGUF model blobs directly from Ollama's local manifest store
(``<ollama-models>/manifests/...`` -> ``blobs/sha256-...``) so users never download
duplicate multi-GB model weights.

Key advantages over Ollama's HTTP wrapper when enabled:
* Single-slot KV prefix cache reuse (``--parallel 1 --cache-reuse 256`` +
  ``cache_prompt: true``) makes follow-up Q&A, Refine turns, and rolling chunk
  context skip redundant prompt prefill.
* Native Flash Attention + 8-bit KV quantization (``-fa on -ctk q8_0 -ctv q8_0``)
  with ``--cache-ram 0`` to avoid idle system RAM bloat.
* Optional Speculative Decoding (``--model-draft <small_gguf>``) to boost CPU/GPU
  decode tok/s by ~1.5x-2.0x with mathematically identical token distribution.
* Transparent automatic fallback to Ollama on any binary/blob/runtime mismatch.
"""

from __future__ import annotations

import atexit
import json
import logging
import os
import shutil
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from app.core.config import settings
from app.services import job_progress

logger = logging.getLogger(__name__)

_LOCK = threading.RLock()
_PROC: subprocess.Popen[Any] | None = None
_LOADED_KEY: tuple[str, int, str | None] | None = None
_ACTIVE_BASE_URL: str | None = None


def _config_path() -> Path:
    return Path(settings.MODELS_DIR) / "weights" / "llm-engine-config.json"


def read_engine_config() -> dict[str, Any]:
    default_engine = (getattr(settings, "LLM_ENGINE", "ollama") or "ollama").strip().lower()
    if default_engine not in ("ollama", "llama_server"):
        default_engine = "ollama"
    default_quant = (
        getattr(settings, "OLLAMA_QUANT_PROFILE", "standard") or "standard"
    ).strip().lower()
    if default_quant not in ("standard", "compact"):
        default_quant = "standard"
    base: dict[str, Any] = {
        "engine": default_engine,
        "quant_profile": default_quant,
        "speculative_draft_model": getattr(
            settings, "LLAMA_SERVER_SPECULATIVE_DRAFT_MODEL", None
        ),
    }
    p = _config_path()
    try:
        if p.is_file():
            raw = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                if raw.get("engine") in ("ollama", "llama_server"):
                    base["engine"] = raw["engine"]
                if raw.get("quant_profile") in ("standard", "compact"):
                    base["quant_profile"] = raw["quant_profile"]
                if "speculative_draft_model" in raw:
                    val = raw.get("speculative_draft_model")
                    base["speculative_draft_model"] = str(val).strip() if val else None
    except Exception:
        pass
    return base


def write_engine_config(
    *,
    engine: str | None = None,
    quant_profile: str | None = None,
    speculative_draft_model: str | None = "__UNCHANGED__",
) -> dict[str, Any]:
    cur = read_engine_config()
    if engine is not None:
        norm = engine.strip().lower()
        if norm not in ("ollama", "llama_server"):
            raise ValueError(f"Unsupported LLM engine: {engine!r}")
        cur["engine"] = norm
        if norm != "llama_server":
            stop_server()
    if quant_profile is not None:
        qnorm = quant_profile.strip().lower()
        if qnorm not in ("standard", "compact"):
            raise ValueError(f"Unsupported quantization profile: {quant_profile!r}")
        cur["quant_profile"] = qnorm
    if speculative_draft_model != "__UNCHANGED__":
        cur["speculative_draft_model"] = (
            speculative_draft_model.strip()
            if isinstance(speculative_draft_model, str) and speculative_draft_model.strip()
            else None
        )
        stop_server()

    p = _config_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(cur, indent=2), encoding="utf-8")
    os.replace(tmp, p)
    return cur


def is_direct_mode_enabled() -> bool:
    return read_engine_config().get("engine") == "llama_server"


def find_llama_server_binary() -> Path | None:
    """Locate bundled or installed ``llama-server(.exe)`` binary."""
    candidates: list[Path] = []
    for raw in (
        getattr(settings, "LLAMA_SERVER_BIN", None),
        os.environ.get("VOXMIND_LLAMA_SERVER_BIN"),
    ):
        if raw and str(raw).strip():
            candidates.append(Path(str(raw).strip()))

    ollama_bin = os.environ.get("VOXMIND_OLLAMA_BIN", "").strip()
    if ollama_bin:
        obase = Path(ollama_bin).resolve().parent
        candidates.append(obase / "lib" / "ollama" / "llama-server.exe")
        candidates.append(obase / "lib" / "ollama" / "llama-server")

    which_llama = shutil.which("llama-server")
    if which_llama:
        candidates.append(Path(which_llama))

    which_ollama = shutil.which("ollama")
    if which_ollama:
        wbase = Path(which_ollama).resolve().parent
        candidates.append(wbase / "lib" / "ollama" / "llama-server.exe")
        candidates.append(wbase / "lib" / "ollama" / "llama-server")

    for cand in candidates:
        try:
            if cand.is_file():
                return cand
        except OSError:
            continue
    return None


def _candidate_ollama_models_dirs() -> list[Path]:
    dirs: list[Path] = []
    for raw in (
        getattr(settings, "OLLAMA_MODELS_DIR", None),
        os.environ.get("OLLAMA_MODELS"),
    ):
        if raw and str(raw).strip():
            dirs.append(Path(str(raw).strip()))
    local_app = os.environ.get("LOCALAPPDATA")
    if local_app:
        dirs.append(Path(local_app) / "VoxMind" / "ollama-models")
    dirs.append(Path.home() / ".ollama" / "models")
    # Deduplicate while preserving priority order
    seen: set[str] = set()
    out: list[Path] = []
    for d in dirs:
        key = str(d).lower()
        if key not in seen:
            seen.add(key)
            out.append(d)
    return out


def resolve_ollama_gguf_blob(
    model_tag: str,
    *,
    ollama_models_dir: str | Path | None = None,
) -> Path | None:
    """Resolve an Ollama tag (e.g. ``qwen3.5:4b-q4_K_M``) directly to its local GGUF blob."""
    tag_clean = (model_tag or "").strip()
    if not tag_clean:
        return None
    if ":" in tag_clean:
        name_part, ver_part = tag_clean.split(":", 1)
    else:
        name_part, ver_part = tag_clean, "latest"

    if "/" in name_part:
        rel_manifest = Path("manifests") / "registry.ollama.ai" / Path(*name_part.split("/")) / ver_part
    else:
        rel_manifest = Path("manifests") / "registry.ollama.ai" / "library" / name_part / ver_part

    search_dirs = (
        [Path(ollama_models_dir)]
        if ollama_models_dir is not None
        else _candidate_ollama_models_dirs()
    )
    for root in search_dirs:
        mpath = root / rel_manifest
        if not mpath.is_file():
            continue
        try:
            manifest = json.loads(mpath.read_text(encoding="utf-8"))
            for layer in manifest.get("layers") or []:
                if not isinstance(layer, dict):
                    continue
                if layer.get("mediaType") == "application/vnd.ollama.image.model":
                    digest = str(layer.get("digest") or "").strip()
                    if digest:
                        blob = root / "blobs" / digest.replace(":", "-")
                        if blob.is_file():
                            return blob
        except Exception as exc:
            logger.debug("Failed parsing Ollama manifest %s: %s", mpath, exc)
    return None


def _pick_free_port(preferred: int = 11435) -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind(("127.0.0.1", preferred))
            return preferred
        except OSError:
            s.bind(("127.0.0.1", 0))
            return int(s.getsockname()[1])


def stop_server() -> None:
    """Terminate managed ``llama-server.exe`` cleanly."""
    global _PROC, _LOADED_KEY, _ACTIVE_BASE_URL
    with _LOCK:
        proc = _PROC
        _PROC = None
        _LOADED_KEY = None
        _ACTIVE_BASE_URL = None
    if proc is not None and proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=4)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass


atexit.register(stop_server)


def _health_ok(base_url: str, timeout: float = 1.5) -> bool:
    try:
        with urllib.request.urlopen(f"{base_url}/health", timeout=timeout) as resp:  # noqa: S310
            return resp.status == 200
    except Exception:
        return False


def ensure_server_for_model(
    model_tag: str,
    *,
    num_ctx: int = 8192,
    num_thread: int | None = None,
) -> str | None:
    """Ensure ``llama-server.exe`` is serving ``model_tag`` and return its base URL."""
    global _PROC, _LOADED_KEY, _ACTIVE_BASE_URL

    binary = find_llama_server_binary()
    if binary is None:
        return None
    blob = resolve_ollama_gguf_blob(model_tag)
    if blob is None:
        return None

    cfg = read_engine_config()
    draft_tag = cfg.get("speculative_draft_model")
    draft_blob = (
        resolve_ollama_gguf_blob(draft_tag)
        if draft_tag and draft_tag != model_tag
        else None
    )
    desired_key = (str(blob), int(num_ctx), str(draft_blob) if draft_blob else None)

    with _LOCK:
        if (
            _PROC is not None
            and _PROC.poll() is None
            and _LOADED_KEY == desired_key
            and _ACTIVE_BASE_URL
            and _health_ok(_ACTIVE_BASE_URL)
        ):
            return _ACTIVE_BASE_URL

        stop_server()

        # Unload Ollama's copy first so we never double-allocate VRAM/RAM.
        try:
            from app.services.models import ollama_client

            ollama_client.unload_model(model_tag)
        except Exception:
            pass

        parsed = urlparse(settings.LLAMA_SERVER_HOST or "http://127.0.0.1:11435")
        port = _pick_free_port(parsed.port or 11435)
        base_url = f"http://127.0.0.1:{port}"

        cmd = [
            str(binary),
            "--model",
            str(blob),
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--ctx-size",
            str(max(1024, int(num_ctx))),
            "--parallel",
            "1",
            "--cache-reuse",
            "256",
            "-fa",
            "on",
            "-ctk",
            "q8_0",
            "-ctv",
            "q8_0",
            "--cache-ram",
            "0",
        ]
        if num_thread and int(num_thread) > 0:
            cmd.extend(["--threads", str(int(num_thread))])
        if draft_blob is not None:
            cmd.extend(["--model-draft", str(draft_blob)])

        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=creationflags,
            )
        except Exception as exc:
            logger.warning("Failed launching llama-server.exe: %s", exc)
            return None

        deadline = time.monotonic() + 30.0
        ready = False
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                break
            if _health_ok(base_url, timeout=1.0):
                ready = True
                break
            time.sleep(0.25)

        if not ready:
            try:
                proc.terminate()
            except Exception:
                pass
            logger.warning("llama-server.exe did not become healthy; falling back to Ollama.")
            return None

        _PROC = proc
        _LOADED_KEY = desired_key
        _ACTIVE_BASE_URL = base_url
        logger.info(
            "Direct llama-server ready on %s for %s (ctx=%d, draft=%s)",
            base_url,
            model_tag,
            num_ctx,
            draft_tag or "none",
        )
        return base_url


def try_generate_text(
    model_tag: str,
    prompt: str,
    *,
    temperature: float | None = None,
    num_ctx: int = 8192,
    num_thread: int | None = None,
    num_predict: int | None = None,
    json_schema: dict[str, Any] | None = None,
) -> str | None:
    """Attempt direct ``llama-server`` completion with KV prefix caching. Returns ``None`` to fallback."""
    base_url = ensure_server_for_model(model_tag, num_ctx=num_ctx, num_thread=num_thread)
    if base_url is None:
        return None
    body: dict[str, Any] = {
        "prompt": prompt,
        "cache_prompt": True,
        "stream": False,
        "n_predict": int(num_predict) if num_predict is not None else -1,
    }
    if temperature is not None:
        body["temperature"] = float(temperature)
    if isinstance(json_schema, dict):
        body["json_schema"] = json_schema

    req = urllib.request.Request(
        f"{base_url}/completion",
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=1200) as resp:  # noqa: S310
            data = json.loads(resp.read().decode("utf-8"))
        return str(data.get("content") or "").strip()
    except Exception as exc:
        logger.warning("Direct llama-server completion failed (%s); falling back to Ollama.", exc)
        return None


def try_generate_text_streamed(
    model_tag: str,
    prompt: str,
    on_delta: Callable[[str], None],
    *,
    temperature: float | None = None,
    num_ctx: int = 8192,
    num_thread: int | None = None,
    num_predict: int | None = None,
    active_job_id: int | None = None,
) -> str | None:
    """Stream tokens directly from ``llama-server`` with KV prefix caching and cancellation."""
    base_url = ensure_server_for_model(model_tag, num_ctx=num_ctx, num_thread=num_thread)
    if base_url is None:
        return None
    body: dict[str, Any] = {
        "prompt": prompt,
        "cache_prompt": True,
        "stream": True,
        "n_predict": int(num_predict) if num_predict is not None else -1,
    }
    if temperature is not None:
        body["temperature"] = float(temperature)

    req = urllib.request.Request(
        f"{base_url}/completion",
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    parts: list[str] = []
    try:
        with urllib.request.urlopen(req, timeout=1200) as resp:  # noqa: S310
            if active_job_id is not None:
                job_progress.register_abort(active_job_id, resp.close)
            try:
                for raw_line in resp:
                    if job_progress.is_cancelled(active_job_id):
                        raise job_progress.JobCancelledError("Cancelled by user.")
                    line = raw_line.decode("utf-8", errors="ignore").strip()
                    if not line.startswith("data:"):
                        continue
                    payload_str = line[5:].strip()
                    if not payload_str or payload_str == "[DONE]":
                        continue
                    chunk = json.loads(payload_str)
                    delta = str(chunk.get("content") or "")
                    if delta:
                        parts.append(delta)
                        try:
                            on_delta(delta)
                        except Exception:
                            pass
                    if chunk.get("stop"):
                        break
            finally:
                job_progress.clear_abort(active_job_id)
        return "".join(parts).strip()
    except job_progress.JobCancelledError:
        raise
    except Exception as exc:
        if job_progress.is_cancelled(active_job_id):
            raise job_progress.JobCancelledError("Cancelled by user.") from None
        logger.warning("Direct llama-server stream failed (%s); falling back to Ollama.", exc)
        return None


def status_dict() -> dict[str, Any]:
    cfg = read_engine_config()
    binary = find_llama_server_binary()
    running = bool(_PROC is not None and _PROC.poll() is None and _ACTIVE_BASE_URL)
    return {
        "engine": cfg["engine"],
        "quant_profile": cfg["quant_profile"],
        "speculative_draft_model": cfg.get("speculative_draft_model"),
        "llama_server_available": binary is not None,
        "llama_server_binary": str(binary) if binary else None,
        "llama_server_running": running,
        "kv_prefix_reuse": True,
    }
