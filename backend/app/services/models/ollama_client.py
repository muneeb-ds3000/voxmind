"""Thin client for the LOCAL Ollama server (Impl. Ref. §7, §8) — Gemma runtime.

This is the app's ONLY network endpoint, and it is ``localhost`` — the offline
principle holds. On Tiers A/B the same Gemma model does both image description
and (Tier A) OCR-fallback; only the prompt differs.

Public surface:
* ``is_server_reachable()`` — cheap liveness probe (never raises).
* ``ensure_ready(model)``   — server reachable + model present (pull if missing),
  else a clear ``ModelUnavailableError``.
* ``generate_text(model, prompt)`` and
  ``generate_with_image(model, prompt, image_path)`` — the two generation calls
  (the image is base64-encoded for Gemma's multimodal input).

Everything goes through ``_get_client`` so tests inject a fake client and run
without the ``ollama`` package or a live server. The real ``import ollama`` is
lazy: importing this module never requires the package to be installed.
"""

from __future__ import annotations

import base64
import io
import logging
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from app.core.config import settings
from app.core.perf import ollama_timing_fields, record_perf
from app.services import job_progress
from app.services.models.errors import ModelUnavailableError

logger = logging.getLogger(__name__)

_CLIENT_LOCK = threading.Lock()
_CLIENTS: dict[tuple[str, bool], Any] = {}
_CACHED_CLIENT_CLS: Any = None
_MODELS_CACHE_LOCK = threading.Lock()
_MODELS_CACHE: dict[str, tuple[float, list[str]]] = {}

# Pinned quantization tags map identically to unpinned library defaults in Ollama
# (`registry.ollama.ai`), so existing installs can be aliased locally without
# re-downloading multi-GB blobs.
LEGACY_MODEL_ALIASES: dict[str, tuple[str, ...]] = {
    "gemma4:12b-it-q4_K_M": ("gemma4:12b",),
    "qwen3.5:4b-q4_K_M": ("qwen3.5:4b",),
}

# Compact imatrix / bandwidth-saving quantization alternatives for CPU-bound
# Tier B/C laptops when OLLAMA_QUANT_PROFILE="compact" (B5).
COMPACT_QUANT_ALTERNATIVES: dict[str, tuple[str, ...]] = {
    "qwen3.5:4b-q4_K_M": ("qwen3.5:4b-iq4_xs", "qwen3.5:4b-q4_K_S"),
    "qwen3.5:2b-q4_K_M": ("qwen3.5:2b-iq4_xs", "qwen3.5:2b-q4_K_S"),
}


def resolve_quant_model(model: str, *, installed: list[str] | None = None) -> str:
    """Resolve compact IQ4_XS/Q4_K_S variant if compact quant profile is active and installed (B5)."""
    try:
        from app.services.models import llama_server_client

        quant_prof = llama_server_client.read_engine_config().get("quant_profile", "standard")
    except Exception:
        quant_prof = (getattr(settings, "OLLAMA_QUANT_PROFILE", "standard") or "standard").strip().lower()
    if quant_prof != "compact":
        return model
    alts = COMPACT_QUANT_ALTERNATIVES.get(model)
    if not alts:
        return model
    avail = installed if installed is not None else list_models()
    for alt in alts:
        if alt in avail:
            return alt
    return model


def reset_client_cache() -> None:
    """Clear pooled Ollama clients and the short-lived ``/api/tags`` cache."""
    global _CACHED_CLIENT_CLS
    with _CLIENT_LOCK:
        _CLIENTS.clear()
        _CACHED_CLIENT_CLS = None
    invalidate_models_cache()


def invalidate_models_cache(host: str | None = None) -> None:
    """Drop cached installed model names (called after pull/delete)."""
    with _MODELS_CACHE_LOCK:
        if host is None:
            _MODELS_CACHE.clear()
        else:
            _MODELS_CACHE.pop(host, None)


def _client_timeout(short_timeout: bool) -> Any:
    try:
        import httpx

        if short_timeout:
            return httpx.Timeout(connect=5.0, read=15.0, write=10.0, pool=5.0)
        return httpx.Timeout(connect=10.0, read=1200.0, write=30.0, pool=10.0)
    except Exception:
        return 15.0 if short_timeout else 1200.0


