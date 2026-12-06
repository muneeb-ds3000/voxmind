"""Tier selection, hardware-ceiling gating, slowness warnings, and persistence.

On first run the user is shown all four tiers (A, B, C, D):
* Tiers at or below ``recommended_tier`` run efficiently.
* Tiers above ``recommended_tier`` but within ``max_allowed_tier`` are allowed
  with an explicit slowness warning (plus an adaptive reduced ``num_ctx``).
* Tiers above ``max_allowed_tier`` are blocked (would instantly OOM/thrash).

Legacy ``provisioning_state.json`` files (without ``schema_version >= 2``) that
stored ``selected_tier: "C"`` (previously the no-LLM tier) migrate seamlessly to
``Tier.D`` so existing lightweight-tier users are not unexpectedly switched to a
2B model.
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from app.core.config import settings
from app.core.tiers.detection import HardwareSignals, detect_hardware
from app.core.tiers.mapping import (
    max_installable_tier,
    recommend_tier,
    slowness_warning,
)
from app.core.tiers.profile import compute_runtime_profile
from app.core.tiers.tier import (
    OFFERABLE_TIERS,
    Tier,
    reset_tier_cache,
    tier_rank,
)

logger = logging.getLogger(__name__)

_OFFERABLE: tuple[Tier, ...] = OFFERABLE_TIERS

_MODEL_LABEL: dict[Tier, str] = {
    Tier.A: "Gemma 4 12B",
    Tier.B: "Qwen 3.5 4B",
    Tier.C: "Qwen 3.5 2B (Q4)",
    Tier.D: "Extractive (no LLM)",
}

_MIN_SPEC_LABEL: dict[Tier, str] = {
    Tier.A: "16 GB+ RAM & 12 GB+ GPU",
    Tier.B: "12 GB+ CPU or 6 GB+ GPU",
    Tier.C: "8 GB RAM or 4 GB+ GPU",
    Tier.D: "4 GB+ RAM",
}

_STATE_FILENAME = "provisioning_state.json"
_CURRENT_SCHEMA_VERSION = 2


class SelectionNotAllowedError(ValueError):
    """Raised when a chosen tier exceeds the hardware memory floor."""


class WarningAcknowledgmentRequiredError(SelectionNotAllowedError):
    """Raised when choosing a warned tier above recommended without explicit confirmation."""


@dataclass(frozen=True)
class TierOption:
    """One selectable tier as shown on the setup screen."""

    tier: Tier
    allowed: bool
    recommended: bool
    total_download_mb: int
    reason: str | None = None       # why it is blocked (None when allowed)
    warning: str | None = None      # slowness warning when allowed > recommended
    model_label: str = ""
    effective_num_ctx: int | None = None
    profile_mode: str = ""


def _rank(tier: Tier) -> int:
    return tier_rank(tier)


def detected_tier() -> Tier:
    """The recommended efficient tier for this machine."""
    return recommend_tier(detect_hardware())[0]


def hardware_ceiling() -> Tier:
    """The maximum tier physically installable on this machine."""
    return max_installable_tier(detect_hardware())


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
        f"Requires at least {_MIN_SPEC_LABEL[tier]}; this system's memory "
        f"ceiling is Tier {ceiling.value}. This model cannot fit reliably here."
    )


def tier_options(
    ceiling: Tier | None = None,
    *,
    recommended: Tier | None = None,
    signals: HardwareSignals | None = None,
) -> list[TierOption]:
    """All four tiers with allowed/blocked, recommendation, warning, and profile info."""
    if signals is None and ceiling is None and recommended is None:
        signals = detect_hardware()

    if signals is not None:
        rec = recommended or recommend_tier(signals)[0]
        max_allowed = ceiling or max_installable_tier(signals)
    else:
        max_allowed = ceiling or Tier.D
        rec = recommended or max_allowed

    options: list[TierOption] = []
    for tier in _OFFERABLE:
        allowed = is_installable(tier, max_allowed)
        prof = compute_runtime_profile(signals, tier) if signals is not None else None
        warn = (
            slowness_warning(
                tier,
                rec,
                signals,
                usable_gpu=signals.usable_gpu,
                num_ctx=(prof.num_ctx if prof else None) or None,
            )
            if (allowed and signals is not None)
            else None
        )
        options.append(
            TierOption(
                tier=tier,
                allowed=allowed,
                recommended=(tier is rec),
                total_download_mb=_total_mb(tier),
                reason=None if allowed else _blocked_reason(tier, max_allowed),
                warning=warn,
                model_label=_MODEL_LABEL.get(tier, ""),
                effective_num_ctx=(prof.num_ctx if prof and prof.num_ctx > 0 else None),
                profile_mode=(prof.mode_label if prof else ""),
            )
        )
    return options


def _total_mb(tier: Tier) -> int:
    # Imported lazily to avoid a manifest->selection cycle at module load.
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
    """The persisted install tier as a ``Tier``, or ``None`` (never raises).

    Migrates legacy v1 ``"C"`` (previously the no-LLM tier) to ``Tier.D``.
    """
    record = get_selection()
    if not record:
        return None
    raw = record.get("selected_tier")
    if not raw:
        return None
    try:
        schema_version = int(record.get("schema_version") or 1)
    except (TypeError, ValueError):
        schema_version = 1
    if schema_version < _CURRENT_SCHEMA_VERSION and raw == "C":
        return Tier.D
    try:
        return Tier(raw)
    except ValueError:
        return None


def get_selected_tier_value() -> str | None:
    """The persisted tier's string value, for ``get_active_tier()``'s override
    channel. ``None`` when nothing is selected (-> pure auto-detection)."""
    tier = get_selected_tier()
    return tier.value if tier is not None else None


def set_selected_tier(
    tier: Tier,
    ceiling: Tier | None = None,
    *,
    signals: HardwareSignals | None = None,
    acknowledge_warning: bool = False,
) -> dict:
    """Persist the chosen install tier after validating against floor and warning ack."""
    if ceiling is None:
        signals = signals or detect_hardware()
        max_allowed = max_installable_tier(signals)
        recommended = recommend_tier(signals)[0]
    else:
        max_allowed = ceiling
        recommended = recommend_tier(signals)[0] if signals is not None else ceiling

    if not is_installable(tier, max_allowed):
        raise SelectionNotAllowedError(_blocked_reason(tier, max_allowed))

    warn = (
        slowness_warning(
            tier,
            recommended,
            signals,
            usable_gpu=signals.usable_gpu,
        )
        if signals is not None
        else None
    )
    if warn and not acknowledge_warning:
        raise WarningAcknowledgmentRequiredError(
            "This tier exceeds the recommended tier for your hardware. "
            "Set acknowledge_warning=true to confirm."
        )

    record = {
        "schema_version": _CURRENT_SCHEMA_VERSION,
        "selected_tier": tier.value,
        "detected_tier": recommended.value,
        "max_allowed_tier": max_allowed.value,
        "warning_acknowledged": bool(warn and acknowledge_warning),
        "selected_at": datetime.now(timezone.utc).isoformat(),
    }
    path = _state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(record, indent=2), encoding="utf-8")
    reset_tier_cache()
    logger.info(
        "Install tier selected: %s (recommended=%s, max_allowed=%s)",
        tier.value,
        recommended.value,
        max_allowed.value,
    )
    return record


def clear_selection() -> None:
    """Forget the persisted selection (re-detect / tests). Resets the tier cache."""
    _state_path().unlink(missing_ok=True)
    reset_tier_cache()
