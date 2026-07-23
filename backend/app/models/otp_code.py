"""OtpCode ORM model — table ``otp_codes`` (frontend brief §7, §12.1).

One row per issued one-time code. The code itself is **never stored**: only a
keyed HMAC of it (see ``core.security.hash_otp_code``), so a database read alone
cannot reveal a live code.

The row is keyed by ``email`` rather than ``user_id`` on purpose — a code is
issued during signup *before* the account is usable, and during a password reset
for an address that may not exist at all (the endpoint must not reveal which).
Keying by email keeps all three flows on one table with one lookup.

Attempt accounting lives here too: ``attempts`` counts wrong guesses against
this specific code, and ``locked_until`` is set once the attempt limit is hit,
which gates *reissuing* for that email+purpose until it passes.
"""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import DateTime, Enum, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.models.enums import OtpPurpose


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class OtpCode(Base):
    __tablename__ = "otp_codes"

    id: Mapped[int] = mapped_column(primary_key=True)

    # Indexed: every lookup is (email, purpose), newest first.
    email: Mapped[str] = mapped_column(String(255), index=True, nullable=False)

    purpose: Mapped[OtpPurpose] = mapped_column(
        Enum(OtpPurpose, name="otppurpose"), nullable=False
    )

    # Keyed HMAC-SHA256 of the code — never the code itself.
    code_hash: Mapped[str] = mapped_column(String(128), nullable=False)

    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )

    # Wrong guesses against THIS code. At OTP_MAX_ATTEMPTS the code is dead and
    # ``locked_until`` is set.
    attempts: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )

    # Set when the code is successfully redeemed. A consumed code is never
    # accepted again, which is what makes redemption single-use.
    consumed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    # Set when the attempt limit is exhausted; blocks reissue until it passes.
    locked_until: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        server_default=func.now(),
    )

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return (
            f"<OtpCode id={self.id} email={self.email!r} "
            f"purpose={self.purpose} consumed={self.consumed_at is not None}>"
        )
