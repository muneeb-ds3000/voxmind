"""One-time code issuance and verification (frontend brief §7).

All four timing rules live here, in one place, so the three flows cannot drift
apart: **10-minute expiry, 60-second resend cooldown, 5 attempts per code, then
a 15-minute lockout** (brief §7.0 Q10 — every value configurable, never
hard-coded in the frontend, which displays what the API reports).

The service returns structured results rather than raising HTTP errors; the
route layer maps them to responses. That keeps this module testable without a
request and lets the same outcome mean different things per flow — a wrong code
is a 400 when verifying an email, but must never distinguish "no such account"
during a password reset.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from enum import Enum

from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.security import generate_otp_code, hash_otp_code, verify_otp_code
from app.crud import otp as otp_crud
from app.models.enums import OtpPurpose
from app.models.otp_code import OtpCode


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _seconds_until(moment: datetime) -> int:
    """Whole seconds remaining until ``moment`` (never negative)."""
    return max(0, math.ceil((moment - _now()).total_seconds()))


class OtpError(Exception):
    """Base class for issuance refusals that the route turns into a 429."""

    def __init__(self, message: str, retry_after: int) -> None:
        super().__init__(message)
        self.message = message
        self.retry_after = retry_after


class ResendCooldownError(OtpError):
    """A code was requested again inside the cooldown window."""


class LockedOutError(OtpError):
    """The attempt limit was exhausted; this flow is locked for a while."""


@dataclass(frozen=True)
class IssueResult:
    """The outcome of issuing a code.

    ``code`` is the plaintext, returned **only** so the caller can hand it to
    the delivery transport. It is never stored and never leaves in a response.
    """

    code: str
    expires_at: datetime
    expires_in: int
    resend_available_in: int


class VerifyOutcome(str, Enum):
    OK = "OK"
    INVALID = "INVALID"          # wrong code, attempts remain
    EXPIRED = "EXPIRED"          # right flow, code past its TTL
    LOCKED = "LOCKED"            # attempt limit exhausted
    NOT_FOUND = "NOT_FOUND"      # no live code for this flow at all


@dataclass(frozen=True)
class VerifyResult:
    outcome: VerifyOutcome
    attempts_remaining: int = 0
    retry_after: int = 0

    @property
    def ok(self) -> bool:
        return self.outcome is VerifyOutcome.OK


def issue(db: Session, email: str, purpose: OtpPurpose) -> IssueResult:
    """Generate, store, and return a fresh code for ``(email, purpose)``.

    Raises ``LockedOutError`` while a lockout is in force and
    ``ResendCooldownError`` inside the resend window. Any earlier live code for
    the same flow is superseded (see ``crud.otp.create``).
    """
    latest = otp_crud.get_latest(db, email, purpose)
    if latest is not None:
        _guard_lockout(latest)
        _guard_cooldown(latest)

    code = generate_otp_code(settings.OTP_LENGTH)
    expires = _now() + timedelta(minutes=settings.OTP_TTL_MINUTES)
    otp_crud.create(
        db,
        email=email,
        purpose=purpose,
        code_hash=hash_otp_code(code),
        expires_at=expires,
    )
    return IssueResult(
        code=code,
        expires_at=expires,
        expires_in=settings.OTP_TTL_MINUTES * 60,
        resend_available_in=settings.OTP_RESEND_COOLDOWN_SECONDS,
    )


def _guard_lockout(latest: OtpCode) -> None:
    locked_until = otp_crud.locked_until(latest)
    if locked_until is not None and locked_until > _now():
        raise LockedOutError(
            "Too many attempts. Request a new code shortly.",
            _seconds_until(locked_until),
        )


def _guard_cooldown(latest: OtpCode) -> None:
    ready_at = otp_crud.created_at(latest) + timedelta(
        seconds=settings.OTP_RESEND_COOLDOWN_SECONDS
    )
    if ready_at > _now():
        raise ResendCooldownError(
            "A code was just sent. Wait a moment before requesting another.",
            _seconds_until(ready_at),
        )


def verify(db: Session, email: str, purpose: OtpPurpose, code: str) -> VerifyResult:
    """Check a submitted code, consuming it on success and counting failures.

    A correct code is redeemed exactly once. A wrong one increments the attempt
    counter and, at the limit, kills the code and starts the lockout — so the
    million-value keyspace can only be probed five times per issued code.
    """
    latest = otp_crud.get_latest(db, email, purpose)
    if latest is not None:
        locked_until = otp_crud.locked_until(latest)
        if locked_until is not None and locked_until > _now():
            return VerifyResult(
                VerifyOutcome.LOCKED, retry_after=_seconds_until(locked_until)
            )

    active = otp_crud.get_active(db, email, purpose)
    if active is None:
        return VerifyResult(VerifyOutcome.NOT_FOUND)

    if otp_crud.expires_at(active) <= _now():
        # Spend it, so an expired code can't sit around absorbing attempts.
        otp_crud.consume(db, active)
        return VerifyResult(VerifyOutcome.EXPIRED)

    if not verify_otp_code(code, active.code_hash):
        lockout_until = _now() + timedelta(minutes=settings.OTP_LOCKOUT_MINUTES)
        updated = otp_crud.record_failed_attempt(
            db,
            active,
            max_attempts=settings.OTP_MAX_ATTEMPTS,
            lockout_until=lockout_until,
        )
        remaining = max(0, settings.OTP_MAX_ATTEMPTS - updated.attempts)
        if remaining == 0:
            return VerifyResult(
                VerifyOutcome.LOCKED,
                retry_after=settings.OTP_LOCKOUT_MINUTES * 60,
            )
        return VerifyResult(VerifyOutcome.INVALID, attempts_remaining=remaining)

    otp_crud.consume(db, active)
    return VerifyResult(VerifyOutcome.OK)
