"""Authentication routes: signup, OTP verification, login, password reset.

Signup no longer returns a token. An account starts unverified and cannot log in
at all until the mailed code is redeemed (brief §7.0 Q8/Q9) — there is no
partial, half-authenticated state to reason about. ``POST /verify-email`` is the
only place a token is issued for a new account.

Anti-enumeration is applied where it buys something: ``/forgot-password`` always
answers 202 with the same body, whether or not the address exists. ``/signup``
still answers 409 for a taken email, because a signup form has to tell you that
to be usable — so ``/resend-otp`` reporting a cooldown reveals nothing that
``/signup`` did not already.
"""

from __future__ import annotations

import os
from typing import Annotated

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    HTTPException,
    Request,
    status,
)
from fastapi.security import OAuth2PasswordRequestForm

from app.api.deps import CurrentUser, DbSession
from app.api.otp_http import (
    clear_login_failures,
    enforce_login_rate_limit,
    enforce_rate_limit,
    enforce_verify_rate_limit,
    invalid_code,
    issue_and_send,
    raise_for_verify_failure,
    record_login_failure,
)
from app.core.config import settings
from app.core.security import (
    create_access_token,
    create_media_token,
    generate_recovery_key,
    hash_recovery_key,
    verify_recovery_key,
)
from app.crud import user as user_crud
from app.models.enums import OtpPurpose
from app.schemas.otp import (
    AuthConfigResponse,
    ForgotPasswordRequest,
    OtpStatusResponse,
    RecoveryResetPasswordRequest,
    RecoveryResetPasswordResponse,
    ResendOtpRequest,
    ResetPasswordRequest,
    SignupResponse,
    VerifyEmailRequest,
)
from app.schemas.token import MediaToken, Token
from app.schemas.user import UserCreate, UserRead
from app.services.auth import otp_service

router = APIRouter(prefix="/auth", tags=["auth"])

# Identical for every caller, so it can never be read as "this address exists".
_FORGOT_PASSWORD_DETAIL = (
    "If an account exists for that address, we've sent it a code."
)


@router.get(
    "/config",
    response_model=AuthConfigResponse,
    summary="Read auth capabilities (OTP vs 100% local recovery)",
)
def read_auth_config() -> AuthConfigResponse:
    """Tell clients whether email OTP is active or local recovery key mode is used."""
    return AuthConfigResponse(
        otp_enabled=settings.AUTH_OTP_ENABLED,
        recovery_key_enabled=True,
        desktop_mode=os.environ.get("VOXMIND_DESKTOP_MODE", "").strip() == "1",
    )


@router.post(
    "/signup",
    response_model=SignupResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Create an account and send a verification code",
)
def signup(
    data: UserCreate,
    db: DbSession,
    request: Request,
    background_tasks: BackgroundTasks,
) -> SignupResponse:
    """Register a new user and mail them a verification code.

    Responds ``202`` with **no token** — the account is not usable yet. ``409``
    if the email is already registered.
    """
    if user_crud.get_by_email(db, str(data.email)) is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists.",
        )

    otp_required = settings.AUTH_OTP_ENABLED
    recovery_key = generate_recovery_key()
    user = user_crud.create(
        db,
        data,
        is_verified=not otp_required,
        recovery_key_hash=hash_recovery_key(recovery_key),
    )

    if not otp_required:
        # Demo/desktop local fallback: account is usable immediately; return the
        # one-time local recovery key so password recovery works 100% offline.
        return SignupResponse(
            detail="Account created. Save your local recovery key and continue.",
            email=user.email,
            otp_required=False,
            recovery_key=recovery_key,
        )

    enforce_rate_limit(request)
    issued = issue_and_send(db, background_tasks, user.email, OtpPurpose.SIGNUP_VERIFY)
    return SignupResponse(
        detail="Account created. Check your email for the verification code.",
        email=user.email,
        otp_required=True,
        expires_in=issued.expires_in,
        resend_available_in=issued.resend_available_in,
        recovery_key=recovery_key,
    )


@router.post(
    "/verify-email",
    response_model=Token,
    summary="Verify an email address with its code and sign in",
)
def verify_email(data: VerifyEmailRequest, db: DbSession, request: Request) -> Token:
    """Redeem a signup code. This is where a new account's first token is issued."""
    enforce_verify_rate_limit(request)
    user = user_crud.get_by_email(db, str(data.email))
    if user is None:
        # The code can't be valid for an address with no account; answer exactly
        # as a wrong code would, so this isn't a membership oracle.
        raise invalid_code()

    if user.is_verified:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This email is already verified. You can sign in.",
        )

    result = otp_service.verify(
        db, user.email, OtpPurpose.SIGNUP_VERIFY, data.code
    )
    raise_for_verify_failure(result)

    user_crud.mark_verified(db, user)
    return Token(
        access_token=create_access_token(
            subject=user.id, token_version=user.token_version
        )
    )


@router.post(
    "/resend-otp",
    response_model=OtpStatusResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Send a fresh code for a pending flow",
)
def resend_otp(
    data: ResendOtpRequest,
    db: DbSession,
    request: Request,
    background_tasks: BackgroundTasks,
) -> OtpStatusResponse:
    """Reissue a code, subject to the cooldown and lockout.

    Accepts the two unauthenticated purposes. A password change resends through
    the authenticated endpoint instead, since it requires the current password.
    """
    if data.purpose is OtpPurpose.PASSWORD_CHANGE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Password-change codes are requested from your account settings.",
        )

    enforce_rate_limit(request)
    user = user_crud.get_by_email(db, str(data.email))

    # Only actually issue when it makes sense; the response body is the same
    # either way, and both numbers in it are static configuration.
    should_issue = user is not None and (
        data.purpose is OtpPurpose.PASSWORD_RESET or not user.is_verified
    )
    if should_issue:
        issue_and_send(db, background_tasks, user.email, data.purpose)

    return OtpStatusResponse(
        detail="If that address needs a code, we've sent one.",
        email=str(data.email),
        expires_in=settings.OTP_TTL_MINUTES * 60,
        resend_available_in=settings.OTP_RESEND_COOLDOWN_SECONDS,
    )


