"""Public contact endpoint (brief §5.4, §12.2).

The **only** unauthenticated write in the API, so it carries its own defences:
an IP rate limit and a honeypot field. Messages are stored locally rather than
forwarded to a mail service, which keeps the offline posture — the database is
the honest place for them. No admin UI is in scope; messages are read directly
from the database.
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request, status

from app.api.deps import DbSession
from app.core.config import settings
from app.core.rate_limit import SlidingWindowLimiter, client_ip
from app.crud import contact as contact_crud
from app.schemas.contact import ContactCreate, ContactResponse

router = APIRouter(prefix="/contact", tags=["contact"])

contact_limiter = SlidingWindowLimiter(
    limit=settings.CONTACT_RATE_LIMIT_PER_HOUR, window_seconds=3600
)

# One reply for every accepted submission, whether it was stored or silently
# dropped as spam. A bot must not be able to tell the difference.
_ACCEPTED = "Message sent. We'll get back to you."


@router.post(
    "",
    response_model=ContactResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Send a message from the public contact form",
)
def submit_contact_message(
    data: ContactCreate, db: DbSession, request: Request
) -> ContactResponse:
    """Store a contact submission. Public — no authentication required."""
    allowed, retry_after = contact_limiter.check(client_ip(request))
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many messages sent. Try again later.",
            headers={"Retry-After": str(retry_after)},
        )

    if data.website:
        # Honeypot tripped: accept and discard.
        return ContactResponse(detail=_ACCEPTED)

    contact_crud.create(db, data)
    return ContactResponse(detail=_ACCEPTED)