def _get_client(host: str | None = None, *, short_timeout: bool = False) -> Any:
    """Return a pooled Ollama client bound to ``host`` (default: configured local host).

    Lazy-imports ``ollama`` so this module loads even where the package is
    absent; a missing package becomes an actionable ``ModelUnavailableError``.
    Tests monkeypatch this function (or ``ollama.Client``) to inject a fake client.
    """
    global _CACHED_CLIENT_CLS
    host = host or settings.OLLAMA_HOST
    try:
        import ollama
    except ImportError as exc:  # package not installed
        raise ModelUnavailableError(
            "The Ollama Python client is not installed. "
            "Run `pip install ollama` (and install Ollama itself, then "
            "`ollama serve`)."
        ) from exc

    client_cls = ollama.Client
    timeout = _client_timeout(short_timeout)

    def _build() -> Any:
        try:
            return client_cls(host=host, timeout=timeout)
        except TypeError:
            return client_cls(host=host)

    with _CLIENT_LOCK:
        if _CACHED_CLIENT_CLS is not None and _CACHED_CLIENT_CLS is not client_cls:
            _CLIENTS.clear()
            _MODELS_CACHE.clear()
        _CACHED_CLIENT_CLS = client_cls
        key = (host, short_timeout)
        cached = _CLIENTS.get(key)
        if cached is None:
            cached = _build()
            _CLIENTS[key] = cached
        return cached


def _fetch_client(host: str | None = None, *, short_timeout: bool = False) -> Any:
    """Call ``_get_client`` while supporting narrow 1-arg test monkeypatches."""
    try:
        return _get_client(host, short_timeout=short_timeout)
    except TypeError:
        return _get_client(host)


def _fetch_models_with_retry(host: str | None = None) -> list[str]:
    """Query ``GET /api/tags`` with brief retry for startup GPU-discovery HTTP 500s."""
    resolved_host = host or settings.OLLAMA_HOST
    ttl = float(getattr(settings, "OLLAMA_MODELS_CACHE_TTL_SECONDS", 10.0) or 0.0)
    client = _fetch_client(resolved_host, short_timeout=True)
    # Bypass TTL cache when tests inject custom clients/monkeypatches.
    use_cache = ttl > 0 and getattr(client, "__class__", None).__module__.startswith("ollama")
    if use_cache:
        now = time.monotonic()
        with _MODELS_CACHE_LOCK:
            entry = _MODELS_CACHE.get(resolved_host)
            if entry is not None and (now - entry[0]) < ttl:
                return list(entry[1])

    in_pytest = "pytest" in sys.modules
    delays = (0.0, 0.0) if in_pytest else (0.3, 0.8)
    last_exc: Exception | None = None
    for attempt in range(3):
        try:
            names = _model_names(client.list())
            if use_cache:
                with _MODELS_CACHE_LOCK:
                    _MODELS_CACHE[resolved_host] = (time.monotonic(), list(names))
            return names
        except ModelUnavailableError:
            raise
        except Exception as exc:  # noqa: BLE001 - retry transient 500/connect during startup
            last_exc = exc
            if attempt < 2 and delays[attempt] > 0:
                time.sleep(delays[attempt])
    assert last_exc is not None
    raise last_exc


def is_server_reachable(host: str | None = None) -> bool:
    """True if the Ollama server answers a ``list`` call. Never raises."""
    try:
        _fetch_client(host, short_timeout=True).list()
        return True
    except Exception:  # noqa: BLE001 - any failure means "not reachable"
        return False


def list_models(host: str | None = None) -> list[str]:
    """Names of models present in the local Ollama store, or ``[]``. Never raises.

    Used by the provisioning/setup layer to report whether a tier's Gemma model
    is already pulled (§7.4 readiness) without triggering a download.
    """
    try:
        return _fetch_models_with_retry(host)
    except Exception:  # noqa: BLE001 - unreachable / package missing → nothing present
        return []


def _installed_models(host: str) -> list[str]:
    """Model tags the local server has, or an actionable error if it is down."""
    try:
        return _fetch_models_with_retry(host)
    except ModelUnavailableError:
        raise
    except Exception as exc:  # noqa: BLE001 - connection refused, timeout, etc.
        raise ModelUnavailableError(
            f"Ollama server is not reachable at {host}. "
            "Start it with `ollama serve`."
        ) from exc


