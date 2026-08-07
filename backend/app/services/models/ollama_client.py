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


def ensure_ready(model: str, host: str | None = None) -> None:
    """Verify the server is up and ``model`` is present, pulling it if missing.

    Raises ``ModelUnavailableError`` (actionable) if the server is unreachable or
    the model cannot be pulled. Pulling is the local-first equivalent of the
    installer's selective download (§7.3) scoped to just this model.
    """
    host = host or settings.OLLAMA_HOST
    client = _get_client(host)
    try:
        available = _model_names(client.list())
    except ModelUnavailableError:
        raise
    except Exception as exc:  # noqa: BLE001 - connection refused, timeout, etc.
        raise ModelUnavailableError(
            f"Ollama server is not reachable at {host}. "
            "Start it with `ollama serve`."
        ) from exc

    if model in available:
        return

    logger.info("Model %s not present in Ollama; pulling it.", model)
    try:
        client.pull(model)
    except Exception as exc:  # noqa: BLE001
        raise ModelUnavailableError(
            f"The model '{model}' is not available and could not be pulled. "
            f"Run `ollama pull {model}`."
        ) from exc


def _runtime_options() -> dict[str, Any]:
    """Per-request Ollama options.

    Only ``num_ctx``, and it matters enormously — see ``OLLAMA_NUM_CTX``. Ollama
    reloads the model whenever this value changes, so it is one fixed number for
    every call rather than something sized per prompt: a resident model is worth
    far more than a marginally smaller KV cache.
    """
    return {"num_ctx": settings.OLLAMA_NUM_CTX}


def generate_text(model: str, prompt: str, host: str | None = None) -> str:
    """Generate text from a prompt (Summarize/Explain reuse this later)."""
    resp = _get_client(host).generate(
        model=model,
        prompt=prompt,
        options=_runtime_options(),
        keep_alive=settings.OLLAMA_KEEP_ALIVE,
    )
    return _extract_text(resp)


def generate_with_image(
    model: str, prompt: str, image_path: str | Path, host: str | None = None
) -> str:
    """Generate text about an image (description / OCR-fallback).

    The image bytes are base64-encoded — Gemma's multimodal input format.
    """
    data = Path(image_path).read_bytes()
    encoded = base64.b64encode(data).decode("ascii")
    resp = _get_client(host).generate(
        model=model,
        prompt=prompt,
        images=[encoded],
        options=_runtime_options(),
        keep_alive=settings.OLLAMA_KEEP_ALIVE,
    )
    return _extract_text(resp)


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
