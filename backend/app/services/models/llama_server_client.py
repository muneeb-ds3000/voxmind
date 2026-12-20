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
from collections import deque
from collections.abc import Callable
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from app.core.config import settings
from app.services import job_progress

logger = logging.getLogger(__name__)

_LOCK = threading.RLock()
_PROC: subprocess.Popen[Any] | None = None
_LOADED_KEY: tuple[str, int, str | None, str | None] | None = None
_ACTIVE_BASE_URL: str | None = None
_ACTIVE_GPU_BACKEND: str | None = None
_IDLE_TIMER: threading.Timer | None = None
_RECENT_STDERR: deque[str] = deque(maxlen=30)


def _idle_timeout_seconds() -> float:
    raw = str(getattr(settings, "OLLAMA_KEEP_ALIVE", "25m") or "25m").strip().lower()
    try:
        if raw.endswith("h"):
            return max(60.0, float(raw[:-1]) * 3600.0)
        if raw.endswith("m"):
            return max(60.0, float(raw[:-1]) * 60.0)
        if raw.endswith("s"):
            return max(60.0, float(raw[:-1]))
        val = float(raw)
        return max(60.0, val) if val > 0 else 1500.0
    except ValueError:
        return 1500.0


def _schedule_idle_reaper_locked() -> None:
    """Caller holds ``_LOCK``. Auto-stop ``llama-server.exe`` after inactivity so VRAM is reclaimed."""
    global _IDLE_TIMER
    if _IDLE_TIMER is not None:
        _IDLE_TIMER.cancel()
        _IDLE_TIMER = None
    if _PROC is None or _PROC.poll() is not None:
        return
    timeout_s = _idle_timeout_seconds()
    timer = threading.Timer(timeout_s, stop_server)
    timer.daemon = True
    timer.name = "voxmind-llama-server-idle"
    timer.start()
    _IDLE_TIMER = timer


def is_server_running() -> bool:
    with _LOCK:
        return bool(_PROC is not None and _PROC.poll() is None and _ACTIVE_BASE_URL)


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


def _prefer_cuda_runner_from_prefs() -> bool:
    local_app = os.environ.get("LOCALAPPDATA")
    if not local_app:
        return True
    prefs_path = Path(local_app) / "VoxMind" / "desktop-prefs.json"
    try:
        if prefs_path.is_file():
            raw = json.loads(prefs_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict) and raw.get("preferCudaRunner") is False:
                return False
    except Exception:
        pass
    return True


def _resolve_gpu_backend_dir(binary: Path) -> tuple[Path | None, str]:
    """Return ``(backend_dir, label)`` where ggml GPU backend DLLs reside.

    Ollama packages ``ggml-cuda.dll`` under ``lib/ollama/cuda_v13`` (or ``cuda_v12``)
    and ``ggml-vulkan.dll`` under ``lib/ollama/vulkan``. Setting ``cwd`` to that
    subdirectory allows ``llama-server.exe``'s ``ggml_backend_load_all()`` to detect
    and offload layers onto the GPU instead of silently falling back to CPU.
    """
    lib_dir = binary.resolve().parent
    local_app = os.environ.get("LOCALAPPDATA")
    cuda_candidates: list[tuple[Path, str]] = []
    if _prefer_cuda_runner_from_prefs():
        cuda_candidates.extend(
            [
                (lib_dir / "cuda_v13", "cuda_v13"),
                (lib_dir / "cuda_v12", "cuda_v12"),
            ]
        )
        if local_app:
            cuda_lib = Path(local_app) / "VoxMind" / "ollama-cuda" / "lib" / "ollama"
            cuda_candidates.extend(
                [
                    (cuda_lib / "cuda_v13", "cuda_v13"),
                    (cuda_lib / "cuda_v12", "cuda_v12"),
                ]
            )
    for d, lbl in cuda_candidates:
        try:
            if d.is_dir() and any(d.glob("ggml-cuda*.dll")):
                return d, lbl
        except OSError:
            continue

    vulkan_dir = lib_dir / "vulkan"
    try:
        if vulkan_dir.is_dir() and any(vulkan_dir.glob("ggml-vulkan*.dll")):
            return vulkan_dir, "vulkan"
    except OSError:
        pass
    return None, "cpu"


def find_llama_server_binary() -> Path | None:
    """Locate bundled or installed ``llama-server(.exe)`` binary."""
    candidates: list[Path] = []
    for raw in (
        getattr(settings, "LLAMA_SERVER_BIN", None),
        os.environ.get("VOXMIND_LLAMA_SERVER_BIN"),
    ):
        if raw and str(raw).strip():
            candidates.append(Path(str(raw).strip()))

    local_app = os.environ.get("LOCALAPPDATA")
    if local_app and _prefer_cuda_runner_from_prefs():
        candidates.append(
            Path(local_app) / "VoxMind" / "ollama-cuda" / "lib" / "ollama" / "llama-server.exe"
        )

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


