"""TTS engine factory — unified Kokoro-82M runtime across all tiers.

``get_tts_engine(tier, gpu_usable)`` instantiates ``KokoroEngine`` cleanly
without importing the heavy TTS runtime until synthesis is called.
"""

from __future__ import annotations

from app.core.config import settings
from app.core.tiers.tier import Tier
from app.services.audio.tts.base import TTSEngine
from app.services.audio.tts.kokoro import KokoroEngine
from app.services.models import registry
from app.services.models.registry import Engine

# Resolved engine enum -> concrete wrapper class.
_ENGINE_CLASSES: dict[Engine, type] = {
    Engine.KOKORO: KokoroEngine,
}


def resolve_kokoro_device(gpu_usable: bool) -> str:
    """Resolve the effective Kokoro execution device ('cpu' or 'cuda')."""
    pref = (settings.KOKORO_DEVICE or "auto").strip().lower()
    if pref == "cpu":
        return "cpu"
    return "cuda" if gpu_usable else "cpu"


def get_tts_engine(
    tier: Tier,
    gpu_usable: bool,
    voice: str | None = None,
    *,
    engine_mode: str | None = None,
) -> TTSEngine:
    """Return the active TTS engine (Kokoro studio default, or Piper Turbo ONNX when opted in)."""
    if (engine_mode or "").strip().lower() == "piper_turbo":
        from app.services.audio.tts import piper_onnx

        if piper_onnx.is_installed():
            return piper_onnx.PiperTurboEngine(voice=voice, device="cpu")
    engine = registry.resolve_tts(tier, gpu_usable).engine
    engine_cls = _ENGINE_CLASSES.get(engine)
    if engine_cls is None:  # pragma: no cover - resolve_tts only yields KOKORO
        raise ValueError(f"No TTS engine wrapper for {engine!r}")
    return engine_cls(voice=voice, device=resolve_kokoro_device(gpu_usable))
