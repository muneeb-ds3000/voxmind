"""Email delivery — the one part of VoxMind that may touch the network.

Everything else in the system is local by design. This package exists solely for
the supervisor-mandated OTP verification (Impl. Ref. §5.9), and carries exactly
one email address and one six-digit code. No document content, extracted text,
summary, or audio is ever sent anywhere.
"""

from app.services.email.sender import (
    EmailDeliveryError,
    send_otp_email,
)

__all__ = ["EmailDeliveryError", "send_otp_email"]
