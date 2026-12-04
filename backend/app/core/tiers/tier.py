"""The ``Tier`` enum and the cached ``get_active_tier()`` accessor.

``Tier`` is a plain ``str`` enum so the value can be logged, returned over the
API, and compared to a config override without conversion.

Tier meanings (4-tier adaptive system):
* ``A``         — High-end (Gemma 4 12B, full multimodal + VLM OCR fallback)
* ``B``         — Mid-range (Qwen 3.5 4B, balanced multimodal + Study AI)
* ``C``         — Compact AI (Qwen 3.5 2B Q4, compact multimodal + Study AI)
* ``D``         — Lightweight (No LLM; RapidOCR + sumy extractive + Kokoro + Whisper)
* ``BELOW_MIN`` — Under 4 GB RAM (below minimum floor)

``get_active_tier()`` runs detection + mapping **once** and caches the result
(§7.4) so hardware isn't re-probed on every request. ``TIER_OVERRIDE`` wins when
set (§7.2). Tests reset the cache with ``reset_tier_cache()`` after monkeypatching
the override or the detected signals.
"""

from __future__ import annotations

import enum
from typing import TYPE_CHECKING

if TYPE_CHECKING:  # pragma: no cover - typing only
    from app.core.tiers.mapping import TierDecision


class Tier(str, enum.Enum):
    """Hardware capability tier."""

    A = "A"                  # 12–16 GB+ VRAM / Apple 24 GB+ — Gemma 4 12B
    B = "B"                  # 6–8 GB+ VRAM or 12–16 GB+ quad-core CPU — Qwen 3.5 4B
    C = "C"                  # 4 GB VRAM or 8 GB quad-core CPU — Qwen 3.5 2B (Q4)
    D = "D"                  # 4 GB+ / low-core CPU — sumy extractive (no LLM)
    BELOW_MIN = "BELOW_MIN"  # < 4 GB RAM — below minimum requirements (§6.7)


LLM_TIERS: frozenset[Tier] = frozenset({Tier.A, Tier.B, Tier.C})
NON_LLM_TIERS: frozenset[Tier] = frozenset({Tier.D, Tier.BELOW_MIN})
OFFERABLE_TIERS: tuple[Tier, ...] = (Tier.A, Tier.B, Tier.C, Tier.D)

_TIER_RANK: dict[Tier, int] = {
    Tier.A: 4,
    Tier.B: 3,
    Tier.C: 2,
    Tier.D: 1,
    Tier.BELOW_MIN: 0,
}


def has_llm(tier: Tier) -> bool:
    """True on tiers that run a local instruction-following LLM/VLM (A, B, C)."""
    return tier in LLM_TIERS


def tier_rank(tier: Tier) -> int:
    """Capability rank (higher = heavier). ``BELOW_MIN`` = 0, ``A`` = 4."""
    return _TIER_RANK.get(tier, 0)


# Process-wide cache of the active decision. Populated on first access.
_cached_decision: "TierDecision | None" = None


def get_active_tier() -> "TierDecision":
    """Detected (or overridden) tier for this machine, cached after first call.

    Reads ``settings.TIER_OVERRIDE`` at detection time so a forced tier wins over
    auto-detection. The heavy imports are done lazily here to keep this module
    free of import cycles (``mapping`` imports ``Tier`` from here).
    """
    global _cached_decision
    if _cached_decision is None:
        from app.core.config import settings
        from app.core.tiers.detection import detect_hardware
        from app.core.tiers.mapping import map_to_tier

        # Precedence (§7.2): an explicit TIER_OVERRIDE env var wins (dev/test escape
        # hatch), then the first-run install selection persisted by the setup flow,
        # then pure auto-detection.
        override = settings.TIER_OVERRIDE
        if not override:
            from app.services.provisioning.selection import get_selected_tier_value

            override = get_selected_tier_value()

        _cached_decision = map_to_tier(
            detect_hardware(),
            override=override,
            gpu_override=settings.GPU_OVERRIDE,
        )
    return _cached_decision


def reset_tier_cache() -> None:
    """Drop the cached decision so the next ``get_active_tier()`` re-detects."""
    global _cached_decision
    _cached_decision = None
