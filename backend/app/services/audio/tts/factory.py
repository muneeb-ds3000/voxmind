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


def get_tts_engine(tier: Tier, gpu_usable: bool) -> TTSEngine:
    """Return the tier-appropriate TTS engine (see the module docstring)."""
    engine = registry.resolve_tts(tier, gpu_usable).engine
    engine_cls = _ENGINE_CLASSES.get(engine)
    if engine_cls is None:  # pragma: no cover - resolve_tts only yields the three
        raise ValueError(f"No TTS engine wrapper for {engine!r}")
    return engine_cls()