def _candidate_manifest_tags(tag_clean: str) -> list[str]:
    """Return exact tag followed by legacy un-quantized Ollama tag aliases."""
    out = [tag_clean]
    if ":" in tag_clean:
        name_part, ver_part = tag_clean.split(":", 1)
    else:
        name_part, ver_part = tag_clean, "latest"
    for suffix in ("-it-q4_K_M", "-it-q4_K_S", "-it-iq4_xs", "-q4_K_M", "-q4_K_S", "-iq4_xs"):
        if ver_part.lower().endswith(suffix.lower()):
            base_ver = ver_part[: -len(suffix)]
            if base_ver:
                alias = f"{name_part}:{base_ver}"
                if alias not in out:
                    out.append(alias)
    return out


def resolve_ollama_gguf_blob(
    model_tag: str,
    *,
    ollama_models_dir: str | Path | None = None,
) -> Path | None:
    """Resolve an Ollama tag (e.g. ``gemma4:12b-it-q4_K_M`` or ``gemma4:12b``) to its local GGUF blob."""
    tag_clean = (model_tag or "").strip()
    if not tag_clean:
        return None

    search_dirs = (
        [Path(ollama_models_dir)]
        if ollama_models_dir is not None
        else _candidate_ollama_models_dirs()
    )
    for cand_tag in _candidate_manifest_tags(tag_clean):
        if ":" in cand_tag:
            name_part, ver_part = cand_tag.split(":", 1)
        else:
            name_part, ver_part = cand_tag, "latest"

        if "/" in name_part:
            rel_manifest = (
                Path("manifests")
                / "registry.ollama.ai"
                / Path(*name_part.split("/"))
                / ver_part
            )
        else:
            rel_manifest = (
                Path("manifests") / "registry.ollama.ai" / "library" / name_part / ver_part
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
    global _PROC, _LOADED_KEY, _ACTIVE_BASE_URL, _ACTIVE_GPU_BACKEND, _IDLE_TIMER
    with _LOCK:
        if _IDLE_TIMER is not None:
            _IDLE_TIMER.cancel()
            _IDLE_TIMER = None
        proc = _PROC
        _PROC = None
        _LOADED_KEY = None
        _ACTIVE_BASE_URL = None
        _ACTIVE_GPU_BACKEND = None
    if proc is not None and proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=4)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass


def _drain_stderr(pipe: Any) -> None:
    try:
        for raw in iter(pipe.readline, b""):
            line = raw.decode("utf-8", errors="ignore").strip()
            if line:
                _RECENT_STDERR.append(line)
    except Exception:
        pass
    finally:
        try:
            pipe.close()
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
    """Ensure ``llama-server.exe`` is serving ``model_tag`` with GPU offload and return its base URL."""
    global _PROC, _LOADED_KEY, _ACTIVE_BASE_URL, _ACTIVE_GPU_BACKEND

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
    gpu_dir, gpu_label = _resolve_gpu_backend_dir(binary)
    desired_key = (
        str(blob),
        int(num_ctx),
        str(draft_blob) if draft_blob else None,
        gpu_label,
    )

    with _LOCK:
        if (
            _PROC is not None
            and _PROC.poll() is None
            and _LOADED_KEY == desired_key
            and _ACTIVE_BASE_URL
            and _health_ok(_ACTIVE_BASE_URL)
        ):
            _schedule_idle_reaper_locked()
            return _ACTIVE_BASE_URL

        stop_server()

        # Unload ALL resident Ollama models first so we never double-allocate VRAM/RAM.
        try:
            from app.services.models import ollama_client

            running = ollama_client.list_running_models()
            unloaded_any = False
            for item in running:
                mname = item.get("name")
                if mname:
                    ollama_client.unload_model(str(mname), stop_direct=False)
                    unloaded_any = True
            if not unloaded_any:
                ollama_client.unload_model(model_tag, stop_direct=False)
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
            "--reasoning",
            "off",
        ]
        if gpu_dir is not None:
            cmd.extend(["--n-gpu-layers", "99"])
        if num_thread and int(num_thread) > 0:
            cmd.extend(["--threads", str(int(num_thread))])
        if draft_blob is not None:
            cmd.extend(["--model-draft", str(draft_blob)])

        child_env = os.environ.copy()
        extra_paths = [str(binary.resolve().parent)]
        if gpu_dir is not None:
            extra_paths.insert(0, str(gpu_dir.resolve()))
        cur_path = child_env.get("PATH", "")
        child_env["PATH"] = os.pathsep.join(extra_paths + ([cur_path] if cur_path else []))
        spawn_cwd = str(gpu_dir.resolve()) if gpu_dir is not None else str(binary.resolve().parent)

        _RECENT_STDERR.clear()
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            proc = subprocess.Popen(
                cmd,
                cwd=spawn_cwd,
                env=child_env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                creationflags=creationflags,
            )
            if proc.stderr is not None:
                threading.Thread(target=_drain_stderr, args=(proc.stderr,), daemon=True).start()
        except Exception as exc:
            logger.warning("Failed launching llama-server.exe: %s", exc)
            return None

        # Cold 12B GGUF read from HDD + CUDA/Vulkan init can take 20-55s; allow 90s.
        deadline = time.monotonic() + 90.0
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
            tail = " | ".join(list(_RECENT_STDERR)[-6:])
            logger.warning(
                "llama-server.exe (%s) did not become healthy (%s); falling back to Ollama.",
                gpu_label,
                tail or "timeout",
            )
            return None

        _PROC = proc
        _LOADED_KEY = desired_key
        _ACTIVE_BASE_URL = base_url
        _ACTIVE_GPU_BACKEND = gpu_label
        _schedule_idle_reaper_locked()
        logger.info(
            "Direct llama-server ready on %s for %s (backend=%s, ctx=%d, draft=%s)",
            base_url,
            model_tag,
            gpu_label,
            num_ctx,
            draft_tag or "none",
        )
        return base_url


