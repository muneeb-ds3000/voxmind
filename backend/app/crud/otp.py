"""Data-access layer for one-time codes.

The only place that talks to the ORM for ``otp_codes`` (layering rule:
routes/services -> crud -> models). Every lookup is scoped to an
``(email, purpose)`` pair, so a code issued for one flow can never be found by
another.

SQLite returns naive datetimes; ``_aware`` reattaches UTC on read so every
comparison in the service layer is between two aware values.
"""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.models.enums import OtpPurpose
from app.models.otp_code import OtpCode


def _aware(value: datetime | None) -> datetime | None:
    """Attach UTC to naive timestamps (we always store UTC)."""
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def expires_at(code: OtpCode) -> datetime:
    return _aware(code.expires_at)  # type: ignore[return-value]


def locked_until(code: OtpCode) -> datetime | None:
    return _aware(code.locked_until)


def created_at(code: OtpCode) -> datetime:
    return _aware(code.created_at)  # type: ignore[return-value]


def get_latest(db: Session, email: str, purpose: OtpPurpose) -> OtpCode | None:
    """The most recently issued code for this flow, consumed or not.

    Used for the resend cooldown and the lockout check, both of which must see
    spent codes too — otherwise redeeming a code would reset the cooldown.
    """
    stmt = (
        select(OtpCode)
        .where(OtpCode.email == email, OtpCode.purpose == purpose)
        .order_by(OtpCode.created_at.desc(), OtpCode.id.desc())
        .limit(1)
    )
    return db.scalar(stmt)


def get_active(db: Session, email: str, purpose: OtpPurpose) -> OtpCode | None:
    """The newest unconsumed code for this flow (the one a submission checks)."""
    stmt = (
        select(OtpCode)
        .where(
            OtpCode.email == email,
            OtpCode.purpose == purpose,
            OtpCode.consumed_at.is_(None),
        )
        .order_by(OtpCode.created_at.desc(), OtpCode.id.desc())
        .limit(1)
    )
    return db.scalar(stmt)


def create(
    db: Session,
    *,
    email: str,
    purpose: OtpPurpose,
    code_hash: str,
    expires_at: datetime,
) -> OtpCode:
    """Issue a code, invalidating any earlier unconsumed one for this flow.

    Superseding old codes is what makes "Resend" unambiguous: exactly one code
    is ever live per (email, purpose), so a user who requests a second code can
    never accidentally succeed with the first.
    """
    invalidate_unconsumed(db, email, purpose)
    code = OtpCode(
        email=email,
        purpose=purpose,
        code_hash=code_hash,
        expires_at=expires_at,
    )
    db.add(code)
    db.commit()
    db.refresh(code)
    return code


def invalidate_unconsumed(db: Session, email: str, purpose: OtpPurpose) -> None:
    """Mark every live code for this flow as spent (without redeeming it)."""
    db.execute(
        update(OtpCode)
        .where(
            OtpCode.email == email,
            OtpCode.purpose == purpose,
            OtpCode.consumed_at.is_(None),
        )
        .values(consumed_at=datetime.now(timezone.utc))
    )
    db.commit()


def record_failed_attempt(
    db: Session, code: OtpCode, *, max_attempts: int, lockout_until: datetime
) -> OtpCode:
    """Count a wrong guess; lock the flow out once the limit is reached."""
    code.attempts += 1
    if code.attempts >= max_attempts:
        code.locked_until = lockout_until
        code.consumed_at = datetime.now(timezone.utc)  # the code is dead
    db.add(code)
    db.commit()
    db.refresh(code)
    return code


def consume(db: Session, code: OtpCode) -> OtpCode:
    """Redeem a code so it can never be used again."""
    code.consumed_at = datetime.now(timezone.utc)
    db.add(code)
    db.commit()
    db.refresh(code)
    return code
