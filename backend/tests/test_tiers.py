"""Tests for hardware detection, 4-tier A/B/C/D mapping, and adaptive RuntimeProfile."""

from __future__ import annotations

import pytest

from app.core.config import settings
from app.core.tiers import (
    HardwareSignals,
    Tier,
    compute_runtime_profile,
    detect_hardware,
    get_active_tier,
    map_to_tier,
    reset_tier_cache,
)
from app.core.tiers.detection import _detect_gpu, _is_integrated_gpu_name

_GIB = 1024**3


def _signals(
    *,
    ram_gb: float,
    cores: int | None = 8,
    has_avx2: bool = True,
    usable_gpu: bool = False,
    vram_gb: float | None = None,
    gpu_name: str | None = None,
    gpu_vendor: str | None = None,
    apple: bool = False,
) -> HardwareSignals:
    return HardwareSignals(
        ram_bytes=int(ram_gb * _GIB),
        cpu_cores_physical=cores,
        cpu_cores_logical=(cores * 2 if cores else None),
        has_avx2=has_avx2,
        usable_gpu=usable_gpu,
        gpu_name=gpu_name,
        gpu_vendor=gpu_vendor,
        vram_bytes=int(vram_gb * _GIB) if vram_gb is not None else None,
        is_apple_silicon=apple,
    )


@pytest.fixture(autouse=True)
def _clear_tier_cache():
    """Isolate the process-wide tier cache between tests."""
    reset_tier_cache()
    yield
    reset_tier_cache()


# --------------------------------------------------------------------------- #
# Real-world hardware recommendation gate
# --------------------------------------------------------------------------- #
def test_16gb_gpu_and_12gb_gpu_recommend_tier_a():
    d16 = map_to_tier(_signals(ram_gb=15.9, cores=6, usable_gpu=True, vram_gb=15.9))
    assert d16.tier is Tier.A
    assert d16.recommended_tier is Tier.A
    assert d16.overridden is False
    assert d16.warning is None

    d12 = map_to_tier(_signals(ram_gb=16, cores=6, usable_gpu=True, vram_gb=11.7))
    assert d12.tier is Tier.A
    assert d12.recommended_tier is Tier.A
    assert d12.warning is None


def test_16gb_cpu_only_laptop_recommends_tier_b_not_a():
    # Intel Core i5-1145G7 (4C/8T, iGPU, 16 GB RAM) must NOT recommend Tier A.
    d = map_to_tier(_signals(ram_gb=15.8, cores=4, has_avx2=True, usable_gpu=False))
    assert d.recommended_tier is Tier.B
    assert d.tier is Tier.B
    assert d.max_allowed_tier is Tier.A
    assert d.cpu_limited is True
    assert d.overridden is False
    assert d.warning is None


def test_8gb_gpu_and_6gb_gpu_recommend_tier_b():
    d8 = map_to_tier(_signals(ram_gb=8, cores=4, usable_gpu=True, vram_gb=7.9))
    assert d8.recommended_tier is Tier.B
    d6 = map_to_tier(_signals(ram_gb=8, cores=4, usable_gpu=True, vram_gb=5.8))
    assert d6.recommended_tier is Tier.B


def test_8gb_cpu_laptop_and_4gb_gpu_recommend_tier_c():
    d_cpu = map_to_tier(_signals(ram_gb=7.9, cores=4, has_avx2=True, usable_gpu=False))
    assert d_cpu.recommended_tier is Tier.C
    assert d_cpu.max_allowed_tier is Tier.B

    d_gpu4 = map_to_tier(_signals(ram_gb=8, cores=4, usable_gpu=True, vram_gb=3.9))
    assert d_gpu4.recommended_tier is Tier.C


