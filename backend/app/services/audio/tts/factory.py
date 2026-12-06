"""TTS engine factory — the §8.6 selection/fallback table.

``get_tts_engine(tier, gpu_usable)`` returns the right engine for a machine:

    Tier A + usable GPU  -> Chatterbox   (premium, GPU-bound)
    Tier A + no GPU      -> Kokoro       (the CPU-only Tier A fallback)
    Tier B               -> Kokoro
    Tier C / BELOW_MIN   -> Piper

The matrix itself lives once in ``registry.resolve_tts`` (the single source of
truth, alongside OCR/text); this factory only maps the resolved ``Engine`` to its
wrapper class and instantiates it. Instantiation is cheap — engines load their
heavy model lazily on first ``synthesize`` — so this is safe to call freely and
returns without importing any TTS package.
"""

from __future__ import annotations

from app.core.config import settings
from app.core.tiers.tier import Tier
from app.services.audio.tts.base import TTSEngine
from app.services.audio.tts.chatterbox import ChatterboxEngine
from app.services.audio.tts.kokoro import KokoroEngine
from app.services.audio.tts.piper import PiperEngine
from app.services.models import registry
from app.services.models.registry import Engine

# Resolved engine enum -> concrete wrapper class.
_ENGINE_CLASSES: dict[Engine, type] = {
    Engine.PIPER: PiperEngine,
    Engine.KOKORO: KokoroEngine,
    Engine.CHATTERBOX: ChatterboxEngine,
}


def resolve_kokoro_device(gpu_usable: bool) -> str:
    """Resolve the effective Kokoro execution device ('cpu' or 'cuda')."""
    pref = (settings.KOKORO_DEVICE or "auto").strip().lower()
    if pref == "cpu":
        return "cpu"
    return "cuda" if gpu_usable else "cpu"


def get_tts_engine(
    tier: Tier, gpu_usable: bool, voice: str | None = None
) -> TTSEngine:
    """Return the tier-appropriate TTS engine (see the module docstring).

    ``voice`` is the listener's saved preference. It is only meaningful to
    Kokoro — Piper's voice is baked into its .onnx file and Chatterbox clones
    from a reference clip — so it is passed only to the engine that understands
    it rather than forced into a shared constructor signature.
    """
    engine = registry.resolve_tts(tier, gpu_usable).engine
    engine_cls = _ENGINE_CLASSES.get(engine)
    if engine_cls is None:  # pragma: no cover - resolve_tts only yields the three
        raise ValueError(f"No TTS engine wrapper for {engine!r}")
    if engine is Engine.KOKORO:
        return engine_cls(voice=voice, device=resolve_kokoro_device(gpu_usable))
    return engine_cls()
