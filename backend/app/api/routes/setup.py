"""First-run setup / model-provisioning endpoints (Impl. Ref. §7.1–7.4).

Drives the first-run flow: report the detected tier and which tiers this machine
may install (its own and every lighter one; heavier tiers are blocked), let the
user pick one, then download ONLY that tier's model weights while reporting
progress. Pip/system prerequisites the app cannot install for itself are surfaced
as readiness items with exact commands (the "weights-only" scope).

Like ``/system/tier``, every route requires ``CurrentUser`` — setup exposes system
info and triggers downloads, so it is not left open. Downloads run as a
BackgroundTask; poll ``GET /system/setup/progress``.
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, BackgroundTasks, HTTPException, Query, status

from app.api.deps import CurrentUser
from app.core.config import settings
from app.core.tiers import Tier, get_active_tier
from app.core.tiers.detection import detect_hardware
from app.core.tiers.mapping import max_installable_tier, recommend_tier
from app.schemas.setup import (
    DownloadProgress,
    FastModeStatus,
    SelectTierRequest,
    SelectTierResponse,
    SetupOverview,
    TierOptionOut,
    TierReadinessOut,
    TtsAccelConfigRequest,
    TtsAccelDownloadRequest,
    TtsAccelStatus,
)
from app.services.audio.tts import kokoro_onnx_backend
from app.services.models import ollama_client
from app.services.provisioning import provisioner, selection
from app.services.provisioning.manifest import weights_for

router = APIRouter(prefix="/system", tags=["setup"])


@router.get("/setup", response_model=SetupOverview, summary="First-run setup overview")
def get_setup_overview(current_user: CurrentUser) -> SetupOverview:
    """Recommended tier, allowed/warned/blocked tiers, selection, and readiness."""
    signals = detect_hardware()
    detected, rec_reason = recommend_tier(signals)
    ceiling = max_installable_tier(signals)
    selected = selection.get_selected_tier()
    effective = selected or detected
    return SetupOverview(
        detected_tier=detected,
        max_allowed_tier=ceiling,
        recommendation_reason=rec_reason,
        selected_tier=selected,
        options=[
            TierOptionOut.from_dc(o)
            for o in selection.tier_options(
                ceiling=ceiling, recommended=detected, signals=signals
            )
        ],
        readiness=TierReadinessOut.from_dc(provisioner.tier_readiness(effective)),
    )


@router.post(
    "/setup/select",
    response_model=SelectTierResponse,
    summary="Choose an install tier (within hardware memory floor)",
)
def select_tier(body: SelectTierRequest, current_user: CurrentUser) -> SelectTierResponse:
    """Persist the chosen tier. ``400`` if it exceeds floor or needs warning confirmation."""
    signals = detect_hardware()
    detected = recommend_tier(signals)[0]
    ceiling = max_installable_tier(signals)
    try:
        selection.set_selected_tier(
            body.tier,
            ceiling=ceiling,
            signals=signals,
            acknowledge_warning=body.acknowledge_warning,
        )
    except selection.SelectionNotAllowedError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
    return SelectTierResponse(
        selected_tier=body.tier,
        detected_tier=detected,
        readiness=TierReadinessOut.from_dc(provisioner.tier_readiness(body.tier)),
    )


@router.post(
    "/setup/download",
    response_model=DownloadProgress,
    summary="Download the selected tier's model weights (background)",
)
def start_download(
    current_user: CurrentUser, background_tasks: BackgroundTasks
) -> DownloadProgress:
    """Fetch the selected tier's missing weights. ``400`` if no tier is selected;
    ``409`` if a download is already running. Poll ``/system/setup/progress``."""
    selected = selection.get_selected_tier()
    if selected is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Select an install tier first (POST /system/setup/select).",
        )
    try:
        state = provisioner.begin_download(selected)
    except provisioner.DownloadInProgressError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    background_tasks.add_task(provisioner.run_download)
    return DownloadProgress.from_state(state)


@router.get(
    "/setup/progress",
    response_model=DownloadProgress,
    summary="Model-download progress",
)
def download_progress(current_user: CurrentUser) -> DownloadProgress:
    """The current/last download job's progress. ``404`` if none has run."""
    state = provisioner.get_download_state()
    if state is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No model download has been started.",
        )
    return DownloadProgress.from_state(state)


@router.post("/setup/cleanup", summary="Remove other tiers' downloaded weights")
def cleanup(current_user: CurrentUser) -> dict:
    """Free disk by deleting weights for tiers other than the selected one (§7.4).
    ``400`` if no tier is selected."""
    selected = selection.get_selected_tier()
    if selected is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Select an install tier first (POST /system/setup/select).",
        )
    removed = provisioner.cleanup_other_tiers(selected)
    return {"kept_tier": selected.value, "removed": removed}


