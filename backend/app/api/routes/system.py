"""System endpoints — hardware tier reporting.

``GET /api/system/tier`` exposes the detected hardware tier.
"""

from __future__ import annotations

from fastapi import APIRouter, File, HTTPException, UploadFile, status

from app.api.deps import CurrentUser
from app.core.tiers import get_active_tier
from app.schemas.processing import TierInfo

router = APIRouter(prefix="/system", tags=["system"])


@router.get("/tier", response_model=TierInfo, summary="Detected hardware tier")
def get_tier(current_user: CurrentUser) -> TierInfo:
    """Return the active tier + flags + signals for this machine."""
    return TierInfo.from_decision(get_active_tier())


@router.get(
    "/telemetry",
    summary="Live offline hardware, Ollama VRAM, and runtime telemetry snapshot",
)
def get_system_telemetry(current_user: CurrentUser) -> dict:
    """Expose real-time local hardware & runtime status for the UI badge & /app/system."""
    import psutil

    from app.core.config import settings
    from app.core.tiers import detect_hardware
    from app.services.audio.tts import kokoro as kokoro_service
    from app.services.models import ollama_client, runtime
    from app.services.speech_to_text import active_stt_engine_label

    decision = get_active_tier()
    hw = detect_hardware()
    vm = psutil.virtual_memory()
    cpu_pct = psutil.cpu_percent(interval=None)
    gpu_present = bool(hw.usable_gpu or hw.gpu_name)

    gpu_detail: dict = {
        "present": gpu_present,
        "usable": decision.usable_gpu,
        "name": hw.gpu_name,
        "vram_total_mb": None,
        "vram_used_mb": None,
        "vram_free_mb": None,
    }
    try:
        import pynvml

        pynvml.nvmlInit()
        if gpu_present:
            handle = pynvml.nvmlDeviceGetHandleByIndex(0)
            mem = pynvml.nvmlDeviceGetMemoryInfo(handle)
            gpu_detail["vram_total_mb"] = round(mem.total / (1024 * 1024))
            gpu_detail["vram_used_mb"] = round(mem.used / (1024 * 1024))
            gpu_detail["vram_free_mb"] = round(mem.free / (1024 * 1024))
    except Exception:
        pass

    ollama_ok = False
    installed_models: list[str] = []
    running_models: list[dict] = []
    try:
        installed_models = ollama_client.list_models(settings.OLLAMA_HOST)
        running_models = ollama_client.list_running_models(settings.OLLAMA_HOST)
        ollama_ok = True
    except Exception:
        ollama_ok = False

    kokoro_summary = kokoro_service.active_device_summary()
    return {
        "offline_mode": True,
        "cloud_calls_made": 0,
        "tier": decision.tier.value,
        "usable_gpu": decision.usable_gpu,
        "cpu_cores": hw.cpu_cores_logical or hw.cpu_cores_physical,
        "cpu_percent": round(float(cpu_pct), 1),
        "ram": {
            "total_gb": round(vm.total / (1024**3), 2),
            "used_gb": round(vm.used / (1024**3), 2),
            "percent": round(float(vm.percent), 1),
        },
        "gpu": gpu_detail,
        "ollama": {
            "reachable": ollama_ok,
            "host": settings.OLLAMA_HOST,
            "active_model": (
                settings.OLLAMA_MODEL_TIER_A
                if decision.tier.value == "A"
                else settings.OLLAMA_MODEL_TIER_B
            ),
            "dynamic_num_ctx": settings.OLLAMA_DYNAMIC_NUM_CTX,
            "installed_models": installed_models,
            "running_models": running_models,
        },
        "tts": {
            "configured_kokoro_device": kokoro_summary["configured_device"],
            "cached_pipelines": kokoro_summary["cached_pipelines"],
            "resident_engines": runtime.cached_engine_names(),
        },
        "stt_engine": active_stt_engine_label(),
    }


@router.post(
    "/transcribe",
    summary="Offline local voice-to-text transcription for Copilot Voice Q&A",
)
async def transcribe_voice_query(
    current_user: CurrentUser,
    file: UploadFile = File(...),
) -> dict:
    """Transcribe a locally recorded WAV clip completely offline."""
    from app.services.speech_to_text import SpeechToTextUnavailableError, transcribe_wav_bytes

    data = await file.read()
    try:
        text, engine = transcribe_wav_bytes(data)
    except SpeechToTextUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    return {"text": text, "engine": engine}
