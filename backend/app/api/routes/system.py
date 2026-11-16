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