@router.get(
    "/fast-mode/status",
    response_model=FastModeStatus,
    summary="Opt-in Fast Mode (Qwen 3.5 2B) availability and toggle state",
)
def get_fast_mode_status(current_user: CurrentUser) -> FastModeStatus:
    active_tier = get_active_tier().tier
    eligible = active_tier in (Tier.A, Tier.B)
    model_tag = settings.OLLAMA_MODEL_TIER_C
    available = model_tag in ollama_client.list_models()
    approx_mb = next(
        (a.approx_size_mb for a in weights_for(Tier.C) if a.identifier == model_tag),
        1220,
    )
    fast_names = {
        a.name for a in weights_for(Tier.C) if a.identifier == model_tag
    } or {"qwen3.5-2b"}
    return FastModeStatus(
        eligible=eligible,
        enabled=bool(getattr(current_user, "ai_fast_mode", False)) and eligible,
        available=available,
        model=model_tag,
        approx_size_mb=approx_mb,
        downloading=provisioner.is_running_for(fast_names),
    )


@router.post(
    "/fast-mode/download",
    response_model=DownloadProgress,
    summary="Download compact Qwen 3.5 2B weights for Fast Mode (background)",
)
def download_fast_mode(
    current_user: CurrentUser, background_tasks: BackgroundTasks
) -> DownloadProgress:
    _ = current_user
    try:
        state = provisioner.begin_fast_mode_download()
    except provisioner.DownloadInProgressError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    background_tasks.add_task(provisioner.run_download)
    return DownloadProgress.from_state(state)


@router.get(
    "/tts-accel/status",
    response_model=TtsAccelStatus,
    summary="Kokoro ONNX + DirectML GPU voice acceleration status",
)
def get_tts_accel_status(current_user: CurrentUser) -> TtsAccelStatus:
    _ = current_user
    return TtsAccelStatus(**kokoro_onnx_backend.status_dict())


@router.post(
    "/tts-accel/download",
    response_model=DownloadProgress,
    summary="Download Kokoro ONNX voice & model weights (FP32 default or FP16)",
)
def download_tts_accel(
    current_user: CurrentUser,
    background_tasks: BackgroundTasks,
    body: TtsAccelDownloadRequest | None = None,
) -> DownloadProgress:
    _ = current_user
    precision = body.precision if body is not None else "fp32"
    try:
        state = provisioner.begin_tts_accel_download(precision=precision)
    except provisioner.DownloadInProgressError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    background_tasks.add_task(provisioner.run_download)
    return DownloadProgress.from_state(state)


@router.patch(
    "/tts-accel/config",
    response_model=TtsAccelStatus,
    summary="Update Kokoro ONNX acceleration settings (enable, precision, GPU/DirectML)",
)
def update_tts_accel_config(
    body: TtsAccelConfigRequest, current_user: CurrentUser
) -> TtsAccelStatus:
    _ = current_user
    if body.precision is not None:
        if not kokoro_onnx_backend.voices_path().is_file() or not kokoro_onnx_backend.model_path_for(
            body.precision
        ).is_file():
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Kokoro ONNX {body.precision.upper()} weights are not downloaded yet.",
            )
    if body.enabled is True:
        has_any_model = (
            kokoro_onnx_backend.model_path_for("fp32").is_file()
            or kokoro_onnx_backend.model_path_for("fp16").is_file()
        )
        if not kokoro_onnx_backend.voices_path().is_file() or not has_any_model:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Download Kokoro ONNX weights before enabling accelerated voice output.",
            )

    kokoro_onnx_backend.write_config(
        enabled=body.enabled,
        precision=body.precision,
        use_gpu=body.use_gpu,
    )
    kokoro_onnx_backend.evict_onnx_sessions(gpu_only=False)
    return TtsAccelStatus(**kokoro_onnx_backend.status_dict())


@router.delete(
    "/tts-accel",
    response_model=TtsAccelStatus,
    summary="Remove downloaded Kokoro ONNX accelerated voice weights",
)
def delete_tts_accel(
    current_user: CurrentUser,
    precision: Literal["fp32", "fp16", "all"] = Query("all"),
) -> TtsAccelStatus:
    _ = current_user
    if provisioner.is_running_for(
        {"kokoro-onnx-voices", "kokoro-onnx-fp32", "kokoro-onnx-fp16"}
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot remove Kokoro ONNX weights while a download is active.",
        )
    return TtsAccelStatus(**kokoro_onnx_backend.delete_weights(precision=precision))
