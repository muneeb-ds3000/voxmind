"""System endpoints — hardware tier reporting.

``GET /api/system/tier`` exposes the detected hardware tier.
"""

from __future__ import annotations

from fastapi import APIRouter, File, HTTPException, Query, UploadFile, status
from fastapi.responses import StreamingResponse

from app.api.deps import CurrentUser, FlexibleUser
from app.core.tiers import get_active_tier
from app.schemas.processing import TierInfo
from app.services import event_bus

router = APIRouter(prefix="/system", tags=["system"])


@router.get("/tier", response_model=TierInfo, summary="Detected hardware tier")
def get_tier(current_user: CurrentUser) -> TierInfo:
    """Return the active tier + flags + signals for this machine."""
    return TierInfo.from_decision(get_active_tier())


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

    data = file.file.read()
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
def stream_events(
    current_user: FlexibleUser,
    max_events: int | None = Query(default=None, ge=1, le=500),
) -> StreamingResponse:
    """Push real-time job progress, queue state, and audio chunks over one SSE socket."""
    return StreamingResponse(
        event_bus.iter_sse_events(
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
