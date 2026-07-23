"""User self-management routes: view/update own profile, change password.

Every route here depends on ``CurrentUser``, so a user can only ever read or
modify their own record (per-user isolation, SRS 2.4.7).

Changing a password takes two requests, matching the three-step panel in the UI
(brief §7.3C): the first proves you know the current password and mails a code,
the second redeems that code and sets the new password. Requiring **both** means
neither a borrowed session nor an intercepted code is enough on its own.

The email address is deliberately read-only in v1 (brief §7.0 Q14): a verified
address is the account's proof of identity, and self-service changes would need
a re-verification flow this scope does not include.
"""

from __future__ import annotations

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, status

from app.api.deps import CurrentUser, DbSession
from app.api.otp_http import (
    enforce_rate_limit,
    issue_and_send,
    raise_for_verify_failure,
)
from app.core.config import settings
from app.core.security import verify_password
from app.crud import user as user_crud
from app.models.enums import OtpPurpose
from app.schemas.otp import OtpStatusResponse
from app.schemas.user import (
    PasswordChange,
    PasswordChangeRequest,
    UserRead,
    UserUpdate,
)
from app.services.auth import otp_service

router = APIRouter(prefix="/users", tags=["users"])


@router.get("/me", response_model=UserRead, summary="View own profile")
def get_my_profile(current_user: CurrentUser) -> UserRead:
    return UserRead.model_validate(current_user)


@router.patch("/me", response_model=UserRead, summary="Update own name")
def update_my_profile(
    data: UserUpdate, current_user: CurrentUser, db: DbSession
) -> UserRead:
    user = user_crud.update_name(db, current_user, data.name)
    return UserRead.model_validate(user)


@router.post(
    "/me/change-password/request",
    response_model=OtpStatusResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Step 1: confirm the current password and send a code",
)
def request_password_change(
    data: PasswordChangeRequest,
    current_user: CurrentUser,
    db: DbSession,
    request: Request,
    background_tasks: BackgroundTasks,
) -> OtpStatusResponse:
    """Verify the current password, then mail a confirmation code.

    Checking the password *before* sending means someone who finds an unlocked
    machine cannot flood the account owner's inbox. Returns ``400`` if it's wrong.
    """
    if not verify_password(data.current_password, current_user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect.",
        )

    enforce_rate_limit(request)
    issued = issue_and_send(
        db, background_tasks, current_user.email, OtpPurpose.PASSWORD_CHANGE
    )
    return OtpStatusResponse(
        detail="We've sent a confirmation code to your email.",
        email=current_user.email,
        expires_in=issued.expires_in,
        resend_available_in=issued.resend_available_in,
    )


@router.post(
    "/me/change-password",
    status_code=status.HTTP_200_OK,
    summary="Step 3: confirm with the code and set the new password",
)
def change_my_password(
    data: PasswordChange,
    current_user: CurrentUser,
    db: DbSession,
) -> dict[str, str]:
    """Re-check the current password, redeem the code, and set the new password.

    Returns ``400`` if the current password is wrong or the code is invalid or
    expired, and ``429`` once the attempt limit is exhausted. When
    ``AUTH_OTP_ENABLED`` is off, the code step is skipped entirely — the demo
    fallback has no way to deliver one.

    Other open sessions keep working (brief §7.0 Q12); see ``crud.user.set_password``.
    """
    if not verify_password(data.current_password, current_user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect.",
        )

    if settings.AUTH_OTP_ENABLED:
        result = otp_service.verify(
            db, current_user.email, OtpPurpose.PASSWORD_CHANGE, data.code or ""
        )
        raise_for_verify_failure(result)

    user_crud.set_password(db, current_user, data.new_password)
    return {"detail": "Password updated successfully."}
