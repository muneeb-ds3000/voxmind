"""The ``Tier`` enum and the cached ``get_active_tier()`` accessor.

``Tier`` is a plain ``str`` enum so the value can be logged, returned over the
API, and compared to a config override without conversion.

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
    """Hardware capability tier. RAM is the primary gate (§6.5)."""

    A = "A"          # 16 GB+ — high-end, full experience
    B = "B"          # 8 GB   — mid-range, recommended default
    C = "C"          # 4 GB   — low-end, functional
    BELOW_MIN = "BELOW_MIN"  # < 4 GB — below minimum requirements (§6.7)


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
        # hatch), then the first-run install selection persisted by the setup flow
        # (already capped at the hardware ceiling when it was written, so it can
        # never exceed what the machine supports), then pure auto-detection.
        override = settings.TIER_OVERRIDE
        if not override:
            from app.services.provisioning.selection import get_selected_tier_value

            override = get_selected_tier_value()

        # GPU_OVERRIDE is a pure dev/test modifier (§6.3) — it forces the
        # usable-GPU flag (e.g. to exercise Tier A's CPU-only Kokoro fallback on a
        # GPU machine) without touching the tier the RAM decides.
        _cached_decision = map_to_tier(
            detect_hardware(),
            override=override,
            gpu_override=settings.GPU_OVERRIDE,
        )
    return _cached_decision


def reset_tier_cache() -> None:
    """Drop the cached decision so the next ``get_active_tier()`` re-detects.

    Used by tests (after changing the override or faking signals) and available
    for a future 're-detect on hardware change' flow (§7.4).
    """
    global _cached_decision
    _cached_decision = None
