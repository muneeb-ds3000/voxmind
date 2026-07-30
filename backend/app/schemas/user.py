"""Pydantic schemas for users.

Request/response shapes only — never the storage model. ``UserRead`` is the
single public representation of a user and **deliberately omits**
``hashed_password`` so a password hash can never leave the API (SRS 2.4.6).

Password policy (brief / Impl. Reference §5.2): minimum 8 characters, no forced
complexity. The 72-byte bcrypt cap is enforced in ``core.security`` (the single
source of truth) so it stays correct in bytes rather than characters.
"""

from __future__ import annotations

from datetime import datetime, timezone

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

# Shared password constraint: min 8 chars, no complexity rules.
_Password = Field(..., min_length=8, description="Minimum 8 characters.")


class UserBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    email: EmailStr


class UserCreate(UserBase):
    """Signup request body."""

    password: str = _Password


class UserRead(UserBase):
    """Public user representation. Never includes the password hash."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    role: str
    is_active: bool
    # Email verification state (Impl. Ref. §5.9). The frontend gates the whole
    # /app area on this, so it must be on the canonical user shape.
    is_verified: bool
    # Whether a custom picture exists (§5.12). A boolean rather than the path: the
    # path is private and the client cannot fetch it directly anyway — it asks the
    # authenticated avatar endpoint. This just tells the UI whether to try.
    has_avatar: bool = False
    created_at: datetime

    @field_validator("created_at")
    @classmethod
    def _ensure_timezone_aware(cls, value: datetime) -> datetime:
        """Guarantee a timezone-aware (UTC) timestamp at the API boundary.

        SQLite has no native tz-aware type and returns naive values; we stored
        them as UTC, so attach UTC here. On Postgres the value is already aware
        and passes through unchanged.
        """
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value


class UserUpdate(BaseModel):
    """Profile update — only the display name is editable in v1."""

    name: str = Field(..., min_length=1, max_length=255)


class PasswordChangeRequest(BaseModel):
    """Step 1 of the change-password panel: prove you know the current password.

    Verifying it *before* mailing a code means an attacker at an unlocked
    machine cannot spam the owner's inbox with change requests.
    """

    current_password: str = Field(..., min_length=1)


class PasswordChange(BaseModel):
    """Step 3: the current password, the mailed code, and the new password.

    The current password is re-sent rather than trusted from step 1 — the steps
    are separate stateless requests, and re-checking it here means a code alone
    can never change a password (brief §7.0 Q11).

    ``code`` is optional at the schema level because the demo fallback
    (``AUTH_OTP_ENABLED=false``) has no way to deliver one. When OTP is on, the
    route treats a missing code exactly like a wrong one — so making it optional
    here weakens nothing.
    """

    current_password: str = Field(..., min_length=1)
    code: str | None = Field(default=None, min_length=4, max_length=12)
    new_password: str = _Password