def _chat_request_body(
    prompt: str,
    *,
    stream: bool,
    temperature: float | None,
    num_predict: int | None,
    json_schema: dict[str, Any] | None = None,
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "messages": [{"role": "user", "content": prompt}],
        "cache_prompt": True,
        "stream": stream,
        "chat_template_kwargs": {"enable_thinking": False},
    }
    if num_predict is not None and int(num_predict) > 0:
        body["max_tokens"] = int(num_predict)
    if temperature is not None:
        body["temperature"] = float(temperature)
    if isinstance(json_schema, dict):
        body["response_format"] = {
            "type": "json_schema",
            "json_schema": {
                "name": "voxmind_output",
                "strict": True,
                "schema": json_schema,
            },
        }
    return body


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
    """Attempt direct ``llama-server`` chat completion with KV prefix caching. Returns ``None`` to fallback."""
    base_url = ensure_server_for_model(model_tag, num_ctx=num_ctx, num_thread=num_thread)
    if base_url is None:
        return None
    body = _chat_request_body(
        prompt,
        stream=False,
        temperature=temperature,
        num_predict=num_predict,
        json_schema=json_schema,
    )
    req = urllib.request.Request(
        f"{base_url}/v1/chat/completions",
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=1200) as resp:  # noqa: S310
            data = json.loads(resp.read().decode("utf-8"))
        choices = data.get("choices") or []
        with _LOCK:
            _schedule_idle_reaper_locked()
        if choices and isinstance(choices[0], dict):
            msg = choices[0].get("message") or {}
            content = msg.get("content")
            if content is not None:
                return str(content).strip()
        return str(data.get("content") or "").strip()
    except Exception as exc:
        logger.warning("Direct llama-server chat completion failed (%s); falling back to Ollama.", exc)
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
    """Stream tokens directly from ``llama-server`` chat completions with KV prefix caching."""
    base_url = ensure_server_for_model(model_tag, num_ctx=num_ctx, num_thread=num_thread)
    if base_url is None:
        return None
    body = _chat_request_body(
        prompt,
        stream=True,
        temperature=temperature,
        num_predict=num_predict,
    )
    req = urllib.request.Request(
        f"{base_url}/v1/chat/completions",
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
                    delta = ""
                    choices = chunk.get("choices") or []
                    if choices and isinstance(choices[0], dict):
                        d_obj = choices[0].get("delta") or {}
                        delta = str(d_obj.get("content") or "")
                        finish_reason = choices[0].get("finish_reason")
                    else:
                        delta = str(chunk.get("content") or "")
                        finish_reason = "stop" if chunk.get("stop") else None
                    if delta:
                        parts.append(delta)
                        try:
                            on_delta(delta)
                        except Exception:
                            pass
                    if finish_reason:
                        break
            finally:
                job_progress.clear_abort(active_job_id)
        with _LOCK:
            _schedule_idle_reaper_locked()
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
    detected_backend = _ACTIVE_GPU_BACKEND
    if detected_backend is None and binary is not None:
        _, detected_backend = _resolve_gpu_backend_dir(binary)
    return {
        "engine": cfg["engine"],
        "quant_profile": cfg["quant_profile"],
        "speculative_draft_model": cfg.get("speculative_draft_model"),
        "llama_server_available": binary is not None,
        "llama_server_binary": str(binary) if binary else None,
        "llama_server_running": running,
        "llama_server_backend": detected_backend or "cpu",
        "kv_prefix_reuse": True,
    }
