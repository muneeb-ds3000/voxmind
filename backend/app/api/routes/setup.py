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
    FastModeDownloadRequest,
    FastModeOption,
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
from app.services.audio.tts import accel_runtime, kokoro_onnx_backend, piper_onnx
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


@router.post(
    "/setup/cancel",
    response_model=DownloadProgress,
    summary="Cancel an active model or runtime download",
)
def cancel_download_endpoint(current_user: CurrentUser) -> DownloadProgress:
    """Cooperatively cancel an in-flight provisioning download. ``404`` if none has run."""
    _ = current_user
    state = provisioner.cancel_download()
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
    summary="Opt-in Fast Mode model options (4B/2B on Tier A, 2B on Tier B) and toggle state",
)
def get_fast_mode_status(current_user: CurrentUser) -> FastModeStatus:
    active_tier = get_active_tier().tier
    eligible = active_tier in (Tier.A, Tier.B)
    installed = ollama_client.list_models()

    def _approx_mb_for(tier_enum: Tier, model_tag: str, fallback: int) -> int:
        return next(
            (a.approx_size_mb for a in weights_for(tier_enum) if a.identifier == model_tag),
            fallback,
        )

    options: list[FastModeOption] = []
    if active_tier is Tier.A:
        tag_b = settings.OLLAMA_MODEL_TIER_B
        names_b = {a.name for a in weights_for(Tier.B) if a.identifier == tag_b} or {"qwen3.5-4b"}
        options.append(
            FastModeOption(
                tier="B",
                label="Qwen 3.5 4B",
                description="Balanced lighter step-down from 12B — faster while preserving stronger reasoning.",
                model=tag_b,
                approx_size_mb=_approx_mb_for(Tier.B, tag_b, 3300),
                available=tag_b in installed,
                downloading=provisioner.is_running_for(names_b),
            )
        )
    if eligible:
        tag_c = settings.OLLAMA_MODEL_TIER_C
        names_c = {a.name for a in weights_for(Tier.C) if a.identifier == tag_c} or {"qwen3.5-2b"}
        options.append(
            FastModeOption(
                tier="C",
                label="Qwen 3.5 2B",
                description="Ultra-fast compact model for rapid summaries, drafts, and Q&A.",
                model=tag_c,
                approx_size_mb=_approx_mb_for(Tier.C, tag_c, 1950),
                available=tag_c in installed,
                downloading=provisioner.is_running_for(names_c),
            )
        )

    saved_tier = getattr(current_user, "ai_fast_mode_tier", None)
    valid_tiers = {opt.tier for opt in options}
    if saved_tier in valid_tiers:
        selected_tier: Literal["B", "C"] | None = saved_tier
    elif options:
        selected_tier = (
            "C"
            if any(opt.tier == "C" and opt.available for opt in options)
            and not any(opt.tier == "B" and opt.available for opt in options)
            else options[0].tier
        )
    else:
        selected_tier = None

    primary = (
        next((o for o in options if o.tier == selected_tier), None)
        or (options[-1] if options else None)
    )
    return FastModeStatus(
        eligible=eligible,
        enabled=bool(getattr(current_user, "ai_fast_mode", False)) and eligible,
        available=primary.available if primary else False,
        model=primary.model if primary else settings.OLLAMA_MODEL_TIER_C,
        approx_size_mb=primary.approx_size_mb if primary else 1950,
        downloading=primary.downloading if primary else False,
        active_tier=active_tier,
        selected_tier=selected_tier,
        options=options,
    )


@router.post(
    "/fast-mode/download",
    response_model=DownloadProgress,
    summary="Download lighter Fast Mode LLM weights (4B or 2B on Tier A; 2B on Tier B)",
)
def download_fast_mode(
    current_user: CurrentUser,
    background_tasks: BackgroundTasks,
    body: FastModeDownloadRequest | None = None,
) -> DownloadProgress:
    _ = current_user
    target_tier = body.tier if body is not None else "C"
    active_tier = get_active_tier().tier
    if target_tier == "B" and active_tier is not Tier.A:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Qwen 3.5 4B Fast Mode is only available on Tier A machines.",
        )
    try:
        state = provisioner.begin_fast_mode_download(tier=target_tier)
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
            or kokoro_onnx_backend.model_path_for("int8").is_file()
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
    precision: Literal["fp32", "fp16", "int8", "all"] = Query("all"),
) -> TtsAccelStatus:
    _ = current_user
    if provisioner.is_running_for(
        {
            "kokoro-onnx-voices",
            "kokoro-onnx-fp32",
            "kokoro-onnx-fp16",
            "kokoro-onnx-int8",
        }
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot remove Kokoro ONNX weights while a download is active.",
        )
    return TtsAccelStatus(**kokoro_onnx_backend.delete_weights(precision=precision))


