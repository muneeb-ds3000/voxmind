"""Tests for the reusable tier-detection subsystem (Phase 1, core/tiers).

Unit tests feed synthetic ``HardwareSignals`` into ``map_to_tier`` so they are
deterministic and need no real hardware probing or model libraries. A single
smoke test exercises the real ``detect_hardware()`` (it must never raise), and
``get_active_tier`` is checked for override precedence and caching.
"""

from __future__ import annotations

import pytest

from app.core.config import settings
from app.core.tiers import (
    HardwareSignals,
    Tier,
    detect_hardware,
    get_active_tier,
    map_to_tier,
    reset_tier_cache,
)

_GIB = 1024**3


def _signals(
    *,
    ram_gb: float,
    cores: int | None = 8,
    usable_gpu: bool = False,
    apple: bool = False,
) -> HardwareSignals:
    return HardwareSignals(
        ram_bytes=int(ram_gb * _GIB),
        cpu_cores_physical=cores,
        cpu_cores_logical=cores,
        has_avx2=True,
        usable_gpu=usable_gpu,
        is_apple_silicon=apple,
    )


@pytest.fixture(autouse=True)
def _clear_tier_cache():
    """Isolate the process-wide tier cache between tests."""
    reset_tier_cache()
    yield
    reset_tier_cache()


# --------------------------------------------------------------------------- #
# RAM is the primary gate (§6.5)
# --------------------------------------------------------------------------- #
def test_ram_16gb_maps_to_tier_a():
    assert map_to_tier(_signals(ram_gb=16)).tier is Tier.A


def test_ram_8gb_maps_to_tier_b():
    assert map_to_tier(_signals(ram_gb=8)).tier is Tier.B


def test_ram_4gb_maps_to_tier_c():
    assert map_to_tier(_signals(ram_gb=4)).tier is Tier.C


def test_ram_3gb_below_minimum():
    assert map_to_tier(_signals(ram_gb=3)).tier is Tier.BELOW_MIN


def test_real_16gb_machine_reports_slightly_under_still_tier_a():
    # A "16 GB" machine reads ~15.9 GiB after hardware reservation.
    assert map_to_tier(_signals(ram_gb=15.9)).tier is Tier.A


# --------------------------------------------------------------------------- #
# CPU-limited flag (§6.8): Tier A, CPU-only, few cores
# --------------------------------------------------------------------------- #
def test_four_core_16gb_is_tier_a_but_cpu_limited():
    decision = map_to_tier(_signals(ram_gb=16, cores=4, usable_gpu=False))
    assert decision.tier is Tier.A
    assert decision.cpu_limited is True


def test_six_core_16gb_is_tier_a_not_cpu_limited():
    # 6 cores is solidly Tier A, not borderline (§6.8).
    decision = map_to_tier(_signals(ram_gb=16, cores=6, usable_gpu=False))
    assert decision.tier is Tier.A
    assert decision.cpu_limited is False


def test_four_core_16gb_with_gpu_not_cpu_limited():
    # With a usable GPU, inference rides the GPU — core count is irrelevant.
    decision = map_to_tier(_signals(ram_gb=16, cores=4, usable_gpu=True))
    assert decision.tier is Tier.A
    assert decision.cpu_limited is False


def test_cpu_limited_only_applies_to_tier_a():
    # A 4-core 8 GB machine is Tier B; the CPU-limited flag is a Tier-A concept.
    assert map_to_tier(_signals(ram_gb=8, cores=4)).cpu_limited is False


# --------------------------------------------------------------------------- #
# GPU flags pass through (§6.3)
# --------------------------------------------------------------------------- #
def test_integrated_gpu_is_not_a_usable_gpu():
    # Integrated graphics are represented as usable_gpu=False by detection;
    # the decision must carry that through (falls to the CPU-only path).
    assert map_to_tier(_signals(ram_gb=16, usable_gpu=False)).usable_gpu is False


def test_apple_silicon_flags_pass_through():
    decision = map_to_tier(_signals(ram_gb=16, apple=True, usable_gpu=True))
    assert decision.is_apple_silicon is True
    assert decision.usable_gpu is True


# --------------------------------------------------------------------------- #
# Manual override (§7.2)
# --------------------------------------------------------------------------- #
def test_override_forces_tier_over_detection():
    # A 4 GB machine would detect as Tier C; the override forces Tier A.
    decision = map_to_tier(_signals(ram_gb=4), override="A")
    assert decision.tier is Tier.A
    assert decision.overridden is True


def test_override_is_case_insensitive():
    assert map_to_tier(_signals(ram_gb=16), override="c").tier is Tier.C


def test_invalid_override_falls_back_to_detection():
    decision = map_to_tier(_signals(ram_gb=8), override="ZZZ")
    assert decision.tier is Tier.B
    assert decision.overridden is False


def test_blank_override_is_ignored():
    assert map_to_tier(_signals(ram_gb=16), override="").overridden is False


# --------------------------------------------------------------------------- #
# GPU override (§6.3 modifier) — dev/test escape hatch, never a tier gate
# --------------------------------------------------------------------------- #
def test_gpu_override_off_forces_cpu_path_on_a_gpu_machine():
    # A GPU machine (usable_gpu=True) forced onto the CPU-only path.
    decision = map_to_tier(_signals(ram_gb=16, usable_gpu=True), gpu_override="off")
    assert decision.usable_gpu is False
    # Tier is unchanged — RAM alone decides it (the modifier is not a gate).
    assert decision.tier is Tier.A


def test_gpu_override_on_forces_gpu_flag():
    assert (
        map_to_tier(_signals(ram_gb=16, usable_gpu=False), gpu_override="on").usable_gpu
        is True
    )


def test_gpu_override_off_flips_cpu_limited_flag():
    # 4-core GPU machine: not cpu_limited normally, but forced CPU-only it becomes so.
    forced = map_to_tier(
        _signals(ram_gb=16, cores=4, usable_gpu=True), gpu_override="off"
    )
    assert forced.cpu_limited is True


def test_invalid_gpu_override_is_ignored():
    # Unrecognized value falls back to the probed signal, never raises.
    assert (
        map_to_tier(_signals(ram_gb=16, usable_gpu=True), gpu_override="maybe").usable_gpu
        is True
    )


def test_get_active_tier_respects_gpu_override(monkeypatch):
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "A")
    monkeypatch.setattr(settings, "GPU_OVERRIDE", "off")
    reset_tier_cache()
    decision = get_active_tier()
    assert decision.tier is Tier.A
    assert decision.usable_gpu is False


# --------------------------------------------------------------------------- #
# get_active_tier(): override precedence + caching (§7.4)
# --------------------------------------------------------------------------- #
def test_get_active_tier_respects_override(monkeypatch):
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "C")
    reset_tier_cache()
    assert get_active_tier().tier is Tier.C


def test_get_active_tier_is_cached(monkeypatch):
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "B")
    reset_tier_cache()
    first = get_active_tier()
    # Changing the override without clearing the cache must NOT re-detect.
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "A")
    second = get_active_tier()
    assert first is second
    assert second.tier is Tier.B
    # After an explicit reset it re-detects and picks up the new override.
    reset_tier_cache()
    assert get_active_tier().tier is Tier.A


# --------------------------------------------------------------------------- #
# Real detection smoke test — must never raise, even with libs missing
# --------------------------------------------------------------------------- #
def test_detect_hardware_runs_and_returns_signals():
    signals = detect_hardware()
    assert isinstance(signals, HardwareSignals)
    assert signals.ram_bytes >= 0
    assert isinstance(signals.usable_gpu, bool)
