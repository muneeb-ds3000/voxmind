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


class PasswordChange(BaseModel):
    """Change-password request: verify the current password, then set the new."""

    current_password: str = Field(..., min_length=1)
    new_password: str = _Password