@router.post(
    "/tts-accel/runtime/download",
    response_model=DownloadProgress,
    summary="Download isolated CUDA or OpenVINO speech accelerator runtime",
)
def download_tts_accel_runtime(
    current_user: CurrentUser,
    background_tasks: BackgroundTasks,
) -> DownloadProgress:
    _ = current_user
    rec = accel_runtime.detect_recommended_hw_runtime()
    if rec is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No dedicated CUDA or OpenVINO speech runtime applies to this hardware.",
        )
    try:
        state = provisioner.begin_tts_runtime_download(
            rec["kind"],
            label=rec.get("label"),
            approx_size_mb=int(rec.get("approx_size_mb") or 96),
        )
    except provisioner.DownloadInProgressError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    background_tasks.add_task(provisioner.run_download)
    return DownloadProgress.from_state(state)


@router.delete(
    "/tts-accel/runtime",
    response_model=TtsAccelStatus,
    summary="Remove downloaded CUDA or OpenVINO speech accelerator runtime",
)
def delete_tts_accel_runtime(current_user: CurrentUser) -> TtsAccelStatus:
    _ = current_user
    if provisioner.is_running_for({"tts-runtime-cuda", "tts-runtime-openvino"}):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot remove speech runtime while its download is active.",
        )
    accel_runtime.remove_runtime()
    kokoro_onnx_backend._hw_runtime_failed = False
    kokoro_onnx_backend._hw_runtime_reason = None
    return TtsAccelStatus(**kokoro_onnx_backend.status_dict())


@router.get(
    "/tts-accel/piper/status",
    summary="Piper Neural Light ONNX (Turbo Audiobook) voice status",
)
def get_piper_turbo_status(current_user: CurrentUser) -> dict:
    _ = current_user
    return piper_onnx.status_dict()


@router.post(
    "/tts-accel/piper/download",
    response_model=DownloadProgress,
    summary="Download Piper Neural Light ONNX voice (~63 MB) for ultra-fast CPU audiobooks",
)
def download_piper_turbo(
    current_user: CurrentUser,
    background_tasks: BackgroundTasks,
) -> DownloadProgress:
    _ = current_user
    try:
        state = provisioner.begin_piper_turbo_download()
    except provisioner.DownloadInProgressError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    background_tasks.add_task(provisioner.run_download)
    return DownloadProgress.from_state(state)


@router.delete(
    "/tts-accel/piper",
    summary="Remove downloaded Piper Turbo ONNX voice weights",
)
def delete_piper_turbo(current_user: CurrentUser) -> dict:
    _ = current_user
    if provisioner.is_running_for({"piper-turbo-onnx", "piper-turbo-config"}):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot remove Piper Turbo voice while its download is active.",
        )
    return piper_onnx.delete_weights()


@router.get(
    "/vision-cpu/status",
    summary="Lightweight CPU Vision model (Moondream/SmolVLM) status for Tier B/C laptops",
)
def get_cpu_vision_status(current_user: CurrentUser) -> dict:
    _ = current_user
    tag = (settings.VISION_CPU_MODEL or "moondream:latest").strip()
    base = tag.split(":", 1)[0].lower()
    installed = any(
        m.lower() == tag.lower() or m.lower().startswith(base + ":")
        for m in ollama_client.list_models()
    )
    decision = get_active_tier()
    return {
        "model": tag,
        "installed": installed,
        "enabled": bool(settings.VISION_CPU_FAST_ENABLED),
        "recommended": (not decision.gpu_usable) and decision.tier in (Tier.B, Tier.C),
        "downloading": provisioner.is_running_for({"vision-cpu-vlm"}),
        "approx_size_mb": 1700,
    }


