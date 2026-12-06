"""Map hardware signals to a tier, hard install floor, and slowness warnings.

Separates two distinct questions:
1. ``recommend_tier(signals)`` — which tier runs *efficiently* on this hardware
   (avoiding 5–10+ minute CPU prefill walls and SSD swap thrashing)?
2. ``max_installable_tier(signals)`` — which tiers physically fit in memory so a
   user may optionally pick a heavier tier with a clear slowness warning?
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

from app.core.tiers.detection import HardwareSignals
from app.core.tiers.tier import Tier, has_llm, tier_rank

logger = logging.getLogger(__name__)

_GIB = 1024**3

# RAM thresholds (bytes), with headroom for OS / hardware reservation.
RAM_32G_MIN = int(30.5 * _GIB)
RAM_24G_MIN = int(23.0 * _GIB)
RAM_16G_MIN = int(15.0 * _GIB)
RAM_12G_MIN = int(11.5 * _GIB)
RAM_8G_MIN = int(7.0 * _GIB)
RAM_4G_MIN = int(3.5 * _GIB)

# Backwards-compatible aliases
TIER_A_MIN_RAM = RAM_16G_MIN
TIER_B_MIN_RAM = RAM_8G_MIN
TIER_C_MIN_RAM = RAM_8G_MIN
TIER_D_MIN_RAM = RAM_4G_MIN

# Discrete GPU VRAM thresholds (DXGI reports ~0.2-0.3 GiB below nominal card RAM).
VRAM_16G_MIN = int(15.0 * _GIB)
VRAM_12G_MIN = int(11.0 * _GIB)
VRAM_8G_MIN = int(7.2 * _GIB)
VRAM_6G_MIN = int(5.3 * _GIB)
VRAM_4G_MIN = int(3.4 * _GIB)

_CPU_LIMITED_CORE_THRESHOLD = 6
_MIN_EFFICIENT_CPU_CORES = 4


@dataclass
class TierDecision:
    """The active tier plus recommendation metadata, modifier flags, and signals."""

    tier: Tier
    usable_gpu: bool
    is_apple_silicon: bool
    cpu_limited: bool
    overridden: bool
    signals: HardwareSignals
    recommended_tier: Tier = Tier.D
    max_allowed_tier: Tier = Tier.D
    recommendation_reason: str = ""
    warning: str | None = None


def _effective_cores(signals: HardwareSignals) -> int | None:
    return signals.cpu_cores_physical or signals.cpu_cores_logical


def _effective_vram(signals: HardwareSignals, usable_gpu: bool) -> int:
    if not usable_gpu or signals.is_apple_silicon:
        return 0
    return int(signals.vram_bytes or 0)


def recommend_tier(
    signals: HardwareSignals,
    *,
    usable_gpu: bool | None = None,
) -> tuple[Tier, str]:
    """Return ``(recommended_tier, human_reason)`` for fast, efficient execution."""
    ram = int(signals.ram_bytes or 0)
    if ram < RAM_4G_MIN:
        return (
            Tier.BELOW_MIN,
            "Under 4 GB system RAM (below VoxMind's minimum requirement).",
        )

    gpu_ok = signals.usable_gpu if usable_gpu is None else usable_gpu
    vram = _effective_vram(signals, gpu_ok)
    cores = _effective_cores(signals)
    has_quad = cores is not None and cores >= _MIN_EFFICIENT_CPU_CORES
    ram_label = f"{signals.ram_gb:.1f} GB RAM"

    gpu_tier = Tier.D
    gpu_reason = ""
    if gpu_ok and signals.is_apple_silicon:
        if ram >= RAM_24G_MIN:
            gpu_tier = Tier.A
            gpu_reason = f"Apple Silicon unified memory ({ram_label}) fits Gemma 4 12B cleanly."
        elif ram >= RAM_16G_MIN:
            gpu_tier = Tier.B
            gpu_reason = f"Apple Silicon unified memory ({ram_label}) fits Qwen 3.5 4B smoothly."
        elif ram >= RAM_8G_MIN:
            gpu_tier = Tier.C
            gpu_reason = f"Apple Silicon ({ram_label}) runs compact Qwen 3.5 2B efficiently."
    elif gpu_ok:
        vram_label = f"{signals.vram_gb:.1f} GB VRAM" if signals.vram_gb else "dedicated VRAM"
        gpu_label = signals.gpu_name or "Discrete GPU"
        if vram >= VRAM_12G_MIN and ram >= RAM_16G_MIN:
            gpu_tier = Tier.A
            gpu_reason = f"{gpu_label} ({vram_label}) and {ram_label} support Gemma 4 12B on GPU."
        elif vram >= VRAM_6G_MIN and ram >= RAM_8G_MIN:
            gpu_tier = Tier.B
            gpu_reason = f"{gpu_label} ({vram_label}) and {ram_label} run Qwen 3.5 4B cleanly on GPU."
        elif vram >= VRAM_4G_MIN and ram >= RAM_8G_MIN:
            gpu_tier = Tier.C
            gpu_reason = f"{gpu_label} ({vram_label}) and {ram_label} run compact Qwen 3.5 2B on GPU."

    cpu_tier = Tier.D
    cpu_reason = ""
    if ram >= RAM_12G_MIN and has_quad and signals.has_avx2:
        cpu_tier = Tier.B
        cpu_reason = (
            f"{ram_label} with {cores} CPU cores (AVX2) and no dedicated GPU "
            "suits Qwen 3.5 4B in CPU-paced mode."
        )
    elif ram >= RAM_8G_MIN and has_quad and signals.has_avx2:
        cpu_tier = Tier.C
        cpu_reason = (
            f"{ram_label} with {cores} CPU cores (AVX2) and no dedicated GPU "
            "fits compact Qwen 3.5 2B without heavy disk swapping."
        )

    if tier_rank(gpu_tier) >= tier_rank(cpu_tier) and gpu_tier is not Tier.D:
        return gpu_tier, gpu_reason
    if cpu_tier is not Tier.D:
        return cpu_tier, cpu_reason

    if ram >= RAM_8G_MIN and not signals.has_avx2:
        return (
            Tier.D,
            f"CPU lacks AVX2 instructions ({ram_label}); extractive Tier D avoids multi-minute LLM stalls.",
        )
    if ram >= RAM_8G_MIN and not has_quad:
        return (
            Tier.D,
            f"Fewer than 4 CPU cores ({cores or 'unknown'}) without a dedicated GPU; Tier D keeps responses fast.",
        )
    return (
        Tier.D,
        f"{ram_label} fits extractive summaries, OCR, and voice narration without LLM memory pressure.",
    )


def max_installable_tier(
    signals: HardwareSignals,
    *,
    usable_gpu: bool | None = None,
) -> Tier:
    """Hard memory ceiling: heaviest tier that can physically load without instant OOM."""
    ram = int(signals.ram_bytes or 0)
    if ram < RAM_4G_MIN:
        return Tier.BELOW_MIN

    gpu_ok = signals.usable_gpu if usable_gpu is None else usable_gpu
    vram = _effective_vram(signals, gpu_ok)

    if ram >= RAM_16G_MIN or (
        gpu_ok and not signals.is_apple_silicon and vram >= VRAM_12G_MIN and ram >= RAM_8G_MIN
    ):
        return Tier.A
    if ram >= RAM_8G_MIN or (
        gpu_ok and not signals.is_apple_silicon and vram >= VRAM_6G_MIN and ram >= RAM_4G_MIN
    ):
        return Tier.B
    if gpu_ok and not signals.is_apple_silicon and vram >= VRAM_4G_MIN and ram >= RAM_4G_MIN:
        return Tier.C
    return Tier.D


def slowness_warning(
    target_tier: Tier,
    recommended_tier: Tier,
    signals: HardwareSignals,
    *,
    usable_gpu: bool,
    num_ctx: int | None = None,
) -> str | None:
    """Return a concrete warning when ``target_tier`` exceeds ``recommended_tier``."""
    if tier_rank(target_tier) <= tier_rank(recommended_tier):
        return None

    cores = _effective_cores(signals)
    vram_gb = signals.vram_gb
    reasons: list[str] = []

    if target_tier is Tier.A:
        if not usable_gpu:
            reasons.append(
                "Gemma 4 12B (~7.4 GB) has no dedicated 12 GB+ GPU on this system; "
                "on 16 GB CPU-only laptops it heavily uses RAM/swap and can take 10–30+ minutes per long document. "
                "Tier B (Qwen 3.5 4B) is strongly recommended."
            )
        elif signals.is_apple_silicon:
            reasons.append(
                f"With {signals.ram_gb:.1f} GB unified memory, Gemma 4 12B leaves tight headroom and may swap."
            )
        else:
            vram_text = f"{vram_gb:.1f} GB VRAM" if vram_gb else "under 12 GB VRAM"
            reasons.append(
                f"Your GPU has {vram_text}, so Gemma 4 12B (~7.5 GB) will partially spill to system RAM and run slower."
            )
    elif target_tier is Tier.B:
        if not usable_gpu and int(signals.ram_bytes or 0) < RAM_12G_MIN:
            reasons.append(
                f"Running Qwen 3.5 4B on {signals.ram_gb:.1f} GB shared RAM without a dedicated GPU leaves tight memory headroom."
            )
        elif not signals.has_avx2 or (cores is not None and cores < _MIN_EFFICIENT_CPU_CORES):
            reasons.append(
                "Your CPU lacks AVX2 or 4+ physical cores, so Qwen 3.5 4B replies will be noticeably slow."
            )
        else:
            reasons.append("Qwen 3.5 4B exceeds your PC's efficient tier and may feel sluggish.")
    elif target_tier is Tier.C:
        if not signals.has_avx2 or (cores is not None and cores < _MIN_EFFICIENT_CPU_CORES):
            reasons.append(
                "Your CPU lacks AVX2 or 4+ physical cores, so even compact Qwen 3.5 2B will generate slowly."
            )
        else:
            reasons.append("Compact Qwen 3.5 2B exceeds your PC's efficient tier and may swap on tight RAM.")

    if num_ctx and num_ctx > 0:
        reasons.append(
            f"VoxMind will tune context to {num_ctx:,} tokens and unload models between stages to reduce swapping."
        )
    return " ".join(reasons)


def map_to_tier(
    signals: HardwareSignals,
    override: str | None = None,
    gpu_override: str | None = None,
) -> TierDecision:
    """Resolve active tier, recommended tier, ceiling, modifier flags, and warning."""
    forced_gpu = _parse_gpu_override(gpu_override)
    usable_gpu = forced_gpu if forced_gpu is not None else signals.usable_gpu
    if forced_gpu is not None and forced_gpu != signals.usable_gpu:
        logger.info(
            "GPU override in effect: detected usable_gpu=%s forced=%s",
            signals.usable_gpu,
            forced_gpu,
        )

    recommended, rec_reason = recommend_tier(signals, usable_gpu=usable_gpu)
    ceiling = max_installable_tier(signals, usable_gpu=usable_gpu)

    forced = _parse_override(override)
    tier = forced if forced is not None else recommended
    if forced is not None and forced is not recommended:
        logger.info(
            "Tier override in effect: recommended=%s active=%s",
            recommended.value,
            forced.value,
        )

    cores = _effective_cores(signals)
    cpu_limited = (
        has_llm(tier)
        and not usable_gpu
        and cores is not None
        and cores < _CPU_LIMITED_CORE_THRESHOLD
    )

    from app.core.tiers.profile import compute_runtime_profile

    prof = compute_runtime_profile(signals, tier, usable_gpu=usable_gpu)
    warning = slowness_warning(
        tier,
        recommended,
        signals,
        usable_gpu=usable_gpu,
        num_ctx=prof.num_ctx or None,
    )

    return TierDecision(
        tier=tier,
        usable_gpu=usable_gpu,
        is_apple_silicon=signals.is_apple_silicon,
        cpu_limited=cpu_limited,
        overridden=(forced is not None and forced is not recommended),
        signals=signals,
        recommended_tier=recommended,
        max_allowed_tier=ceiling,
        recommendation_reason=rec_reason,
        warning=warning,
    )


def ram_tier(ram_bytes: int) -> Tier:
    """Pure RAM ceiling (legacy helper, independent of GPU/CPU modifiers)."""
    return _tier_from_ram(ram_bytes)


def _tier_from_ram(ram_bytes: int) -> Tier:
    if ram_bytes >= RAM_16G_MIN:
        return Tier.A
    if ram_bytes >= RAM_8G_MIN:
        return Tier.B
    if ram_bytes >= RAM_4G_MIN:
        return Tier.D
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
            "Ignoring invalid TIER_OVERRIDE=%r (expected A/B/C/D/BELOW_MIN).",
            override,
        )
        return None


_GPU_TRUE = {"on", "true", "1", "yes"}
_GPU_FALSE = {"off", "false", "0", "no"}


def _parse_gpu_override(override: str | None) -> bool | None:
    """Return ``True``/``False`` for a valid GPU override, else ``None`` (auto)."""
    if not override or not override.strip():
        return None
    key = override.strip().lower()
    if key in _GPU_TRUE:
        return True
    if key in _GPU_FALSE:
        return False
    logger.warning(
        "Ignoring invalid GPU_OVERRIDE=%r (expected on/off).", override
    )
    return None
