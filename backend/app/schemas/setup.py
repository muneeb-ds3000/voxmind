"""Pydantic shapes for the first-run setup / model-provisioning endpoints.

Read-model DTOs over the ``provisioning`` service dataclasses (tier options,
per-artifact readiness, download progress). Kept separate from the service layer
so the wire contract is explicit and the services stay framework-free.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field

from app.core.tiers.tier import Tier
from app.services.provisioning.provisioner import (
    ArtifactReadiness,
    DownloadState,
    TierReadiness,
)
from app.services.provisioning.selection import TierOption


class ArtifactReadinessOut(BaseModel):
    name: str
    label: str
    kind: str
    task: str
    downloadable: bool
    present: bool
    approx_size_mb: int
    action: str | None = Field(
        default=None,
        description="Exact install command for a missing prerequisite the app "
        "cannot install itself (pip/system); null for weights and present items.",
    )

    @classmethod
    def from_dc(cls, r: ArtifactReadiness) -> "ArtifactReadinessOut":
        return cls(**r.__dict__)


class TierReadinessOut(BaseModel):
    tier: Tier
    ready: bool
    total_download_mb: int
    missing_download_mb: int
    artifacts: list[ArtifactReadinessOut]

    @classmethod
    def from_dc(cls, r: TierReadiness) -> "TierReadinessOut":
        return cls(
            tier=Tier(r.tier),
            ready=r.ready,
            total_download_mb=r.total_download_mb,
            missing_download_mb=r.missing_download_mb,
            artifacts=[ArtifactReadinessOut.from_dc(a) for a in r.artifacts],
        )


class TierOptionOut(BaseModel):
    tier: Tier
    allowed: bool
    recommended: bool
    total_download_mb: int
    reason: str | None = Field(
        default=None, description="Why this tier is blocked (null when allowed)."
    )

    @classmethod
    def from_dc(cls, o: TierOption) -> "TierOptionOut":
        return cls(
            tier=o.tier,
            allowed=o.allowed,
            recommended=o.recommended,
            total_download_mb=o.total_download_mb,
            reason=o.reason,
        )


class SetupOverview(BaseModel):
    """The first-run screen payload: what this machine is, what it may install,
    what is already selected, and the readiness of the effective tier."""

    detected_tier: Tier
    selected_tier: Tier | None
    options: list[TierOptionOut]
    readiness: TierReadinessOut


class SelectTierRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tier: Tier


class SelectTierResponse(BaseModel):
    selected_tier: Tier
    detected_tier: Tier
    readiness: TierReadinessOut


class ArtifactProgressOut(BaseModel):
    name: str
    label: str
    kind: str
    total_mb: int
    status: str
    error: str | None = None


class DownloadProgress(BaseModel):
    tier: Tier
    running: bool
    finished: bool
    failed: bool
    started_at: str
    finished_at: str | None
    artifacts: list[ArtifactProgressOut]

    @classmethod
    def from_state(cls, s: DownloadState) -> "DownloadProgress":
        return cls(
            tier=Tier(s.tier),
            running=s.running,
            finished=s.done,
            failed=s.failed,
            started_at=s.started_at,
            finished_at=s.finished_at,
            artifacts=[ArtifactProgressOut(**a.__dict__) for a in s.artifacts],
        )