@router.post(
    "/vision-cpu/download",
    response_model=DownloadProgress,
    summary="Pull lightweight CPU Vision model via local Ollama",
)
def download_cpu_vision(
    current_user: CurrentUser,
    background_tasks: BackgroundTasks,
) -> DownloadProgress:
    _ = current_user
    try:
        state = provisioner.begin_cpu_vision_download()
    except provisioner.DownloadInProgressError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    background_tasks.add_task(provisioner.run_download)
    return DownloadProgress.from_state(state)


@router.get(
    "/embeddings/status",
    summary="Local INT8 ONNX MiniLM semantic embedding model status (Hybrid RRF RAG)",
)
def get_embeddings_status(current_user: CurrentUser) -> dict:
    from app.services import embeddings

    _ = current_user
    return embeddings.status_dict()


@router.post(
    "/embeddings/download",
    response_model=DownloadProgress,
    summary="Download all-MiniLM-L6-v2 INT8 ONNX embedder (~24 MB) for Hybrid RRF RAG",
)
def download_embeddings(
    current_user: CurrentUser,
    background_tasks: BackgroundTasks,
) -> DownloadProgress:
    _ = current_user
    try:
        state = provisioner.begin_embeddings_download()
    except provisioner.DownloadInProgressError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    background_tasks.add_task(provisioner.run_download)
    return DownloadProgress.from_state(state)


@router.delete(
    "/embeddings",
    summary="Remove downloaded MiniLM INT8 ONNX embedding weights",
)
def delete_embeddings(current_user: CurrentUser) -> dict:
    from app.services import embeddings

    _ = current_user
    if provisioner.is_running_for({"minilm-l6-int8", "minilm-l6-vocab"}):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot remove embedding weights while download is active.",
        )
    return embeddings.delete_weights()


@router.get(
    "/stt/status",
    summary="Local offline speech-to-text (Moonshine ONNX / Faster-Whisper / Windows Speech) status",
)
def get_stt_status(current_user: CurrentUser) -> dict:
    from app.services import speech_to_text

    _ = current_user
    return speech_to_text.stt_status_dict()


@router.post(
    "/stt/moonshine/download",
    response_model=DownloadProgress,
    summary="Download Moonshine Tiny INT8 ONNX (~31 MB) for ultra-fast linear-time voice Q&A",
)
def download_moonshine_stt(
    current_user: CurrentUser,
    background_tasks: BackgroundTasks,
) -> DownloadProgress:
    _ = current_user
    try:
        state = provisioner.begin_moonshine_stt_download()
    except provisioner.DownloadInProgressError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    background_tasks.add_task(provisioner.run_download)
    return DownloadProgress.from_state(state)


@router.delete(
    "/stt/moonshine",
    summary="Remove downloaded Moonshine Tiny ONNX speech-to-text weights",
)
def delete_moonshine_stt(current_user: CurrentUser) -> dict:
    from app.services import speech_to_text

    _ = current_user
    if provisioner.is_running_for(
        {"moonshine-tiny-encoder", "moonshine-tiny-decoder", "moonshine-tiny-tokenizer"}
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot remove Moonshine STT weights while download is active.",
        )
    return speech_to_text.delete_moonshine_weights()


@router.get(
    "/llm-engine/status",
    summary="Active local LLM runtime engine (Ollama vs direct llama-server KV-cache) & quantization profile",
)
def get_llm_engine_status(current_user: CurrentUser) -> dict:
    from app.services.models import llama_server_client

    _ = current_user
    return llama_server_client.status_dict()


@router.patch(
    "/llm-engine/config",
    summary="Configure local LLM runtime engine (Ollama / llama-server) and CPU quantization profile",
)
def update_llm_engine_config(body: dict, current_user: CurrentUser) -> dict:
    from app.services.models import llama_server_client

    _ = current_user
    engine = body.get("engine")
    quant_profile = body.get("quant_profile")
    has_draft = "speculative_draft_model" in body
    try:
        llama_server_client.write_engine_config(
            engine=engine,
            quant_profile=quant_profile,
            speculative_draft_model=body.get("speculative_draft_model") if has_draft else "__UNCHANGED__",
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
    return llama_server_client.status_dict()
