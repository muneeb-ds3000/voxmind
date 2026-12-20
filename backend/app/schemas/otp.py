"""Pydantic schemas for the OTP flows (frontend brief §7).

Every response that gates a screen's timers carries the numbers that screen
needs — ``expires_in``, ``resend_available_in``, ``attempts_remaining`` — so the
frontend renders what the API reports rather than duplicating the policy in two
places where they could drift (brief §7.4).
"""

from __future__ import annotations

from pydantic import BaseModel, EmailStr, Field

from app.models.enums import OtpPurpose

# A code is digits-only and its length is configurable; the bounds here are
# deliberately loose so changing OTP_LENGTH needs no schema edit.
_Code = Field(..., min_length=4, max_length=12)
_Password = Field(..., min_length=8, max_length=128, description="8 to 128 characters.")


class SignupResponse(BaseModel):
    """202 from ``POST /api/auth/signup`` — deliberately **no token**.

    A token is issued only once the address is proven (brief §7.0 Q9). When
    ``otp_required`` is false the demo fallback is active
    (``AUTH_OTP_ENABLED=false``): the account is already verified and the client
    should go straight to the login screen.
    """

    detail: str
    email: EmailStr
    otp_required: bool
    expires_in: int | None = None
    resend_available_in: int | None = None
    recovery_key: str | None = None


class AuthConfigResponse(BaseModel):
    """Auth capabilities so desktop/offline clients pick local flows seamlessly."""

    otp_enabled: bool
    recovery_key_enabled: bool
    desktop_mode: bool


class RecoveryResetPasswordRequest(BaseModel):
    """Offline password reset using the user's hashed local recovery key."""

    email: EmailStr
    recovery_key: str = Field(..., min_length=8, max_length=64)
    new_password: str = _Password


class RecoveryResetPasswordResponse(BaseModel):
    """Confirms offline reset and issues a fresh one-time recovery key."""

    detail: str
    new_recovery_key: str


class OtpStatusResponse(BaseModel):
    """202 for any "we've sent you a code" response."""

    detail: str
    email: EmailStr
    expires_in: int
    resend_available_in: int


class VerifyEmailRequest(BaseModel):
    email: EmailStr
    code: str = _Code


class ResendOtpRequest(BaseModel):
    email: EmailStr
    # Only the two flows an unauthenticated caller can be in. PASSWORD_CHANGE
    # resends through the authenticated endpoint, so it is not accepted here.
    purpose: OtpPurpose = OtpPurpose.SIGNUP_VERIFY


class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class ResetPasswordRequest(BaseModel):
    email: EmailStr
    code: str = _Code
    new_password: str = _Password