def test_weak_cpu_or_4gb_ram_recommends_tier_d_and_under_4gb_below_min():
    assert map_to_tier(_signals(ram_gb=16, cores=2, has_avx2=True, usable_gpu=False)).recommended_tier is Tier.D
    assert map_to_tier(_signals(ram_gb=16, cores=8, has_avx2=False, usable_gpu=False)).recommended_tier is Tier.D
    assert map_to_tier(_signals(ram_gb=4, cores=4, has_avx2=True, usable_gpu=False)).recommended_tier is Tier.D
    assert map_to_tier(_signals(ram_gb=3, cores=4, has_avx2=True, usable_gpu=False)).recommended_tier is Tier.BELOW_MIN


def test_apple_silicon_tiers_and_flags():
    assert map_to_tier(_signals(ram_gb=24, apple=True, usable_gpu=True)).recommended_tier is Tier.A
    d16 = map_to_tier(_signals(ram_gb=16, apple=True, usable_gpu=True))
    assert d16.recommended_tier is Tier.B
    assert d16.is_apple_silicon is True
    assert d16.usable_gpu is True
    assert map_to_tier(_signals(ram_gb=8, apple=True, usable_gpu=True)).recommended_tier is Tier.C


# --------------------------------------------------------------------------- #
# Adaptive RuntimeProfile (fixed num_ctx, chunk size, threads, keep_alive)
# --------------------------------------------------------------------------- #
def test_runtime_profile_adapts_across_devices():
    # 16 GB VRAM Tier A -> full 32K ctx, thinking allowed
    p_a16 = compute_runtime_profile(
        _signals(ram_gb=16, cores=6, usable_gpu=True, vram_gb=15.9),
        Tier.A,
    )
    assert p_a16.num_ctx == 32768
    assert p_a16.chunk_chars == 48000
    assert p_a16.allow_thinking is True
    assert p_a16.strict_sequential is False

    # 12 GB VRAM Tier A -> 16384 with Q8_0 KV, 12288 safe fallback without KV quant
    sig_12 = _signals(ram_gb=16, cores=6, usable_gpu=True, vram_gb=11.7)
    p_a12_q = compute_runtime_profile(sig_12, Tier.A, kv_quantized=True)
    assert p_a12_q.num_ctx == 16384
    assert p_a12_q.allow_thinking is False
    assert p_a12_q.strict_sequential is True

    p_a12_safe = compute_runtime_profile(sig_12, Tier.A, kv_quantized=False)
    assert p_a12_safe.num_ctx == 12288
    assert p_a12_safe.keep_alive == "6m"
    assert "safe fallback" in p_a12_safe.mode_label

    # i5-1145G7 (4C, 16 GB, CPU-only) on Tier B -> 16384 ctx, 12K Explain chunk / 26K Summarize chunk, 4 threads, 6m keep_alive
    sig_i5 = _signals(ram_gb=15.8, cores=4, has_avx2=True, usable_gpu=False)
    p_i5 = compute_runtime_profile(sig_i5, Tier.B)
    assert p_i5.num_ctx == 16384
    assert p_i5.chunk_chars == 12000
    assert p_i5.summarize_chunk_chars == 26000
    assert p_i5.num_thread == 4
    assert p_i5.keep_alive == "6m"
    assert p_i5.strict_sequential is True

    # 12 GB CPU-only on Tier B stays at 8192 ctx / 12K Summarize / 4m keep_alive
    sig_12b = _signals(ram_gb=12.0, cores=4, has_avx2=True, usable_gpu=False)
    p_12b = compute_runtime_profile(sig_12b, Tier.B)
    assert p_12b.num_ctx == 8192
    assert p_12b.summarize_chunk_chars == 12000
    assert p_12b.keep_alive == "4m"

    # Manual override to Tier A on i5-1145G7 -> clamped to 4096 ctx + immediate unload
    p_i5_a = compute_runtime_profile(sig_i5, Tier.A)
    assert p_i5_a.num_ctx == 4096
    assert p_i5_a.keep_alive == "0"

    # 8 GB CPU-only on Tier C -> 4096 ctx + immediate unload
    p_8c = compute_runtime_profile(
        _signals(ram_gb=8, cores=4, has_avx2=True, usable_gpu=False),
        Tier.C,
    )
    assert p_8c.num_ctx == 4096
    assert p_8c.keep_alive == "0"
    assert p_8c.strict_sequential is True


