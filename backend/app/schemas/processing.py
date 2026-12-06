"""Schemas for the Image Understanding processing endpoints.

* ``TierInfo`` (+ ``TierSignals`` + ``RuntimeProfileOut``) — the
  ``GET /api/system/tier`` view: active tier, recommendation metadata,
  slowness warning, adaptive runtime profile, modifier flags, and signals.
"""

from __future__ import annotations

from pydantic import BaseModel

from app.core.tiers.mapping import TierDecision
from app.core.tiers.profile import RuntimeProfile, compute_runtime_profile
from app.core.tiers.tier import Tier


class TierSignals(BaseModel):
    """Raw hardware readings behind the tier decision (§6.1)."""

    ram_gb: float
    cpu_cores_physical: int | None
    cpu_cores_logical: int | None
    has_avx2: bool
    usable_gpu: bool
    gpu_name: str | None
    gpu_vendor: str | None = None
    vram_gb: float | None
    cuda_driver_major: int | None = None
    cuda_driver_minor: int | None = None
    is_apple_silicon: bool
    free_disk_gb: float | None


class RuntimeProfileOut(BaseModel):
    """Adaptive per-device execution parameters for the active tier."""

    model: str | None
    mode_label: str
    num_ctx: int
    kv_cache_quantized: bool
    chunk_chars: int
    anchor_chars: int
    study_pack_chars: int
    diagram_chars: int
    podcast_chars: int
    allow_thinking: bool
    keep_alive: str
    num_thread: int | None
    strict_sequential: bool
    gpu_offload: str

    @classmethod
    def from_dc(cls, p: RuntimeProfile) -> "RuntimeProfileOut":
        return cls(
            model=p.model,
            mode_label=p.mode_label,
            num_ctx=p.num_ctx,
            kv_cache_quantized=p.kv_cache_quantized,
            chunk_chars=p.chunk_chars,
            anchor_chars=p.anchor_chars,
            study_pack_chars=p.study_pack_chars,
            diagram_chars=p.diagram_chars,
            podcast_chars=p.podcast_chars,
            allow_thinking=p.allow_thinking,
            keep_alive=p.keep_alive,
            num_thread=p.num_thread,
            strict_sequential=p.strict_sequential,
            gpu_offload=p.gpu_offload,
        )


class TierInfo(BaseModel):
    """Active tier, adaptive runtime profile, flags, and hardware signals."""

    tier: Tier
    recommended_tier: Tier
    max_allowed_tier: Tier
    recommendation_reason: str
    warning: str | None = None
    usable_gpu: bool
    is_apple_silicon: bool
    cpu_limited: bool
    overridden: bool
    signals: TierSignals
    profile: RuntimeProfileOut

    @classmethod
    def from_decision(cls, decision: TierDecision) -> "TierInfo":
        s = decision.signals
        prof = compute_runtime_profile(
            s, decision.tier, usable_gpu=decision.usable_gpu
        )
        return cls(
            tier=decision.tier,
            recommended_tier=decision.recommended_tier,
            max_allowed_tier=decision.max_allowed_tier,
            recommendation_reason=decision.recommendation_reason,
            warning=decision.warning,
            usable_gpu=decision.usable_gpu,
            is_apple_silicon=decision.is_apple_silicon,
            cpu_limited=decision.cpu_limited,
            overridden=decision.overridden,
            signals=TierSignals(
                ram_gb=s.ram_gb,
                cpu_cores_physical=s.cpu_cores_physical,
                cpu_cores_logical=s.cpu_cores_logical,
                has_avx2=s.has_avx2,
                usable_gpu=s.usable_gpu,
                gpu_name=s.gpu_name,
                gpu_vendor=s.gpu_vendor,
                vram_gb=s.vram_gb,
                cuda_driver_major=s.cuda_driver_major,
                cuda_driver_minor=s.cuda_driver_minor,
                is_apple_silicon=s.is_apple_silicon,
                free_disk_gb=s.free_disk_gb,
            ),
            profile=RuntimeProfileOut.from_dc(prof),
        )
