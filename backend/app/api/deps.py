"""Shared FastAPI dependencies.

``get_current_user`` is the single gate every protected endpoint depends on: it
decodes and validates the JWT and loads the user. A missing or invalid token
yields ``401`` (SRS 2.3.25). Per-user isolation is built on this — an endpoint
that depends on ``CurrentUser`` can only ever see the caller's own record
(SRS 2.4.7).
"""

from __future__ import annotations

from typing import Annotated

from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.security import (
    SCOPE_MEDIA,
    TOKEN_SCOPE_CLAIM,
    TOKEN_VERSION_CLAIM,
    decode_access_token,
)
from app.crud import user as user_crud
from app.db.session import get_db
from app.models.user import User

# tokenUrl (relative, no leading slash) powers Swagger's "Authorize" button and
# must match the login route path.
oauth2_scheme = OAuth2PasswordBearer(
    tokenUrl=f"{settings.API_PREFIX.lstrip('/')}/auth/login"
)

DbSession = Annotated[Session, Depends(get_db)]


def get_current_user(
    db: DbSession,
    token: Annotated[str, Depends(oauth2_scheme)],
) -> User:
    """Resolve the authenticated user from the bearer token, or raise 401."""
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )

    payload = decode_access_token(token)
    if payload is None or payload.get(TOKEN_SCOPE_CLAIM) == SCOPE_MEDIA:
        raise credentials_exception

    subject = payload.get("sub")
    if subject is None:
        raise credentials_exception

    try:
        user_id = int(subject)
    except (TypeError, ValueError):
        raise credentials_exception

    user = user_crud.get_by_id(db, user_id)
    if user is None or not user.is_active:
        raise credentials_exception

    # Bulk revocation (§5.11): a token minted before the user's version was
    # bumped is dead, even though its signature and expiry are still valid. This
    # is what makes a password change sign out OTHER devices too, which stateless
    # JWTs cannot otherwise do.
    #
    # Tokens issued before this claim existed carry no `tv`. Treating a missing
    # claim as stale is the safe reading: it costs those sessions one re-login,
    # and accepting it instead would leave a permanent bypass of revocation.
    if payload.get(TOKEN_VERSION_CLAIM) != user.token_version:
        raise credentials_exception

    return user


# Convenience alias for route signatures: `user: CurrentUser`.
CurrentUser = Annotated[User, Depends(get_current_user)]

oauth2_scheme_optional = OAuth2PasswordBearer(
    tokenUrl=f"{settings.API_PREFIX.lstrip('/')}/auth/login",
    auto_error=False,
)


def get_current_user_flexible(
    db: DbSession,
    header_token: Annotated[str | None, Depends(oauth2_scheme_optional)] = None,
    mt: str | None = None,
    token: str | None = None,
) -> User:
    """Authenticate via Bearer access JWT OR ``?mt=`` / ``?token=`` media-scoped JWT.

    Query-string auth strictly requires ``scope == "media"`` so full-session JWTs
    can never appear in media URLs or logs.
    """
    using_query = header_token is None
    raw_token = header_token or mt or token
    if not raw_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
            headers={"WWW-Authenticate": "Bearer"},
        )
    payload = decode_access_token(raw_token)
    if payload is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    scope = payload.get(TOKEN_SCOPE_CLAIM)
    if using_query and scope != SCOPE_MEDIA:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Query-string authentication requires a short-lived media token",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if not using_query and scope == SCOPE_MEDIA:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Media token cannot be used as a session bearer token",
            headers={"WWW-Authenticate": "Bearer"},
        )
    subject = payload.get("sub")
    if subject is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    try:
        user_id = int(subject)
    except (TypeError, ValueError):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    user = user_crud.get_by_id(db, user_id)
    if user is None or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found or inactive",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if payload.get(TOKEN_VERSION_CLAIM) != user.token_version:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token has been revoked",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


FlexibleUser = Annotated[User, Depends(get_current_user_flexible)]