# --------------------------------------------------------------------------- #
# Manual overrides, warnings & GPU modifier
# --------------------------------------------------------------------------- #
def test_override_warns_when_heavier_than_recommended_and_not_overridden_when_matching():
    sig_i5 = _signals(ram_gb=15.8, cores=4, usable_gpu=False)
    # Matching recommended tier keeps overridden=False
    same = map_to_tier(sig_i5, override="B")
    assert same.tier is Tier.B
    assert same.overridden is False
    assert same.warning is None

    # Heavier override sets overridden=True and emits concrete slowness warning
    forced_a = map_to_tier(sig_i5, override="A")
    assert forced_a.tier is Tier.A
    assert forced_a.overridden is True
    assert forced_a.warning and "4,096" in forced_a.warning

    # Case-insensitive + invalid fallback
    assert map_to_tier(sig_i5, override="d").tier is Tier.D
    invalid = map_to_tier(sig_i5, override="ZZZ")
    assert invalid.tier is Tier.B and invalid.overridden is False
    assert map_to_tier(sig_i5, override="").overridden is False


def test_gpu_override_modifier():
    sig = _signals(ram_gb=16, cores=4, usable_gpu=True, vram_gb=16)
    forced_off = map_to_tier(sig, gpu_override="off")
    assert forced_off.usable_gpu is False
    assert forced_off.recommended_tier is Tier.B
    assert forced_off.cpu_limited is True

    assert map_to_tier(_signals(ram_gb=16, usable_gpu=False), gpu_override="on").usable_gpu is True
    assert map_to_tier(sig, gpu_override="maybe").usable_gpu is True


def test_get_active_tier_precedence_and_caching(monkeypatch):
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "C")
    reset_tier_cache()
    assert get_active_tier().tier is Tier.C

    monkeypatch.setattr(settings, "TIER_OVERRIDE", "B")
    reset_tier_cache()
    first = get_active_tier()
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "A")
    second = get_active_tier()
    assert first is second and second.tier is Tier.B
    reset_tier_cache()
    assert get_active_tier().tier is Tier.A


# --------------------------------------------------------------------------- #
# Windows DXGI / NVML GPU candidate selection & iGPU filtering
# --------------------------------------------------------------------------- #
def test_gpu_detection_supports_amd_intel_and_picks_largest_vram(monkeypatch):
    monkeypatch.setattr("platform.system", lambda: "Windows")
    monkeypatch.setattr("app.core.tiers.detection._probe_nvidia_nvml_gpus", lambda: [])
    monkeypatch.setattr(
        "app.core.tiers.detection._probe_windows_dxgi_gpus",
        lambda: [
            ("AMD Radeon RX 7800 XT", int(15.7 * _GIB), "amd", 1),
            ("Intel Arc A770", int(15.8 * _GIB), "intel", 1),
        ],
    )
    sig = HardwareSignals(ram_bytes=16 * _GIB)
    _detect_gpu(sig)
    assert sig.usable_gpu is True
    assert sig.gpu_vendor == "intel"
    assert "A770" in (sig.gpu_name or "")

    # Integrated GPU name filtering
    assert _is_integrated_gpu_name("Intel(R) Iris(R) Xe Graphics") is True
    assert _is_integrated_gpu_name("AMD Radeon(TM) Graphics") is True
    assert _is_integrated_gpu_name("AMD Radeon RX 6700 XT") is False
    assert _is_integrated_gpu_name("Intel(R) Arc(TM) A770 Graphics") is False


def test_detect_hardware_runs_and_returns_signals():
    signals = detect_hardware()
    assert isinstance(signals, HardwareSignals)
    assert signals.ram_bytes >= 0
    assert isinstance(signals.usable_gpu, bool)