def alias_from_existing(
    model: str,
    host: str | None = None,
    *,
    installed: list[str] | None = None,
) -> bool:
    """Create a zero-copy alias from a legacy unpinned tag if already pulled."""
    resolved_host = host or settings.OLLAMA_HOST
    installed_list = installed if installed is not None else list_models(resolved_host)
    if model in installed_list:
        return True
    candidates = LEGACY_MODEL_ALIASES.get(model, ())
    if not candidates:
        return False
    for legacy in candidates:
        if legacy not in installed_list:
            continue
        try:
            client = _fetch_client(resolved_host, short_timeout=True)
            if not hasattr(client, "copy"):
                return False
            client.copy(legacy, model)
            invalidate_models_cache(resolved_host)
            logger.info("Aliased existing Ollama model %s -> %s (zero-copy)", legacy, model)
            return True
        except Exception as exc:  # noqa: BLE001 - best-effort zero-copy optimization
            logger.warning("Failed to alias Ollama model %s -> %s: %s", legacy, model, exc)
            return False
    return False


def require_ready(model: str, host: str | None = None) -> None:
    """Verify the server is up and ``model`` is present. NEVER downloads.

    This is what the processing paths use, and the distinction from
    ``ensure_ready`` is the offline guarantee rather than a style preference.

    Summarize, Explain, OCR-fallback and image description used to call
    ``ensure_ready``, which pulls a missing model. A model can go missing —
    deleted by hand, an interrupted first-run setup — and the result was that
    clicking Explain on a machine the user believed was offline would silently
    begin an 8 GB download in the middle of the request. Rare, but it is the one
    place the code could do the exact thing the product says it never does, and
    it failed slowly and without explanation.

    Downloading belongs to first-run setup, which asks first and shows progress.
    Here, a missing model is an error with the command to fix it.
    """
    host = host or settings.OLLAMA_HOST
    installed = _installed_models(host)
    if model in installed or alias_from_existing(model, host, installed=installed):
        return
    raise ModelUnavailableError(
        f"The model '{model}' is not installed. Run `ollama pull {model}`, "
        "or re-run setup to download it."
    )


def _chunk_field(chunk: Any, name: str, default: Any = None) -> Any:
    if isinstance(chunk, dict):
        return chunk.get(name, default)
    return getattr(chunk, name, default)


def _friendly_pull_status(raw_status: str) -> str:
    lower = raw_status.strip().lower()
    if "manifest" in lower and "writing" in lower:
        return "Finalizing model…"
    if "manifest" in lower:
        return "Fetching model manifest…"
    if "verifying" in lower:
        return "Verifying integrity…"
    if "pulling" in lower:
        return "Downloading model weights…"
    if lower == "success":
        return "Ready"
    return raw_status.strip().capitalize() or "Downloading…"


def ensure_ready(
    model: str,
    host: str | None = None,
    *,
    on_progress: Callable[[int, int, str | None], None] | None = None,
) -> None:
    """Verify the server is up and ``model`` is present, pulling it if missing.

    For the PROVISIONING path only, where downloading is the point — the
    local-first equivalent of the installer's selective download (§7.3) scoped
    to one model. Processing paths must use ``require_ready``, which never
    reaches the network.
    """
    host = host or settings.OLLAMA_HOST
    installed = _installed_models(host)
    if model in installed or alias_from_existing(model, host, installed=installed):
        return

    logger.info("Model %s not present in Ollama; pulling it.", model)
    try:
        client = _get_client(host)
        if on_progress is None:
            client.pull(model)
            invalidate_models_cache(host)
            return

        layers: dict[str, tuple[int, int]] = {}
        stream = client.pull(model, stream=True)
        try:
            for chunk in stream:
                raw_status = str(_chunk_field(chunk, "status", "") or "")
                digest = str(_chunk_field(chunk, "digest", "") or "")
                completed = int(_chunk_field(chunk, "completed", 0) or 0)
                total = int(_chunk_field(chunk, "total", 0) or 0)
                if total > 0 or completed > 0:
                    key = digest or "_default"
                    prev_c, prev_t = layers.get(key, (0, 0))
                    layers[key] = (max(prev_c, completed), max(prev_t, total))
                sum_completed = sum(c for c, _ in layers.values())
                sum_total = sum(t for _, t in layers.values())
                detail = _friendly_pull_status(raw_status) if raw_status else None
                on_progress(sum_completed, sum_total, detail)
        finally:
            close_fn = getattr(stream, "close", None)
            if callable(close_fn):
                try:
                    close_fn()
                except Exception:  # noqa: BLE001
                    pass
        invalidate_models_cache(host)
    except Exception as exc:  # noqa: BLE001
        if getattr(exc, "is_download_cancelled", False):
            raise
        raise ModelUnavailableError(
            f"The model '{model}' is not available and could not be pulled. "
            f"Run `ollama pull {model}`."
        ) from exc


