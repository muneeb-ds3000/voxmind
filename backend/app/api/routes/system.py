"""System endpoints — hardware tier reporting (Image Understanding module).

``GET /api/system/tier`` exposes the detected (or overridden) hardware tier, its
modifier flags, and the raw signals, for debugging and — later — the UI. It is
read-only and, like every protected endpoint, requires ``CurrentUser`` (SRS
2.3.25). The result is cached (§7.4), so hardware isn't re-probed per request.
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
