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
import logging
from collections.abc import Callable
from pathlib import Path
from typing import Any

from app.core.config import settings
from app.services.models.errors import ModelUnavailableError

logger = logging.getLogger(__name__)


def _get_client(host: str | None = None) -> Any:
    """Return an Ollama client bound to ``host`` (default: configured local host).

    Lazy-imports ``ollama`` so this module loads even where the package is
    absent; a missing package becomes an actionable ``ModelUnavailableError``.
    Tests monkeypatch this function to inject a fake client.
    """
    host = host or settings.OLLAMA_HOST
    try:
        import ollama
    except ImportError as exc:  # package not installed
        raise ModelUnavailableError(
            "The Ollama Python client is not installed. "
            "Run `pip install ollama` (and install Ollama itself, then "
            "`ollama serve`)."
        ) from exc
    return ollama.Client(host=host)


def is_server_reachable(host: str | None = None) -> bool:
    """True if the Ollama server answers a ``list`` call. Never raises."""
    try:
        _get_client(host).list()
        return True
    except Exception:  # noqa: BLE001 - any failure means "not reachable"
        return False


def list_models(host: str | None = None) -> list[str]:
    """Names of models present in the local Ollama store, or ``[]``. Never raises.

    Used by the provisioning/setup layer to report whether a tier's Gemma model
    is already pulled (§7.4 readiness) without triggering a download.
    """
    try:
        return _model_names(_get_client(host).list())
    except Exception:  # noqa: BLE001 - unreachable / package missing → nothing present
        return []


def _installed_models(host: str) -> list[str]:
    """Model tags the local server has, or an actionable error if it is down."""
    try:
        return _model_names(_get_client(host).list())
    except ModelUnavailableError:
        raise
    except Exception as exc:  # noqa: BLE001 - connection refused, timeout, etc.
        raise ModelUnavailableError(
            f"Ollama server is not reachable at {host}. "
            "Start it with `ollama serve`."
        ) from exc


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
    if model in _installed_models(host):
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
    if model in _installed_models(host):
        return

    logger.info("Model %s not present in Ollama; pulling it.", model)
    try:
        client = _get_client(host)
        if on_progress is None:
            client.pull(model)
            return

        layers: dict[str, tuple[int, int]] = {}
        stream = client.pull(model, stream=True)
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
    except Exception as exc:  # noqa: BLE001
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


def profile_kwargs_for(tier: Any = None) -> dict[str, Any]:
    """Return ``num_ctx``, ``keep_alive``, and ``num_thread`` for ``tier``."""
    try:
        from app.core.tiers import get_active_profile

        prof = get_active_profile(tier)
        if prof.num_ctx > 0:
            return {
                "num_ctx": prof.num_ctx,
                "keep_alive": prof.keep_alive,
                "num_thread": prof.num_thread,
            }
    except Exception:
        pass
    return {}


def unload_model(model: str | None = None, host: str | None = None) -> bool:
    """Tell local Ollama to immediately evict ``model`` (``keep_alive=0``)."""
    target = model
    if not target:
        try:
            from app.core.tiers import get_active_profile

            target = get_active_profile().model
        except Exception:
            target = None
    if not target:
        return False
    try:
        _get_client(host).generate(model=target, prompt="", keep_alive=0)
        return True
    except Exception:
        return False