def num_ctx_for_model(model: str) -> int:
    """Return the configured Ollama context window for ``model``."""
    if settings.OLLAMA_NUM_CTX_OVERRIDE and settings.OLLAMA_NUM_CTX_OVERRIDE > 0:
        return max(2048, int(settings.OLLAMA_NUM_CTX_OVERRIDE))
    if model == settings.OLLAMA_MODEL_TIER_A:
        return settings.OLLAMA_NUM_CTX_TIER_A
    if model == settings.OLLAMA_MODEL_TIER_C:
        return settings.OLLAMA_NUM_CTX_TIER_C
    return settings.OLLAMA_NUM_CTX


def recommended_num_ctx(
    model: str,
    prompt_chars: int,
    *,
    min_ctx: int = 4096,
    headroom_tokens: int = 2048,
    tier: Any = None,
) -> int:
    """Return the fixed per-device ``num_ctx`` (or bucketed when dynamic is enabled).

    By default ``OLLAMA_DYNAMIC_NUM_CTX`` is False so every call to ``model``
    uses the same hardware-calibrated ``RuntimeProfile.num_ctx``, preventing
    Ollama model reload thrashing while sizing KV cache safely for the host.
    """
    if not settings.OLLAMA_DYNAMIC_NUM_CTX:
        try:
            from app.core.tiers import get_active_profile

            prof = get_active_profile(tier)
            if prof.num_ctx > 0 and (tier is not None or prof.model == model):
                return prof.num_ctx
        except Exception:
            pass
        return num_ctx_for_model(model)

    max_ctx = num_ctx_for_model(model)
    est_tokens = max(0, prompt_chars) // 3 + max(512, headroom_tokens)
    target = max(min_ctx, est_tokens)
    for bucket in (4096, 8192, 12288, 16384, 32768):
        if bucket >= target and bucket <= max_ctx:
            return bucket
    return max_ctx


def _fast_mode_tier() -> str | None:
    try:
        from app.services.models.registry import active_fast_mode_tier

        return active_fast_mode_tier()
    except Exception:
        return None


def profile_kwargs_for(tier: Any = None) -> dict[str, Any]:
    """Return ``num_ctx``, ``keep_alive``, and ``num_thread`` for ``tier``."""
    try:
        from app.core.tiers import get_active_profile

        prof = get_active_profile(tier)
        if prof.num_ctx > 0:
            fm = _fast_mode_tier()
            if fm == "C":
                ctx = min(prof.num_ctx, 8192)
            elif fm == "B":
                ctx = min(prof.num_ctx, 16384)
            else:
                ctx = prof.num_ctx
            return {
                "num_ctx": ctx,
                "keep_alive": prof.keep_alive,
                "num_thread": prof.num_thread,
            }
    except Exception:
        pass
    return {}


_PREWARM_LOCK = threading.Lock()
_LAST_PREWARM_AT: dict[str, float] = {}
_PREWARM_COOLDOWN_S = 240.0


def prewarm_model_async(tier: Any = None, host: str | None = None) -> bool:
    """Fire a debounced, non-blocking background keep-alive warm-up on full-GPU hosts.

    Hides cold 15-26 s HDD model loads while the user reads a newly opened document.
    Never blocks interactive requests (skips immediately when the LLM queue is busy
    or on strict-sequential / CPU-only profiles).
    """
    try:
        from app.core.tiers import get_active_profile
        from app.services import ai_queue

        prof = get_active_profile(tier)
        if (
            not prof.model
            or prof.gpu_offload != "full"
            or prof.strict_sequential
        ):
            return False
        if ai_queue.status_snapshot().get("llm", {}).get("busy"):
            return False

        model = resolve_quant_model(prof.model)
        now = time.monotonic()
        with _PREWARM_LOCK:
            last = _LAST_PREWARM_AT.get(model, 0.0)
            if now - last < _PREWARM_COOLDOWN_S:
                return False
            _LAST_PREWARM_AT[model] = now

        def _worker() -> None:
            try:
                if ai_queue.status_snapshot().get("llm", {}).get("busy"):
                    return
                from app.services.models import llama_server_client

                if host is None and llama_server_client.is_direct_mode_enabled():
                    llama_server_client.ensure_server_for_model(
                        model,
                        num_ctx=prof.num_ctx or num_ctx_for_model(model),
                        num_thread=prof.num_thread,
                    )
                    return
                if not is_model_available(model, host=host):
                    return
                _fetch_client(host, short_timeout=False).generate(
                    model=model,
                    prompt="",
                    keep_alive=prof.keep_alive,
                    options={"num_ctx": prof.num_ctx or num_ctx_for_model(model), "num_predict": 0},
                )
            except Exception:
                pass

        threading.Thread(target=_worker, name="voxmind-llm-prewarm", daemon=True).start()
        return True
    except Exception:
        return False


