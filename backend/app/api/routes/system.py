"""System endpoints — hardware tier reporting.

``GET /api/system/tier`` exposes the detected hardware tier.
"""

from __future__ import annotations

from pathlib import Path
import shutil

from fastapi import APIRouter, File, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import StreamingResponse

from app.api.deps import CurrentUser, FlexibleUser
from app.core.config import settings
from app.core.tiers import get_active_tier
from app.schemas.processing import TierInfo
from app.services import event_bus
from app.services.audio import segment_cache
from app.services.extraction import artifact_cache

router = APIRouter(prefix="/system", tags=["system"])


@router.get("/tier", response_model=TierInfo, summary="Detected hardware tier")
def get_tier(current_user: CurrentUser) -> TierInfo:
    """Return the active tier + flags + signals for this machine."""
    return TierInfo.from_decision(get_active_tier())


MAX_TRANSCRIBE_BYTES = 25 * 1024 * 1024


@router.post(
    "/transcribe",
    summary="Offline local voice-to-text transcription for Copilot Voice Q&A",
)
def transcribe_voice_query(
    current_user: CurrentUser,
    file: UploadFile = File(...),
) -> dict:
    """Transcribe a locally recorded WAV clip completely offline (runs in threadpool)."""
    from app.services.speech_to_text import SpeechToTextUnavailableError, transcribe_wav_bytes

    data = file.file.read(MAX_TRANSCRIBE_BYTES + 1)
    if len(data) > MAX_TRANSCRIBE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="Audio clip exceeds the 25 MB limit.",
        )
    try:
        text, engine = transcribe_wav_bytes(data)
    except SpeechToTextUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    return {"text": text, "engine": engine}


@router.get(
    "/events",
    summary="Multiplexed Server-Sent Events stream for live job progress & audio readiness",
)
async def stream_events(
    request: Request,
    current_user: FlexibleUser,
    max_events: int | None = Query(default=None, ge=1, le=500),
) -> StreamingResponse:
    """Push real-time job progress, queue state, and audio chunks over one SSE socket."""
    return StreamingResponse(
        event_bus.aiter_sse_events(
            request=request,
            user_id=current_user.id,
            max_events=max_events,
        ),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


def _voice_samples_stats() -> dict[str, int]:
    root = Path(settings.STORAGE_DIR).resolve() / "voice-samples"
    if not root.is_dir():
        return {"bytes": 0, "entries": 0}
    total_bytes = 0
    entries = 0
    for p in root.iterdir():
        if p.is_file():
            try:
                total_bytes += int(p.stat().st_size)
                entries += 1
            except OSError:
                pass
    return {"bytes": total_bytes, "entries": entries}


@router.get(
    "/cache",
    summary="Inspect disposable local cache footprint (TTS segments, extraction, voice previews)",
)
def get_cache_stats(_current_user: CurrentUser) -> dict:
    tts = segment_cache.cache_stats()
    ext = artifact_cache.cache_stats()
    samples = _voice_samples_stats()
    return {
        "total_bytes": tts["bytes"] + ext["bytes"] + samples["bytes"],
        "total_entries": tts["entries"] + ext["entries"] + samples["entries"],
        "tts_segments": tts,
        "extraction": ext,
        "voice_samples": samples,
    }


@router.delete(
    "/cache",
    summary="Clear disposable local audio & extraction caches to reclaim disk space",
)
def clear_local_caches(_current_user: CurrentUser) -> dict:
    before = get_cache_stats(_current_user)
    tts_removed = segment_cache.clear_cache()
    ext_removed = artifact_cache.clear_cache()
    samples_dir = Path(settings.STORAGE_DIR).resolve() / "voice-samples"
    samples_removed = 0
    if samples_dir.is_dir():
        samples_removed = sum(1 for p in samples_dir.iterdir() if p.is_file())
        shutil.rmtree(samples_dir, ignore_errors=True)
    after = get_cache_stats(_current_user)
    total_removed = tts_removed + ext_removed + samples_removed
    return {
        "freed_bytes": max(0, before["total_bytes"] - after["total_bytes"]),
        "cleared_entries": total_removed,
        "removed_entries": total_removed,
        "remaining_bytes": after["total_bytes"],
    }
