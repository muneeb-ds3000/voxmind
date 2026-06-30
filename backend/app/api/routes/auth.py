"""Authentication routes: signup, login, logout, current-user."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordRequestForm

from app.api.deps import CurrentUser, DbSession
from app.core.security import create_access_token
from app.crud import user as user_crud
from app.schemas.token import Token
from app.schemas.user import UserCreate, UserRead

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post(
    "/signup",
    response_model=UserRead,
    status_code=status.HTTP_201_CREATED,
    summary="Create a new user account",
)
def signup(data: UserCreate, db: DbSession) -> UserRead:
    """Register a new user. Returns the user **without** the password hash.

    Responds ``409`` if the email is already registered.
    """
    if user_crud.get_by_email(db, str(data.email)) is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists.",
        )
    user = user_crud.create(db, data)
    return UserRead.model_validate(user)


@router.post("/login", response_model=Token, summary="Log in (OAuth2 password flow)")
def login(
    form_data: Annotated[OAuth2PasswordRequestForm, Depends()],
    db: DbSession,
) -> Token:
    """OAuth2 password flow: ``username`` is the email, ``password`` the password.

    Returns a JWT access token on success, ``401`` otherwise.
    """
    user = user_crud.authenticate(db, form_data.username, form_data.password)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    token = create_access_token(subject=user.id)
    return Token(access_token=token)


@router.post("/logout", summary="Log out (no-op; client discards the token)")
def logout(current_user: CurrentUser) -> dict[str, str]:
    """Stateless JWT logout.

    There is no server-side session to destroy — the client simply discards its
    token. This endpoint exists for tidiness and to acknowledge the action.
    """
    return {"detail": "Logged out. Please discard your access token."}


@router.get("/me", response_model=UserRead, summary="Current authenticated user")
def read_me(current_user: CurrentUser) -> UserRead:
    """Return the user identified by the bearer token (validates the JWT)."""
    return UserRead.model_validate(current_user)