def unload_model(
    model: str | None = None,
    host: str | None = None,
    *,
    stop_direct: bool = True,
) -> bool:
    """Tell local Ollama to immediately evict ``model`` (and stop direct ``llama-server`` if active)."""
    stopped_direct = False
    if stop_direct:
        try:
            from app.services.models import llama_server_client

            if llama_server_client.is_server_running():
                llama_server_client.stop_server()
                stopped_direct = True
        except Exception:
            pass
    target = model
    if not target:
        try:
            from app.core.tiers import get_active_profile

            target = get_active_profile().model
        except Exception:
            target = None
    if not target:
        return stopped_direct
    try:
        _fetch_client(host, short_timeout=True).generate(
            model=target, prompt="", keep_alive=0
        )
        return True
    except Exception:
        return stopped_direct


def _stop_direct_llama_server_for_ollama() -> None:
    """Ensure direct ``llama-server.exe`` releases VRAM before Ollama loads a model."""
    try:
        from app.services.models import llama_server_client

        if llama_server_client.is_server_running():
            llama_server_client.stop_server()
    except Exception:
        pass


def _prepare_memory_for_llm(model: str) -> None:
    """Evict resident TTS/STT pipelines before loading or running an LLM."""
    try:
        from app.core.tiers import get_active_profile

        prof = get_active_profile()
        if prof.strict_sequential:
            from app.services.audio.tts.kokoro import evict_all_pipelines
            from app.services.speech_to_text import evict_whisper_cache

            evict_all_pipelines()
            evict_whisper_cache()
            return
    except Exception:
        prof = None

    m_low = (model or "").strip().lower()
    is_large_tier_a = (
        model == settings.OLLAMA_MODEL_TIER_A
        or (prof is not None and prof.model == model and "12b" in m_low)
        or "12b" in m_low
        or "14b" in m_low
    )
    if is_large_tier_a:
        try:
            from app.services.audio.tts.kokoro import evict_cuda_pipelines

            evict_cuda_pipelines()
        except Exception:
            pass


def _resolve_runtime_defaults(
    model: str | None,
    *,
    num_ctx: int | None,
    keep_alive: str | None,
    num_thread: int | None,
) -> tuple[int, str, int | None]:
    """Resolve ``(num_ctx, keep_alive, num_thread)`` from active hardware profile."""
    prof_ctx: int | None = None
    prof_keep: str | None = None
    prof_threads: int | None = None
    if model:
        try:
            from app.core.tiers import get_active_profile

            prof = get_active_profile()
            fm_tier = _fast_mode_tier()
            fast_c = fm_tier == "C" and model == settings.OLLAMA_MODEL_TIER_C
            fast_b = fm_tier == "B" and model == settings.OLLAMA_MODEL_TIER_B
            if (prof.model == model or fast_b or fast_c) and prof.num_ctx > 0:
                if fast_c:
                    prof_ctx = min(prof.num_ctx, 8192)
                elif fast_b:
                    prof_ctx = min(prof.num_ctx, 16384)
                else:
                    prof_ctx = prof.num_ctx
                prof_keep = prof.keep_alive
                prof_threads = prof.num_thread
        except Exception:
            pass

    ctx = (
        num_ctx
        if num_ctx is not None
        else (
            prof_ctx
            if prof_ctx is not None
            else (num_ctx_for_model(model) if model else settings.OLLAMA_NUM_CTX)
        )
    )
    resolved_keep = (
        keep_alive
        if keep_alive is not None
        else (prof_keep if prof_keep is not None else settings.OLLAMA_KEEP_ALIVE)
    )
    resolved_threads = num_thread if num_thread is not None else prof_threads
    return ctx, resolved_keep, resolved_threads