def _prepare_memory_for_llm(model: str) -> None:
    """Evict resident TTS/STT pipelines before loading or running an LLM."""
    try:
        from app.core.tiers import get_active_profile

        if get_active_profile().strict_sequential:
            from app.services.audio.tts.kokoro import evict_all_pipelines
            from app.services.speech_to_text import evict_whisper_cache

            evict_all_pipelines()
            evict_whisper_cache()
            return
    except Exception:
        pass

    if model == settings.OLLAMA_MODEL_TIER_A:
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
            if prof.model == model and prof.num_ctx > 0:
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
) -> dict[str, Any]:
    """Per-request Ollama options."""
    ctx, _, resolved_threads = _resolve_runtime_defaults(
        model, num_ctx=num_ctx, keep_alive=None, num_thread=num_thread
    )
    options: dict[str, Any] = {"num_ctx": ctx}
    if temperature is not None:
        options["temperature"] = temperature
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
) -> str:
    """Generate text from a prompt (Summarize/Explain reuse this later)."""
    _prepare_memory_for_llm(model)
    ctx, resolved_keep, resolved_threads = _resolve_runtime_defaults(
        model, num_ctx=num_ctx, keep_alive=keep_alive, num_thread=num_thread
    )
    resp = _get_client(host).generate(
        model=model,
        prompt=prompt,
        options=_runtime_options(
            temperature, model=model, num_ctx=ctx, num_thread=resolved_threads
        ),
        keep_alive=resolved_keep,
        think=think,
    )
    return _extract_text(resp)


def generate_text_streamed(
    model: str,
    prompt: str,
    on_delta: Callable[[str], None],
    host: str | None = None,
    think: bool = False,
    num_ctx: int | None = None,
    keep_alive: str | None = None,
    num_thread: int | None = None,
) -> str:
    """Generate text, reporting each piece as it arrives, and return the whole."""
    _prepare_memory_for_llm(model)
    ctx, resolved_keep, resolved_threads = _resolve_runtime_defaults(
        model, num_ctx=num_ctx, keep_alive=keep_alive, num_thread=num_thread
    )
    resp = _get_client(host).generate(
        model=model,
        prompt=prompt,
        options=_runtime_options(
            model=model, num_ctx=ctx, num_thread=resolved_threads
        ),
        keep_alive=resolved_keep,
        stream=True,
        think=think,
    )

    parts: list[str] = []
    for piece in resp:
        delta = _delta_of(piece)
        if not delta:
            continue
        parts.append(delta)
        try:
            on_delta(delta)
        except Exception:  # noqa: BLE001 - a broken observer is not a failed job
            logger.debug("Stream observer raised; continuing generation.", exc_info=True)
    return "".join(parts).strip()


def _delta_of(piece: Any) -> str:
    """The text of one streamed chunk, dict-shaped or object-shaped."""
    if isinstance(piece, dict):
        return piece.get("response") or ""
    return getattr(piece, "response", "") or ""


def _read_vision_bytes(image_path: str | Path) -> bytes:
    """Read image bytes, normalizing GIF/non-standard formats to PNG in memory."""
    path = Path(image_path)
    raw = path.read_bytes()
    if path.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}:
        return raw
    try:
        import io
        from PIL import Image

        with Image.open(io.BytesIO(raw)) as img:
            out = io.BytesIO()
            img.convert("RGB").save(out, format="PNG")
            return out.getvalue()
    except Exception:
        return raw


def generate_with_image(
    model: str,
    prompt: str,
    image_path: str | Path,
    host: str | None = None,
    think: bool = False,
    num_ctx: int | None = None,
    keep_alive: str | None = None,
    num_thread: int | None = None,
) -> str:
    """Generate text about an image (description / OCR-fallback).

    The image bytes are base64-encoded — Gemma's multimodal input format.
    """
    _prepare_memory_for_llm(model)
    ctx, resolved_keep, resolved_threads = _resolve_runtime_defaults(
        model, num_ctx=num_ctx, keep_alive=keep_alive, num_thread=num_thread
    )
    data = _read_vision_bytes(image_path)
    encoded = base64.b64encode(data).decode("ascii")
    resp = _get_client(host).generate(
        model=model,
        prompt=prompt,
        images=[encoded],
        options=_runtime_options(
            model=model, num_ctx=ctx, num_thread=resolved_threads
        ),
        keep_alive=resolved_keep,
        think=think,
    )
    return _extract_text(resp)


def list_running_models(host: str | None = None) -> list[dict[str, Any]]:
    """Return models currently resident in Ollama VRAM/RAM via ``ollama ps``."""
    try:
        resp = _get_client(host).ps()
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
