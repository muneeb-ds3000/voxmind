"""Sequential model loading (Impl. Ref. §6.4) — the core memory technique.

Peak RAM = OS + **one** model: load a model, run its stage, free it, then load
the next. This is what lets tight tiers (B/C) function at all. The discipline is
strict on Tiers B/C and on Tier A's CPU-only path; Tier A **with a usable GPU
and spare RAM** may keep a model resident to avoid reload latency.

``load_model(spec, loader)`` is a context manager:
* ``loader`` is a zero-arg callable that actually builds the heavy engine/model
  (e.g. ``lambda: PaddleOCR(...)``). Passing it in keeps this runtime decoupled
  from the OCR-engine modules built in Phase 3 (no import cycle) and makes it
  trivially testable with a fake loader.
* On exit the model is **freed** (``close``/``release``/``unload`` if present,
  then dropped and ``gc.collect()``) — unless the machine is resident-eligible,
  in which case it is cached and reused by the next ``load_model`` for the same
  spec. ``reset_runtime()`` frees any resident models (tests / re-detect flow).

Note: Ollama-hosted models (Gemma) live in the Ollama *server* process, so their
memory is managed there — this in-process runtime governs the OCR engines and
any future in-process models (e.g. TTS).
"""

from __future__ import annotations

import gc
import logging
import threading
from contextlib import contextmanager
from typing import TYPE_CHECKING, Any, Callable, Iterator

from app.core.tiers.tier import Tier, get_active_tier

if TYPE_CHECKING:  # pragma: no cover - typing only
    from app.core.tiers.mapping import TierDecision
    from app.services.models.registry import ModelSpec

logger = logging.getLogger(__name__)

# Resident models kept across calls (only ever populated when resident-eligible).
_CACHE_LOCK = threading.RLock()
_resident_cache: dict[tuple[Any, Any], Any] = {}


def should_keep_resident(decision: "TierDecision | None" = None) -> bool:
    """True only on Tier A with a usable GPU and no CPU-limited flag (§6.4).

    Everywhere else (Tiers B/C, and Tier A CPU-only) loading is strictly
    sequential — models are freed as soon as their stage completes.
    """
    if decision is None:
        decision = get_active_tier()
    return (
        decision.tier is Tier.A
        and decision.usable_gpu
        and not decision.cpu_limited
    )


@contextmanager
def load_model(
    spec: "ModelSpec",
    loader: Callable[[], Any],
    *,
    force_free: bool = False,
) -> Iterator[Any]:
    """Load (or reuse) the model for ``spec``; free it on exit unless resident.

    ``force_free=True`` overrides residency and always frees on exit (used when a
    caller knows it must reclaim RAM before the next heavy stage).
    """
    key = (getattr(spec, "engine", None), getattr(spec, "model", None))
    resident = (not force_free) and should_keep_resident()

    with _CACHE_LOCK:
        cached = _resident_cache.get(key) if resident else None
    if resident and cached is not None:
        logger.debug("Reusing resident model %s", key)
        yield cached
        return

    logger.debug("Loading model %s (resident=%s)", key, resident)
    model = loader()
    try:
        yield model
    finally:
        if resident:
            with _CACHE_LOCK:
                _resident_cache[key] = model
            logger.debug("Kept model resident: %s", key)
        else:
            _free(model)
            logger.debug("Freed model %s", key)


def reset_runtime() -> None:
    """Free every resident model and clear the cache (tests / hardware change)."""
    with _CACHE_LOCK:
        models = list(_resident_cache.values())
        _resident_cache.clear()
    for model in models:
        _free(model)


def cached_engine_names() -> list[str]:
    """Return human-readable identifiers of currently resident runtime models."""
    with _CACHE_LOCK:
        return [f"{role}:{name}" for role, name in sorted(_resident_cache.keys())]


def _free(model: Any) -> None:
    """Best-effort release: call a close-ish method, drop the ref, run GC."""
    for method_name in ("close", "release", "unload"):
        method = getattr(model, method_name, None)
        if callable(method):
            try:
                method()
            except Exception:  # noqa: BLE001 - freeing must never raise
                logger.warning("Error releasing model via %s()", method_name,
                               exc_info=True)
            break
    del model
    gc.collect()