def _runtime_options(
    temperature: float | None = None,
    model: str | None = None,
    num_ctx: int | None = None,
    num_thread: int | None = None,
    num_predict: int | None = None,
) -> dict[str, Any]:
    """Per-request Ollama options."""
    ctx, _, resolved_threads = _resolve_runtime_defaults(
        model, num_ctx=num_ctx, keep_alive=None, num_thread=num_thread
    )
    options: dict[str, Any] = {"num_ctx": ctx}
    if temperature is not None:
        options["temperature"] = temperature
    if num_predict is not None:
        options["num_predict"] = int(num_predict)
    if resolved_threads is not None and resolved_threads > 0:
        options["num_thread"] = int(resolved_threads)
    return options


def generate_text(
    model: str,
    prompt: str,
    host: str | None = None,
    temperature: float | None = None,
    think: bool = False,
    num_ctx: int | None = None,
    keep_alive: str | None = None,
    num_thread: int | None = None,
    format: str | dict[str, Any] | None = None,
    num_predict: int | None = None,
) -> str:
    """Generate text from a prompt (Summarize/Explain reuse this later)."""
    from app.services import ai_queue

    active_id = job_progress.current_job_id()
    job_progress.raise_if_cancelled(active_id)
    with ai_queue.slot("llm", priority=0, label="Local AI", progress_id=active_id):
        effective_model = resolve_quant_model(model)
        _prepare_memory_for_llm(effective_model)
        ctx, resolved_keep, resolved_threads = _resolve_runtime_defaults(
            effective_model, num_ctx=num_ctx, keep_alive=keep_alive, num_thread=num_thread
        )
        t0 = time.perf_counter()

        # Optional direct llama-server.exe path (KV prefix reuse + speculative decoding, B1).
        if host is None:
            try:
                from app.services.models import llama_server_client

                if llama_server_client.is_direct_mode_enabled():
                    direct_out = llama_server_client.try_generate_text(
                        effective_model,
                        prompt,
                        temperature=temperature,
                        num_ctx=ctx,
                        num_thread=resolved_threads,
                        num_predict=num_predict,
                        json_schema=format if isinstance(format, dict) else None,
                    )
                    if direct_out is not None:
                        record_perf(
                            "llm_llama_server",
                            model=effective_model,
                            num_ctx=ctx,
                            wall_ms=round((time.perf_counter() - t0) * 1000.0, 1),
                        )
                        return direct_out
            except Exception:
                pass

        kwargs: dict[str, Any] = {
            "model": effective_model,
            "prompt": prompt,
            "options": _runtime_options(
                temperature,
                model=effective_model,
                num_ctx=ctx,
                num_thread=resolved_threads,
                num_predict=num_predict,
            ),
            "keep_alive": resolved_keep,
            "think": think,
        }
        if format is not None:
            kwargs["format"] = format
        if host is None:
            _stop_direct_llama_server_for_ollama()
        resp = _fetch_client(host, short_timeout=False).generate(**kwargs)
        job_progress.raise_if_cancelled(active_id)
        wall_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        record_perf(
            "llm_generate",
            model=effective_model,
            num_ctx=ctx,
            temperature=temperature,
            wall_ms=wall_ms,
            **ollama_timing_fields(resp),
        )
        return _extract_text(resp)


