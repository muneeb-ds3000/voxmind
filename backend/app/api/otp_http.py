"""HTTP-layer plumbing shared by the three OTP flows.

The auth routes (signup, forgot password) and the users routes (change password)
both issue codes and both interpret verification results. This module holds that
translation — service outcome -> HTTP response — in one place so the three flows
cannot answer the same condition differently.

It lives in the API layer, not ``services``, precisely because it deals in
``HTTPException`` and rate-limit headers. ``services.auth.otp_service`` stays
transport-agnostic and returns plain results.
"""

from __future__ import annotations

from fastapi import BackgroundTasks, HTTPException, Request, status
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.rate_limit import SlidingWindowLimiter, client_ip
from app.models.enums import OtpPurpose
from app.services.auth import otp_service
from app.services.email import EmailDeliveryError, send_otp_email

# Throttles code issuance per client IP. See core.rate_limit for the honest
# boundary on what an in-process limiter does and does not protect against.
otp_limiter = SlidingWindowLimiter(
    limit=settings.OTP_RATE_LIMIT_PER_HOUR, window_seconds=3600
)


def enforce_rate_limit(request: Request) -> None:
    """429 when this client has asked for too many codes in the last hour."""
    allowed, retry_after = otp_limiter.check(client_ip(request))
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many code requests. Try again later.",
            headers={"Retry-After": str(retry_after)},
        )


def issue_and_send(
    db: Session,
    background_tasks: BackgroundTasks,
    email: str,
    purpose: OtpPurpose,
) -> otp_service.IssueResult:
    """Issue a code and queue its delivery. Raises 429 on cooldown/lockout.

    Delivery runs as a BackgroundTask so a slow or unreachable SMTP server never
    holds up the response — the code is already stored, so the user can enter it
    the moment it arrives.
    """
    try:
        issued = otp_service.issue(db, email, purpose)
    except otp_service.OtpError as exc:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=exc.message,
            headers={"Retry-After": str(exc.retry_after)},
        ) from exc

    background_tasks.add_task(_deliver, email, issued.code, purpose)
    return issued


def _deliver(email: str, code: str, purpose: OtpPurpose) -> None:
    """Background delivery. A transport failure must not crash the task."""
    try:
        send_otp_email(email, code, purpose)
    except EmailDeliveryError:
        # Already logged with its cause in the sender. The user sees the generic
        # "didn't get it? resend" affordance, which is the actionable path.
        pass


def raise_for_verify_failure(result: otp_service.VerifyResult) -> None:
    """Map a failed verification onto the response the OTP screen expects.

    Each branch carries a machine-readable ``code`` so the frontend can render
    the right state (§7.4) without parsing prose.
    """
    if result.ok:
        return

    if result.outcome is otp_service.VerifyOutcome.LOCKED:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail={
                "code": "OTP_LOCKED",
                "message": "Too many attempts. Request a new code.",
                "retry_after": result.retry_after,
            },
            headers={"Retry-After": str(result.retry_after)},
        )

    if result.outcome is otp_service.VerifyOutcome.EXPIRED:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "code": "OTP_EXPIRED",
                "message": "That code expired. Request a new one.",
            },
        )

    raise invalid_code(result.attempts_remaining)


def invalid_code(attempts_remaining: int = 0) -> HTTPException:
    """The wrong-code response, also used where a missing account must look
    identical to a bad code (so the endpoint isn't a membership oracle)."""
    return HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail={
            "code": "OTP_INVALID",
            "message": "That code isn't right.",
            "attempts_remaining": attempts_remaining,
        },
    )