@router.post(
    "/forgot-password",
    response_model=OtpStatusResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Start a password reset",
)
def forgot_password(
    data: ForgotPasswordRequest,
    db: DbSession,
    request: Request,
    background_tasks: BackgroundTasks,
) -> OtpStatusResponse:
    """Mail a reset code. Always ``202`` with the same body — no enumeration.

    A caller inside the cooldown also gets this response rather than a 429: the
    previously mailed code is still live, so "we've sent it a code" stays true,
    and answering differently would turn the cooldown into an existence oracle.
    """
    enforce_rate_limit(request)
    user = user_crud.get_by_email(db, str(data.email))
    if user is not None:
        try:
            issue_and_send(
                db, background_tasks, user.email, OtpPurpose.PASSWORD_RESET
            )
        except HTTPException:
            # Cooldown or lockout: stay silent, per the docstring.
            pass

    return OtpStatusResponse(
        detail=_FORGOT_PASSWORD_DETAIL,
        email=str(data.email),
        expires_in=settings.OTP_TTL_MINUTES * 60,
        resend_available_in=settings.OTP_RESEND_COOLDOWN_SECONDS,
    )


@router.post("/reset-password", summary="Set a new password using a mailed code")
def reset_password(
    data: ResetPasswordRequest, db: DbSession, request: Request
) -> dict[str, str]:
    """Redeem a reset code and set the new password.

    Sessions already open elsewhere stay valid until their tokens expire
    (brief §7.0 Q12) — stateless JWT has nothing to revoke. The UI must not
    claim otherwise.
    """
    enforce_verify_rate_limit(request)
    user = user_crud.get_by_email(db, str(data.email))
    if user is None:
        raise invalid_code()

    result = otp_service.verify(
        db, user.email, OtpPurpose.PASSWORD_RESET, data.code
    )
    raise_for_verify_failure(result)

    user_crud.set_password(db, user, data.new_password)
    # A reset proves control of the address, so an unverified account becomes
    # verified here too — otherwise the user would be stuck in a loop.
    if not user.is_verified:
        user_crud.mark_verified(db, user)
    return {"detail": "Password changed. Sign in with your new password."}


@router.post(
    "/reset-password-recovery",
    response_model=RecoveryResetPasswordResponse,
    summary="Reset password offline using a local recovery key",
)
def reset_password_with_recovery(
    data: RecoveryResetPasswordRequest,
    db: DbSession,
    request: Request,
) -> RecoveryResetPasswordResponse:
    """Verify the user's offline recovery key, update password, and rotate key."""
    enforce_rate_limit(request)
    user = user_crud.get_by_email(db, str(data.email))
    if (
        user is None
        or not user.is_active
        or not user.recovery_key_hash
        or not verify_recovery_key(data.recovery_key, user.recovery_key_hash)
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid email or recovery key.",
        )

    user_crud.set_password(db, user, data.new_password)
    new_key = generate_recovery_key()
    user_crud.set_recovery_key_hash(db, user, hash_recovery_key(new_key))
    if not user.is_verified:
        user_crud.mark_verified(db, user)

    return RecoveryResetPasswordResponse(
        detail="Password reset. Save your new recovery key and sign in.",
        new_recovery_key=new_key,
    )


@router.post("/login", response_model=Token, summary="Log in (OAuth2 password flow)")
def login(
    form_data: Annotated[OAuth2PasswordRequestForm, Depends()],
    db: DbSession,
    request: Request,
) -> Token:
    """OAuth2 password flow: ``username`` is the email, ``password`` the password.

    Returns a JWT on success and ``401`` for bad credentials. An unverified
    account gets ``403`` with a machine-readable ``EMAIL_NOT_VERIFIED`` code, so
    the frontend can route to the verification screen instead of showing a dead
    error the user has no way to act on.
    """
    enforce_login_rate_limit(request, form_data.username)
    user = user_crud.authenticate(db, form_data.username, form_data.password)
    if user is None:
        record_login_failure(request, form_data.username)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    clear_login_failures(request, form_data.username)
    if not user.is_verified:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "EMAIL_NOT_VERIFIED",
                "message": "Verify your email to finish setting up your account.",
                "email": user.email,
            },
        )

    # Embeds the user's current token_version so this session can be revoked in
    # bulk later (§5.11).
    token = create_access_token(subject=user.id, token_version=user.token_version)
    return Token(access_token=token)


@router.post(
    "/refresh",
    response_model=Token,
    summary="Issue a fresh access token for an active authenticated session",
)
def refresh_token(current_user: CurrentUser) -> Token:
    """Sliding session renewal while the desktop user is active or running jobs."""
    token = create_access_token(
        subject=current_user.id,
        token_version=current_user.token_version,
    )
    return Token(access_token=token)


@router.post(
    "/media-token",
    response_model=MediaToken,
    summary="Issue a short-lived media-scoped token for previews and streaming audio",
)
def issue_media_token(current_user: CurrentUser) -> MediaToken:
    """Issue a short-lived JWT strictly scoped to read-only media/preview routes."""
    ttl = max(30, int(settings.MEDIA_TOKEN_EXPIRE_SECONDS))
    token = create_media_token(
        subject=current_user.id,
        token_version=current_user.token_version,
    )
    return MediaToken(media_token=token, expires_in=ttl)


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


