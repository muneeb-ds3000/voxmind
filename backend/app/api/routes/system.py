"""System endpoints — hardware tier reporting.

``GET /api/system/tier`` exposes the detected hardware tier.
"""

from __future__ import annotations

from fastapi import APIRouter

from app.api.deps import CurrentUser
from app.core.tiers import get_active_tier
from app.schemas.processing import TierInfo

router = APIRouter(prefix="/system", tags=["system"])


@router.get("/tier", response_model=TierInfo, summary="Detected hardware tier")
def get_tier(current_user: CurrentUser) -> TierInfo:
    """Return the active tier + flags + signals for this machine."""
    return TierInfo.from_decision(get_active_tier())
