"""Hardware tier detection and mapping (Impl. Ref. §6, §7).

This subpackage is **reusable, not image-specific**: the Image Understanding
module builds it first (it is the first model-consuming module), but Text
Understanding (Gemma for Summarize/Explain) and Audio (TTS loading) import the
same code to decide which models a machine can run.

Public surface:

* ``Tier`` — the A/B/C/BELOW_MIN enum.
* ``HardwareSignals`` / ``detect_hardware()`` — probe RAM, GPU/VRAM, CPU, AVX2,
  disk using only lightweight libraries (no ``torch``).
* ``TierDecision`` / ``map_to_tier()`` — apply the §6.5 thresholds + flags.
* ``get_active_tier()`` — cached decision for the running machine (§7.4), with
  ``TIER_OVERRIDE`` taking precedence (§7.2).
"""

from __future__ import annotations

from app.core.tiers.detection import HardwareSignals, detect_hardware
from app.core.tiers.mapping import TierDecision, map_to_tier
from app.core.tiers.tier import Tier, get_active_tier, reset_tier_cache

__all__ = [
    "Tier",
    "HardwareSignals",
    "detect_hardware",
    "TierDecision",
    "map_to_tier",
    "get_active_tier",
    "reset_tier_cache",
]
