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
    if model == settings.OLLAMA_MODEL_TIER_A:
        return settings.OLLAMA_NUM_CTX_TIER_A
    return settings.OLLAMA_NUM_CTX


def recommended_num_ctx(
    model: str,
    prompt_chars: int,
    *,
    min_ctx: int = 4096,
    headroom_tokens: int = 2048,
) -> int:
    """Right-size ``num_ctx`` dynamically to avoid unneeded KV-cache VRAM bloat.

    Direct callers passing ``num_ctx=None`` still get ``num_ctx_for_model(model)``;
    document services can pass ``recommended_num_ctx(...)`` to shrink KV cache
    for short prompts and grow smoothly up to the tier ceiling on dense pages.
    """
    max_ctx = num_ctx_for_model(model)
    if not settings.OLLAMA_DYNAMIC_NUM_CTX:
        return max_ctx
    est_tokens = max(0, prompt_chars) // 3 + max(512, headroom_tokens)
    target = max(min_ctx, est_tokens)
    for bucket in (4096, 8192, 16384, 32768):
        if bucket >= target and bucket <= max_ctx:
            return bucket
    return max_ctx


def _evict_kokoro_cuda_if_needed(model: str) -> None:
    """Release resident Kokoro CUDA pipelines before Tier-A 12B VRAM-heavy inference."""
    if model != settings.OLLAMA_MODEL_TIER_A:
        return
    try:
        from app.services.audio.tts.kokoro import evict_cuda_pipelines

        evict_cuda_pipelines()
    except Exception:
        pass


def _runtime_options(
    temperature: float | None = None,
    model: str | None = None,
    num_ctx: int | None = None,
) -> dict[str, Any]:
    """Per-request Ollama options.

    ``num_ctx`` matters enormously — see ``OLLAMA_NUM_CTX``. Ollama reloads the
    model whenever this value changes, so it is one fixed number for every call
    rather than something sized per prompt: a resident model is worth far more
    than a marginally smaller KV cache. (Changing ``temperature`` does not force
    a reload, so it is safe to vary per call.)

    ``temperature`` is left to Ollama's default unless a caller asks. Prose
    wants some variation; a classification does not, and a caller that will
    persist the answer needs the same input to give the same result.
    """
    ctx = (
        num_ctx
        if num_ctx is not None
        else (num_ctx_for_model(model) if model else settings.OLLAMA_NUM_CTX)
    )
    options: dict[str, Any] = {"num_ctx": ctx}
    if temperature is not None:
        options["temperature"] = temperature
    return options


def generate_text(
    model: str,
    prompt: str,
    host: str | None = None,
    temperature: float | None = None,
    think: bool = False,
    num_ctx: int | None = None,
) -> str:
    """Generate text from a prompt (Summarize/Explain reuse this later)."""
    _evict_kokoro_cuda_if_needed(model)
    resp = _get_client(host).generate(
        model=model,
        prompt=prompt,
        options=_runtime_options(temperature, model=model, num_ctx=num_ctx),
        keep_alive=settings.OLLAMA_KEEP_ALIVE,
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
) -> str:
    """Generate text, reporting each piece as it arrives, and return the whole.

    The return value is what matters — callers persist that, exactly as with
    ``generate_text``. ``on_delta`` is a side channel for showing progress, and
    is deliberately allowed to fail without affecting generation: a browser that
    disconnected mid-summary must not take the job down with it.
    """
    _evict_kokoro_cuda_if_needed(model)
    resp = _get_client(host).generate(
        model=model,
        prompt=prompt,
        options=_runtime_options(model=model, num_ctx=num_ctx),
        keep_alive=settings.OLLAMA_KEEP_ALIVE,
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
) -> str:
    """Generate text about an image (description / OCR-fallback).

    The image bytes are base64-encoded — Gemma's multimodal input format.
    """
    _evict_kokoro_cuda_if_needed(model)
    data = _read_vision_bytes(image_path)
    encoded = base64.b64encode(data).decode("ascii")
    resp = _get_client(host).generate(
        model=model,
        prompt=prompt,
        images=[encoded],
        options=_runtime_options(model=model, num_ctx=num_ctx),
        keep_alive=settings.OLLAMA_KEEP_ALIVE,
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
