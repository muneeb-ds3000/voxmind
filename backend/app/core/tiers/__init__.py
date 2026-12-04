"""Hardware tier detection, adaptive runtime profiles, and mapping."""

from __future__ import annotations

from app.core.tiers.detection import HardwareSignals, detect_hardware
from app.core.tiers.mapping import (
    TierDecision,
    map_to_tier,
    max_installable_tier,
    recommend_tier,
    slowness_warning,
)
from app.core.tiers.profile import RuntimeProfile, compute_runtime_profile, get_active_profile
from app.core.tiers.tier import (
    LLM_TIERS,
    NON_LLM_TIERS,
    OFFERABLE_TIERS,
    Tier,
    get_active_tier,
    has_llm,
    reset_tier_cache,
    tier_rank,
)

__all__ = [
    "Tier",
    "LLM_TIERS",
    "NON_LLM_TIERS",
    "OFFERABLE_TIERS",
    "has_llm",
    "tier_rank",
    "HardwareSignals",
    "detect_hardware",
    "TierDecision",
    "map_to_tier",
    "recommend_tier",
    "max_installable_tier",
    "slowness_warning",
    "get_active_tier",
    "reset_tier_cache",
    "RuntimeProfile",
    "compute_runtime_profile",
    "get_active_profile",
]