def generate_text_streamed(
    model: str,
    prompt: str,
    on_delta: Callable[[str], None],
    host: str | None = None,
    temperature: float | None = None,
    think: bool = False,
    num_ctx: int | None = None,
    keep_alive: str | None = None,
    num_thread: int | None = None,
    num_predict: int | None = None,
) -> str:
    """Generate text, reporting each piece as it arrives, and return the whole."""
    from app.services import ai_queue

    active_id = job_progress.current_job_id()
    job_progress.raise_if_cancelled(active_id)
    with ai_queue.slot("llm", priority=0, label="Local AI", progress_id=active_id):
        effective_model = resolve_quant_model(model)
        _prepare_memory_for_llm(effective_model)
        ctx, resolved_keep, resolved_threads = _resolve_runtime_defaults(
            effective_model, num_ctx=num_ctx, keep_alive=keep_alive, num_thread=num_thread
        )
        t0 = time.perf_counter()
        if host is None:
            try:
                from app.services.models import llama_server_client

                if llama_server_client.is_direct_mode_enabled():
                    direct_stream = llama_server_client.try_generate_text_streamed(
                        effective_model,
                        prompt,
                        on_delta,
                        temperature=temperature,
                        num_ctx=ctx,
                        num_thread=resolved_threads,
                        num_predict=num_predict,
                        active_job_id=active_id,
                    )
                    if direct_stream is not None:
                        record_perf(
                            "llm_llama_server_stream",
                            model=effective_model,
                            num_ctx=ctx,
                            wall_ms=round((time.perf_counter() - t0) * 1000.0, 1),
                        )
                        return direct_stream
            except job_progress.JobCancelledError:
                raise
            except Exception:
                pass
        if host is None:
            _stop_direct_llama_server_for_ollama()
        resp = _fetch_client(host, short_timeout=False).generate(
            model=effective_model,
            prompt=prompt,
            options=_runtime_options(
                temperature,
                model=effective_model,
                num_ctx=ctx,
                num_thread=resolved_threads,
                num_predict=num_predict,
            ),
            keep_alive=resolved_keep,
            stream=True,
            think=think,
        )

        parts: list[str] = []
        final_chunk: Any = None
        last_piece: Any = None
        close_fn = getattr(resp, "close", None)
        if active_id is not None and callable(close_fn):
            job_progress.register_abort(active_id, close_fn)
        try:
            try:
                for piece in resp:
                    if job_progress.is_cancelled(active_id):
                        if callable(close_fn):
                            try:
                                close_fn()
                            except Exception:
                                pass
                        raise job_progress.JobCancelledError("Cancelled by user.")
                    last_piece = piece
                    if _chunk_field(piece, "done"):
                        final_chunk = piece
                    delta = _delta_of(piece)
                    if not delta:
                        continue
                    parts.append(delta)
                    try:
                        on_delta(delta)
                    except Exception:  # noqa: BLE001 - a broken observer is not a failed job
                        logger.debug("Stream observer raised; continuing generation.", exc_info=True)
            except job_progress.JobCancelledError:
                raise
            except Exception:
                if job_progress.is_cancelled(active_id):
                    raise job_progress.JobCancelledError("Cancelled by user.") from None
                raise
        finally:
            job_progress.clear_abort(active_id)
        job_progress.raise_if_cancelled(active_id)
        wall_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        record_perf(
            "llm_stream",
            model=model,
            num_ctx=ctx,
            temperature=temperature,
            wall_ms=wall_ms,
            **ollama_timing_fields(final_chunk if final_chunk is not None else last_piece),
        )
        return "".join(parts).strip()


def _delta_of(piece: Any) -> str:
    """The text of one streamed chunk, dict-shaped or object-shaped."""
    if isinstance(piece, dict):
        return piece.get("response") or ""
    return getattr(piece, "response", "") or ""


def prepare_vision_image(
    image_path: str | Path,
    max_edge: int | None = None,
) -> tuple[bytes, bool, tuple[int, int] | None, tuple[int, int] | None]:
    """Prepare image bytes in memory for Ollama vision input.

    Downscales only when ``max(width, height) > cap`` (never mutates disk files).
    Returns ``(bytes, downscaled, orig_size, sent_size)``.
    """
    path = Path(image_path)
    raw = path.read_bytes()
    cap = settings.VISION_MAX_IMAGE_EDGE if max_edge is None else int(max_edge)
    ext = path.suffix.lower()
    passthrough_exts = {".png", ".jpg", ".jpeg", ".webp"}

    try:
        from PIL import Image, ImageOps

        with Image.open(io.BytesIO(raw)) as opened:
            img = ImageOps.exif_transpose(opened)
            orig_w, orig_h = img.size
            orig_size: tuple[int, int] | None = (orig_w, orig_h)
            if cap > 0 and max(orig_w, orig_h) > cap:
                scale = cap / float(max(orig_w, orig_h))
                new_w = max(1, int(round(orig_w * scale)))
                new_h = max(1, int(round(orig_h * scale)))
                resample = (
                    Image.Resampling.LANCZOS
                    if hasattr(Image, "Resampling")
                    else Image.LANCZOS
                )
                resized = img.resize((new_w, new_h), resample=resample)
                out = io.BytesIO()
                has_alpha = resized.mode in ("RGBA", "LA") or (
                    resized.mode == "P" and "transparency" in resized.info
                )
                if ext in {".jpg", ".jpeg"} and not has_alpha:
                    resized.convert("RGB").save(out, format="JPEG", quality=92, optimize=True)
                else:
                    if has_alpha:
                        rgba = resized.convert("RGBA")
                        bg = Image.new("RGB", rgba.size, (255, 255, 255))
                        bg.paste(rgba, mask=rgba.split()[-1])
                        rgb = bg
                    else:
                        rgb = resized.convert("RGB")
                    rgb.save(out, format="PNG", optimize=True)
                return out.getvalue(), True, orig_size, (new_w, new_h)

            if ext in passthrough_exts:
                return raw, False, orig_size, orig_size
            out = io.BytesIO()
            img.convert("RGB").save(out, format="PNG")
            return out.getvalue(), False, orig_size, orig_size
    except Exception:
        return raw, False, None, None


