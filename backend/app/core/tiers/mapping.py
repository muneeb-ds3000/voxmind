"""Map hardware signals to a tier (Impl. Ref. §6.5, §6.8, §7.2).

RAM is the **primary** gate: a model larger than free RAM physically cannot
load, so RAM alone decides A / B / C / BELOW_MIN. GPU and CPU are *modifiers* —
they set flags that tune speed and model-variant choice but never move a machine
out of its RAM tier.

Real machines report slightly less than their nominal RAM (a "16 GB" laptop
reads ~15.9 GiB after hardware reservation), so the thresholds sit a little below
each nominal figure. This is an implementation decision: §6.5 gives the nominal
figures (16 / 8 / 4 GB); the tolerance below keeps real hardware on the right
tier without changing the documented numbers.

Flags returned (§6.5, §6.8):
* ``usable_gpu``       — discrete NVIDIA / Apple Silicon present (speed & concurrency).
* ``is_apple_silicon`` — unified-memory case, treated as its own high-bandwidth path.
* ``cpu_limited``      — a Tier-A machine with few physical cores on the CPU-only
                         path; prefer the lighter model variant within Tier A.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

from app.core.tiers.detection import HardwareSignals
from app.core.tiers.tier import Tier

logger = logging.getLogger(__name__)

_GIB = 1024**3

# RAM thresholds (bytes). Nominal 16 / 8 / 4 GB with headroom for hardware
# reservation (see module docstring).
TIER_A_MIN_RAM = int(15 * _GIB)
TIER_B_MIN_RAM = int(7 * _GIB)
TIER_C_MIN_RAM = int(3.5 * _GIB)

# A Tier-A machine with fewer than this many physical cores on the CPU-only path
# is flagged CPU-limited (§6.8: 6 cores is solidly Tier A; 4 is CPU-limited).
_CPU_LIMITED_CORE_THRESHOLD = 6


@dataclass
class TierDecision:
    """The chosen tier plus the modifier flags and the signals it was based on."""

    tier: Tier
    usable_gpu: bool
    is_apple_silicon: bool
    cpu_limited: bool
    overridden: bool
    signals: HardwareSignals


def map_to_tier(
    signals: HardwareSignals, override: str | None = None
) -> TierDecision:
    """Apply the §6.5 thresholds to ``signals``; ``override`` wins when valid."""
    detected = _tier_from_ram(signals.ram_bytes)

    forced = _parse_override(override)
    tier = forced if forced is not None else detected
    if forced is not None and forced is not detected:
        logger.info(
            "Tier override in effect: detected=%s forced=%s", detected, forced
        )

    cores = signals.cpu_cores_physical or signals.cpu_cores_logical
    cpu_limited = (
        tier is Tier.A
        and not signals.usable_gpu
        and cores is not None
        and cores < _CPU_LIMITED_CORE_THRESHOLD
    )

    return TierDecision(
        tier=tier,
        usable_gpu=signals.usable_gpu,
        is_apple_silicon=signals.is_apple_silicon,
        cpu_limited=cpu_limited,
        overridden=forced is not None,
        signals=signals,
    )


def ram_tier(ram_bytes: int) -> Tier:
    """Public: the RAM-gated hardware tier for a byte count (§6.5).

    This is the true hardware **ceiling**, independent of any override or the
    persisted install selection — the provisioning layer uses it to decide which
    tiers a machine may install (its own tier and every lighter one)."""
    return _tier_from_ram(ram_bytes)


def _tier_from_ram(ram_bytes: int) -> Tier:
    if ram_bytes >= TIER_A_MIN_RAM:
        return Tier.A
    if ram_bytes >= TIER_B_MIN_RAM:
        return Tier.B
    if ram_bytes >= TIER_C_MIN_RAM:
        return Tier.C
    return Tier.BELOW_MIN


def _parse_override(override: str | None) -> Tier | None:
    """Return a ``Tier`` for a valid override string, else ``None`` (auto-detect)."""
    if not override or not override.strip():
        return None
    key = override.strip().upper()
    try:
        return Tier(key)
    except ValueError:
        logger.warning(
            "Ignoring invalid TIER_OVERRIDE=%r (expected A/B/C/BELOW_MIN).",
            override,
        )
        return None
