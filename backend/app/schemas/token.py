"""Token schemas for the OAuth2 password flow."""

from __future__ import annotations

from pydantic import BaseModel


class Token(BaseModel):
    """Response body for a successful login."""

    access_token: str
    token_type: str = "bearer"


class TokenPayload(BaseModel):
    """Decoded JWT claims we care about. ``sub`` carries the user id."""

    sub: str | None = None