def _read_vision_bytes(image_path: str | Path) -> bytes:
    """Read and optionally downscale image bytes for Ollama vision input."""
    data, _, _, _ = prepare_vision_image(image_path)
    return data


def generate_with_image(
    model: str,
    prompt: str,
    image_path: str | Path,
    host: str | None = None,
    temperature: float | None = None,
    think: bool = False,
    num_ctx: int | None = None,
    keep_alive: str | None = None,
    num_thread: int | None = None,
) -> str:
    """Generate text about an image (description / OCR-fallback).

    The image bytes are base64-encoded — Gemma's multimodal input format.
    """
    from app.services import ai_queue

    active_id = job_progress.current_job_id()
    job_progress.raise_if_cancelled(active_id)
    with ai_queue.slot("llm", priority=0, label="Vision AI", progress_id=active_id):
        _prepare_memory_for_llm(model)
        ctx, resolved_keep, resolved_threads = _resolve_runtime_defaults(
            model, num_ctx=num_ctx, keep_alive=keep_alive, num_thread=num_thread
        )
        t0 = time.perf_counter()
        data, downscaled, orig_size, sent_size = prepare_vision_image(image_path)
        encoded = base64.b64encode(data).decode("ascii")
        if host is None:
            _stop_direct_llama_server_for_ollama()
        resp = _fetch_client(host, short_timeout=False).generate(
            model=model,
            prompt=prompt,
            images=[encoded],
            options=_runtime_options(
                temperature, model=model, num_ctx=ctx, num_thread=resolved_threads
            ),
            keep_alive=resolved_keep,
            think=think,
        )
        wall_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        record_perf(
            "vision",
            model=model,
            num_ctx=ctx,
            temperature=temperature,
            orig_size=list(orig_size) if orig_size else None,
            sent_size=list(sent_size) if sent_size else None,
            downscaled=downscaled,
            wall_ms=wall_ms,
            **ollama_timing_fields(resp),
        )
        return _extract_text(resp)


def list_running_models(host: str | None = None) -> list[dict[str, Any]]:
    """Return models currently resident in Ollama VRAM/RAM via ``ollama ps``."""
    try:
        resp = _fetch_client(host, short_timeout=True).ps()
    except Exception:
        return []
    raw_models = getattr(resp, "models", None)
    if raw_models is None and isinstance(resp, dict):
        raw_models = resp.get("models", [])
    out: list[dict[str, Any]] = []
    for item in raw_models or []:
        name = getattr(item, "model", None) or getattr(item, "name", None)
        size_vram = getattr(item, "size_vram", None)
        size = getattr(item, "size", None)
        if isinstance(item, dict):
            name = name or item.get("model") or item.get("name")
            size_vram = size_vram if size_vram is not None else item.get("size_vram")
            size = size if size is not None else item.get("size")
        if name:
            out.append(
                {
                    "name": str(name),
                    "size_bytes": int(size or 0),
                    "size_vram_bytes": int(size_vram or 0),
                }
            )
    return out


# --------------------------------------------------------------------------- #
# Response parsing — tolerant of dict-shaped and object-shaped responses so we
# work across ollama-python versions.
# --------------------------------------------------------------------------- #
def _model_names(list_response: Any) -> list[str]:
    models = getattr(list_response, "models", None)
    if models is None and isinstance(list_response, dict):
        models = list_response.get("models", [])
    names: list[str] = []
    for item in models or []:
        name = getattr(item, "model", None) or getattr(item, "name", None)
        if name is None and isinstance(item, dict):
            name = item.get("model") or item.get("name")
        if name:
            names.append(name)
    return names


def _extract_text(response: Any) -> str:
    text = getattr(response, "response", None)
    if text is None and isinstance(response, dict):
        text = response.get("response")
    return (text or "").strip()
