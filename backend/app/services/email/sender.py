"""OTP email delivery, with a fully offline console mode.

Two delivery modes, selected by ``OTP_DELIVERY`` (brief §7.2):

* ``smtp``    — real mail via ``smtplib``. Used in normal operation.
* ``console`` — the code is logged and appended to ``OTP_CONSOLE_FILE``. This
  exists so the entire verification flow can be demonstrated on a machine with
  no network at all, using the real screens and the real code path — only the
  transport changes. It is the demo safety net from brief §7.2.

``send_otp_email`` is the single seam the rest of the app calls, so tests never
open a socket and the route layer never learns which transport is configured.
"""

from __future__ import annotations

import logging
import smtplib
from datetime import datetime, timezone
from email.message import EmailMessage
from pathlib import Path

from app.core.config import settings
from app.models.enums import OtpPurpose

logger = logging.getLogger(__name__)


class EmailDeliveryError(RuntimeError):
    """Raised when a message could not be handed to the transport."""


# What each code is for, in the user's language. The subject lines match the
# copy on the screen that is waiting for the code.
_PURPOSE_COPY: dict[OtpPurpose, tuple[str, str]] = {
    OtpPurpose.SIGNUP_VERIFY: (
        "Verify your VoxMind email",
        "Use this code to finish setting up your VoxMind account.",
    ),
    OtpPurpose.PASSWORD_RESET: (
        "Reset your VoxMind password",
        "Use this code to set a new password for your VoxMind account.",
    ),
    OtpPurpose.PASSWORD_CHANGE: (
        "Confirm your VoxMind password change",
        "Use this code to confirm the password change you started in VoxMind.",
    ),
}


def send_otp_email(email: str, code: str, purpose: OtpPurpose) -> None:
    """Deliver a one-time code. Raises ``EmailDeliveryError`` on failure."""
    subject, intro = _PURPOSE_COPY[purpose]
    body = _build_body(code, intro)

    if settings.OTP_DELIVERY == "console":
        _deliver_to_console(email, subject, code, purpose)
        return
    _deliver_via_smtp(email, subject, body)


def _build_body(code: str, intro: str) -> str:
    minutes = settings.OTP_TTL_MINUTES
    return (
        f"{intro}\n\n"
        f"    {code}\n\n"
        f"The code expires in {minutes} minutes. If you didn't ask for it, "
        f"you can ignore this message — nothing will change.\n\n"
        f"— VoxMind\n"
    )


def _deliver_to_console(
    email: str, subject: str, code: str, purpose: OtpPurpose
) -> None:
    """Write the code to the log and a local file (offline demo mode)."""
    logger.info("[OTP console] %s -> %s (%s): %s", subject, email, purpose.value, code)
    line = (
        f"{datetime.now(timezone.utc).isoformat()}\t{purpose.value}\t{email}\t{code}\n"
    )
    try:
        path = Path(settings.OTP_CONSOLE_FILE)
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as fh:
            fh.write(line)
    except OSError:
        # The log line above already carries the code, so a write failure must
        # not fail the request — console mode is a convenience, not a transport.
        logger.warning("Could not append to %s", settings.OTP_CONSOLE_FILE)


def _deliver_via_smtp(email: str, subject: str, body: str) -> None:
    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = settings.SMTP_FROM
    message["To"] = email
    message.set_content(body)

    try:
        with smtplib.SMTP(
            settings.SMTP_HOST,
            settings.SMTP_PORT,
            timeout=settings.SMTP_TIMEOUT_SECONDS,
        ) as server:
            if settings.SMTP_STARTTLS:
                server.starttls()
            if settings.SMTP_USER:
                server.login(settings.SMTP_USER, settings.SMTP_PASSWORD)
            server.send_message(message)
    except (smtplib.SMTPException, OSError) as exc:
        # Log the real cause server-side; callers surface only a short, safe
        # message to the user (FR-21).
        logger.exception("SMTP delivery failed for %s", email)
        raise EmailDeliveryError("Could not send the verification email.") from exc
