"""Schemas for the Image Understanding processing endpoints.

* ``TierInfo`` (+ ``TierSignals``) — the ``GET /api/system/tier`` view: the
  detected/overridden tier, its modifier flags, and the raw hardware signals
  (for debugging and, later, the UI).

The ``POST /api/files/{id}/process`` endpoint reuses the existing ``FileDetail``
schema (the record + status), per the module brief's "reuse file schemas".
"""

from __future__ import annotations

from pydantic import BaseModel

from app.core.tiers.mapping import TierDecision
from app.core.tiers.tier import Tier


class TierSignals(BaseModel):
    """Raw hardware readings behind the tier decision (§6.1)."""

    ram_gb: float
    cpu_cores_physical: int | None
    cpu_cores_logical: int | None
    has_avx2: bool
    usable_gpu: bool
    gpu_name: str | None
    vram_gb: float | None
    is_apple_silicon: bool
    free_disk_gb: float | None


class TierInfo(BaseModel):
    """Detected tier + flags + signals (read-only)."""

    tier: Tier
    usable_gpu: bool
    is_apple_silicon: bool
    cpu_limited: bool
    overridden: bool
    signals: TierSignals

    @classmethod
    def from_decision(cls, decision: TierDecision) -> "TierInfo":
        s = decision.signals
        return cls(
            tier=decision.tier,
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
                vram_gb=s.vram_gb,
                is_apple_silicon=s.is_apple_silicon,
                free_disk_gb=s.free_disk_gb,
            ),
        )
