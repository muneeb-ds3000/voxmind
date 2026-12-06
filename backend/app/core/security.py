"""Security primitives: bcrypt password hashing, OTP codes, and JWT create/decode.

This module is the single source of truth for:
  * the 72-byte bcrypt input cap (brief / Impl. Reference §5.2),
  * how one-time codes are generated and hashed (frontend brief §7), and
  * how JWTs are signed and validated (PyJWT, HS256, ``sub`` = user id).

Plain-text passwords are never stored or returned anywhere (SRS 2.4.6).
No network calls — all cryptography is local.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone

import bcrypt
import jwt
from jwt import InvalidTokenError

from app.core.config import settings

# bcrypt only considers the first 72 bytes of input; we truncate explicitly so
# behaviour is well-defined and never raises on long passwords.
_BCRYPT_MAX_BYTES = 72


def _to_truncated_bytes(password: str) -> bytes:
    """Encode to UTF-8 and cap at bcrypt's 72-byte limit."""
    return password.encode("utf-8")[:_BCRYPT_MAX_BYTES]


def hash_password(password: str) -> str:
    """Return a bcrypt hash for ``password`` (input capped at 72 bytes)."""
    hashed = bcrypt.hashpw(_to_truncated_bytes(password), bcrypt.gensalt())
    return hashed.decode("utf-8")


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Check a plain password against a stored bcrypt hash."""
    try:
        return bcrypt.checkpw(
            _to_truncated_bytes(plain_password),
            hashed_password.encode("utf-8"),
        )
    except (ValueError, TypeError):
        # Malformed/empty stored hash — treat as a failed check, never crash.
        return False


def generate_otp_code(length: int | None = None) -> str:
    """Generate a cryptographically random numeric OTP of ``length`` digits.

    Uses ``secrets`` (not ``random``) — these codes gate account access, so the
    generator must not be predictable from prior outputs. Leading zeros are
    preserved, so every code is exactly ``length`` characters.
    """
    digits = length if length is not None else settings.OTP_LENGTH
    upper = 10**digits
    return str(secrets.randbelow(upper)).zfill(digits)


def hash_otp_code(code: str) -> str:
    """Return a keyed HMAC-SHA256 of an OTP code, for storage.

    Deliberately **not** bcrypt, which is what passwords use. A six-digit code
    has only a million possible values, so an unkeyed hash — however slow — is
    brute-forceable by anyone who reads the table. Keying the digest with
    ``SECRET_KEY`` means the stored value is worthless without the application
    secret, which is the property that actually matters here. It is also fast,
    which keeps verification cheap on the rate-limited path.
    """
    return hmac.new(
        settings.SECRET_KEY.encode("utf-8"),
        code.strip().encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def verify_otp_code(code: str, code_hash: str) -> bool:
    """Constant-time comparison of a submitted code against its stored HMAC."""
    return hmac.compare_digest(hash_otp_code(code), code_hash)


# Claim carrying the user's ``token_version`` at issue time (§5.11). Tokens whose
# version no longer matches the user row are rejected, which is what lets a
# password change sign every device out despite the tokens being stateless.
TOKEN_VERSION_CLAIM = "tv"
TOKEN_SCOPE_CLAIM = "scope"
SCOPE_ACCESS = "access"
SCOPE_MEDIA = "media"


def create_access_token(
    subject: str | int,
    expires_delta: timedelta | None = None,
    token_version: int | None = None,
) -> str:
    """Create a signed JWT whose ``sub`` claim carries the user id.

    ``token_version`` is embedded as ``tv`` so the token can be invalidated in
    bulk later; omit it only where no user row exists to read it from.
    """
    expire = datetime.now(timezone.utc) + (
        expires_delta
        if expires_delta is not None
        else timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    )
    payload: dict = {
        "sub": str(subject),
        "exp": expire,
        "iat": datetime.now(timezone.utc),
        TOKEN_SCOPE_CLAIM: SCOPE_ACCESS,
    }
    if token_version is not None:
        payload[TOKEN_VERSION_CLAIM] = token_version
    return jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


def create_media_token(
    subject: str | int,
    expires_delta: timedelta | None = None,
    token_version: int | None = None,
) -> str:
    """Create a short-lived JWT scoped strictly to read-only media URLs."""
    expire = datetime.now(timezone.utc) + (
        expires_delta
        if expires_delta is not None
        else timedelta(seconds=max(30, int(settings.MEDIA_TOKEN_EXPIRE_SECONDS)))
    )
    payload: dict = {
        "sub": str(subject),
        "exp": expire,
        "iat": datetime.now(timezone.utc),
        TOKEN_SCOPE_CLAIM: SCOPE_MEDIA,
    }
    if token_version is not None:
        payload[TOKEN_VERSION_CLAIM] = token_version
    return jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


def decode_access_token(token: str) -> dict | None:
    """Decode and validate a JWT. Returns the claims, or ``None`` if invalid.

    Signature, expiry, and format are all validated by PyJWT.
    """
    try:
        return jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.JWT_ALGORITHM],
        )
    except InvalidTokenError:
        return None


_RECOVERY_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"


def generate_recovery_key() -> str:
    """Generate a high-entropy 16-char offline recovery key (`VOX-XXXX-XXXX-XXXX-XXXX`)."""
    groups = [
        "".join(secrets.choice(_RECOVERY_ALPHABET) for _ in range(4))
        for _ in range(4)
    ]
    return "VOX-" + "-".join(groups)


def normalize_recovery_key(raw: str) -> str:
    """Normalize a user-entered recovery key (case-insensitive, hyphens/prefix optional)."""
    cleaned = "".join(ch for ch in raw.strip().upper() if ch.isalnum())
    if cleaned.startswith("VOX") and len(cleaned) > 3:
        cleaned = cleaned[3:]
    return cleaned


def hash_recovery_key(recovery_key: str) -> str:
    """Return a bcrypt hash of the normalized recovery key (never store plaintext)."""
    return hash_password(normalize_recovery_key(recovery_key))


def verify_recovery_key(plain_key: str, hashed_key: str) -> bool:
    """Verify a submitted recovery key against its stored bcrypt hash."""
    normalized = normalize_recovery_key(plain_key)
    if len(normalized) < 8:
        return False
    return verify_password(normalized, hashed_key)
