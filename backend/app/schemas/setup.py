"""Pydantic shapes for the first-run setup / model-provisioning endpoints.

Read-model DTOs over the ``provisioning`` service dataclasses (tier options,
per-artifact readiness, download progress). Kept separate from the service layer
so the wire contract is explicit and the services stay framework-free.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.core.tiers.tier import Tier
from app.services.provisioning.provisioner import (
    ArtifactProgress,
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
    warning: str | None = Field(
        default=None,
        description="Slowness warning when allowed above recommended tier.",
    )
    requires_acknowledgment: bool = False
    model_label: str = ""
    effective_num_ctx: int | None = None
    profile_mode: str = ""

    @classmethod
    def from_dc(cls, o: TierOption) -> "TierOptionOut":
        return cls(
            tier=o.tier,
            allowed=o.allowed,
            recommended=o.recommended,
            total_download_mb=o.total_download_mb,
            reason=o.reason,
            warning=o.warning,
            requires_acknowledgment=bool(o.allowed and o.warning),
            model_label=o.model_label,
            effective_num_ctx=o.effective_num_ctx,
            profile_mode=o.profile_mode,
        )


class SetupOverview(BaseModel):
    """The first-run screen payload: what this machine is, what it may install,
    what is already selected, and the readiness of the effective tier."""

    detected_tier: Tier
    max_allowed_tier: Tier | None = None
    recommendation_reason: str | None = None
    selected_tier: Tier | None
    options: list[TierOptionOut]
    readiness: TierReadinessOut


class SelectTierRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tier: Tier
    acknowledge_warning: bool = False


class FastModeOption(BaseModel):
    """One selectable Fast Mode tier model option."""

    tier: Literal["B", "C"]
    label: str
    description: str
    model: str
    approx_size_mb: int
    available: bool
    downloading: bool


class FastModeDownloadRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tier: Literal["B", "C"] = "C"


class FastModeStatus(BaseModel):
    """Availability and user state for opt-in Fast Mode on Tiers A/B."""

    eligible: bool
    enabled: bool
    available: bool
    model: str
    approx_size_mb: int
    downloading: bool
    active_tier: Tier = Tier.B
    selected_tier: Literal["B", "C"] | None = None
    options: list[FastModeOption] = Field(default_factory=list)


class TtsAccelStatus(BaseModel):
    """Availability and configuration of Kokoro ONNX + hardware TTS acceleration."""

    package_installed: bool
    directml_available: bool
    providers: list[str]
    fp32_installed: bool
    fp16_installed: bool
    int8_installed: bool = False
    voices_installed: bool
    enabled: bool
    precision: Literal["fp32", "fp16", "int8"]
    use_gpu: bool
    active_backend: str
    downloading: bool
    dml_fallback_active: bool = False
    dml_fallback_reason: str | None = None
    fp32_size_mb: int = 338
    fp16_size_mb: int = 196
    int8_size_mb: int = 115
    cpu_workers: int = 1
    hw_runtime_kind: Literal["cuda", "openvino"] | None = None
    hw_runtime_label: str | None = None
    hw_runtime_size_mb: int = 0
    hw_runtime_installed: bool = False
    hw_runtime_downloading: bool = False
    hw_fallback_active: bool = False
    hw_fallback_reason: str | None = None


class TtsAccelDownloadRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    precision: Literal["fp32", "fp16", "int8"] = "fp32"


class TtsAccelConfigRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool | None = None
    precision: Literal["fp32", "fp16", "int8"] | None = None
    use_gpu: bool | None = None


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
    downloaded_bytes: int = 0
    total_bytes: int = 0
    percent: float = 0.0
    bytes_per_second: float = 0.0
    eta_seconds: int | None = None
    detail: str | None = None

    @classmethod
    def from_dc(cls, a: ArtifactProgress) -> "ArtifactProgressOut":
        return cls(
            name=a.name,
            label=a.label,
            kind=a.kind,
            total_mb=a.total_mb,
            status=a.status,
            error=a.error,
            downloaded_bytes=a.downloaded_bytes,
            total_bytes=a.total_bytes,
            percent=a.percent,
            bytes_per_second=a.bytes_per_second,
            eta_seconds=a.eta_seconds,
            detail=a.detail,
        )


class DownloadProgress(BaseModel):
    tier: Tier
    running: bool
    finished: bool
    failed: bool
    cancelled: bool = False
    started_at: str
    finished_at: str | None
    overall_percent: float = 0.0
    downloaded_bytes: int = 0
    total_bytes: int = 0
    bytes_per_second: float = 0.0
    eta_seconds: int | None = None
    artifacts: list[ArtifactProgressOut]

    @classmethod
    def from_state(cls, s: DownloadState) -> "DownloadProgress":
        return cls(
            tier=Tier(s.tier),
            running=s.running,
            finished=s.done,
            failed=s.failed,
            cancelled=s.cancelled,
            started_at=s.started_at,
            finished_at=s.finished_at,
            overall_percent=s.overall_percent,
            downloaded_bytes=s.downloaded_bytes,
            total_bytes=s.total_bytes,
            bytes_per_second=s.bytes_per_second,
            eta_seconds=s.eta_seconds,
            artifacts=[ArtifactProgressOut.from_dc(a) for a in s.artifacts],
        )
