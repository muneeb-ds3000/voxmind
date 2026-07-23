"""Authentication services beyond the core primitives — currently OTP issuance
and verification for the three flows recorded in Impl. Ref. §5.9.
"""

from app.services.auth.otp_service import (
    LockedOutError,
    OtpError,
    ResendCooldownError,
    VerifyOutcome,
    VerifyResult,
    issue,
    verify,
)

__all__ = [
    "OtpError",
    "ResendCooldownError",
    "LockedOutError",
    "VerifyOutcome",
    "VerifyResult",
    "issue",
    "verify",
]
