"""Tier selection + gating (Impl. Ref. §7.2, refined) and its persistence.

The refinement locked in this project: on first run the user is shown all three
tiers and may install their **detected tier or any lighter one** — a Tier A
machine can deliberately install the lighter Tier B/C stack (smaller download)
and upgrade later. Tiers **heavier** than the hardware supports are shown but
**blocked**, because a model larger than RAM physically cannot load (this tightens
§7.2's "an advanced user may force a heavier tier": heavier-than-hardware is
disallowed for install).

The chosen install tier is persisted in a small JSON state file under
``MODELS_DIR`` (gitignored). It becomes the effective runtime tier via
``get_active_tier()`` — capped at the hardware ceiling here at write time, so the
value read back is always safe. An explicit ``TIER_OVERRIDE`` env var still wins
(the dev/test escape hatch); the persisted selection fills in below it.
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from app.core.config import settings
from app.core.tiers.detection import detect_hardware
from app.core.tiers.mapping import ram_tier
from app.core.tiers.tier import Tier, reset_tier_cache

logger = logging.getLogger(__name__)

# The three real, installable tiers, heaviest → lightest. BELOW_MIN is never an
# install target (§6.7). The list index doubles as a capability rank.
_OFFERABLE: tuple[Tier, ...] = (Tier.A, Tier.B, Tier.C)

_RAM_LABEL = {Tier.A: "16 GB+ RAM", Tier.B: "8 GB RAM", Tier.C: "4 GB RAM"}

_STATE_FILENAME = "provisioning_state.json"


class SelectionNotAllowedError(ValueError):
    """Raised when a chosen tier exceeds the hardware ceiling (heavier-than-supported)."""


@dataclass(frozen=True)
class TierOption:
    """One selectable tier as shown on the first-run screen."""

    tier: Tier
    allowed: bool
    recommended: bool
    total_download_mb: int
    reason: str | None = None  # why it is blocked (None when allowed)


def _rank(tier: Tier) -> int:
    """Capability rank: higher = heavier. BELOW_MIN ranks below every real tier."""
    return len(_OFFERABLE) - _OFFERABLE.index(tier) if tier in _OFFERABLE else 0


def detected_tier() -> Tier:
    """The true hardware ceiling (RAM-gated), independent of any override/selection."""
    return ram_tier(detect_hardware().ram_bytes)


def is_installable(tier: Tier, ceiling: Tier) -> bool:
    """A tier may be installed iff it is a real tier at or below the ceiling."""
    return tier in _OFFERABLE and _rank(tier) <= _rank(ceiling)


def _blocked_reason(tier: Tier, ceiling: Tier) -> str:
    if ceiling not in _OFFERABLE:
        return (
            "This system is below VoxMind's minimum requirement (4 GB RAM); "
            "no tier is guaranteed to run properly."
        )
    return (
        f"Requires a Tier {tier.value} machine ({_RAM_LABEL[tier]}); this system "
        f"is Tier {ceiling.value}. These models would not run properly here."
    )


def tier_options(ceiling: Tier | None = None) -> list[TierOption]:
    """All three tiers with allowed/blocked + reason for this machine (§7.2).

    The detected (ceiling) tier is marked ``recommended`` — the best experience the
    hardware supports; the user may still pick a lighter one for a smaller install.
    """
    if ceiling is None:
        ceiling = detected_tier()
    options: list[TierOption] = []
    for tier in _OFFERABLE:
        allowed = is_installable(tier, ceiling)
        options.append(
            TierOption(
                tier=tier,
                allowed=allowed,
                recommended=(tier is ceiling),
                total_download_mb=_total_mb(tier),
                reason=None if allowed else _blocked_reason(tier, ceiling),
            )
        )
    return options


def _total_mb(tier: Tier) -> int:
    # Imported lazily to avoid a manifest→selection cycle at module load.
    from app.services.provisioning.manifest import total_download_mb

    return total_download_mb(tier)


# --------------------------------------------------------------------------- #
# Persistence of the chosen install tier
# --------------------------------------------------------------------------- #
def _state_path() -> Path:
    return Path(settings.MODELS_DIR) / _STATE_FILENAME


def get_selection() -> dict | None:
    """The raw persisted selection record, or ``None`` if setup hasn't run."""
    path = _state_path()
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        logger.warning("Ignoring unreadable provisioning state at %s", path)
        return None


def get_selected_tier() -> Tier | None:
    """The persisted install tier as a ``Tier``, or ``None`` (never raises)."""
    record = get_selection()
    if not record:
        return None
    try:
        return Tier(record.get("selected_tier"))
    except ValueError:
        return None


def get_selected_tier_value() -> str | None:
    """The persisted tier's string value, for ``get_active_tier()``'s override
    channel. ``None`` when nothing is selected (→ pure auto-detection)."""
    tier = get_selected_tier()
    return tier.value if tier is not None else None


def set_selected_tier(tier: Tier, ceiling: Tier | None = None) -> dict:
    """Persist the chosen install tier after validating it against the ceiling.

    Raises ``SelectionNotAllowedError`` if ``tier`` is heavier than the hardware
    supports. Resets the tier cache so the choice takes effect immediately.
    """
    if ceiling is None:
        ceiling = detected_tier()
    if not is_installable(tier, ceiling):
        raise SelectionNotAllowedError(_blocked_reason(tier, ceiling))

    record = {
        "selected_tier": tier.value,
        "detected_tier": ceiling.value,
        "selected_at": datetime.now(timezone.utc).isoformat(),
    }
    path = _state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(record, indent=2), encoding="utf-8")
    reset_tier_cache()
    logger.info("Install tier selected: %s (ceiling=%s)", tier.value, ceiling.value)
    return record


def clear_selection() -> None:
    """Forget the persisted selection (re-detect / tests). Resets the tier cache."""
    _state_path().unlink(missing_ok=True)
    reset_tier_cache()
