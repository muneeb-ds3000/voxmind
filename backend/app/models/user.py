"""User ORM model.

Exact columns per the brief and Implementation Reference §5.5:
``id``, ``name``, ``email`` (unique, indexed), ``hashed_password``,
``role`` (default "user"), ``is_active`` (default true), ``created_at``
(timezone-aware), plus ``is_verified`` / ``verified_at`` added for the
supervisor-mandated OTP email verification (Impl. Ref. §5.9).

The ``role`` column always holds "user" and gates nothing today; it exists only
so roles could be added later without a redesign. Column types are deliberately
generic so the same model runs on Postgres unchanged.
"""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import Boolean, DateTime, String, false, func, true
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


def _utcnow() -> datetime:
    """Timezone-aware UTC now (portable Python-side default)."""
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)

    name: Mapped[str] = mapped_column(String(255), nullable=False)

    # Login identifier. Unique + indexed; verified via OTP (see is_verified).
    email: Mapped[str] = mapped_column(
        String(255), unique=True, index=True, nullable=False
    )

    # bcrypt hash only — plain text is never stored (SRS 2.4.6).
    hashed_password: Mapped[str] = mapped_column(String(255), nullable=False)

    # Single human role today; present for future-proofing, gates nothing.
    role: Mapped[str] = mapped_column(
        String(50), nullable=False, default="user", server_default="user"
    )

    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=true()
    )

    # Email verification (frontend brief §7 / Impl. Ref. §5.9). Sections 5.3–5.4
    # recorded auth as 100% offline with no email verification; that decision is
    # overridden by supervisor request, scoped to three flows. An unverified
    # account cannot log in at all (brief §7.0 Q8) — there is no partial state.
    # Defaults false so existing rows keep the stricter setting explicitly; the
    # migration backfills already-registered users to true.
    is_verified: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    # Timezone-aware. Python-side default guarantees an aware value on every
    # backend; server_default also records a DB-level default for portability.
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        server_default=func.now(),
    )

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"<User id={self.id} email={self.email!r} role={self.role!r}>"
