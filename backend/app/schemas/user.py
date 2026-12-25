"""Pydantic schemas for users.

Request/response shapes only — never the storage model. ``UserRead`` is the
single public representation of a user and **deliberately omits**
``hashed_password`` so a password hash can never leave the API (SRS 2.4.6).

Password policy (brief / Impl. Reference §5.2): minimum 8 characters, no forced
complexity. The 72-byte bcrypt cap is enforced in ``core.security`` (the single
source of truth) so it stays correct in bytes rather than characters.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

from app.services.audio.tts import voices

# Shared password constraint: min 8 chars, no complexity rules.
_Password = Field(..., min_length=8, max_length=128, description="8 to 128 characters.")


class UserBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    email: EmailStr


class UserCreate(UserBase):
    """Signup request body."""

    password: str = _Password


class UserRead(UserBase):
    """Public user representation. Never includes the password hash."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    role: str
    is_active: bool
    # Email verification state (Impl. Ref. §5.9). The frontend gates the whole
    # /app area on this, so it must be on the canonical user shape.
    is_verified: bool
    # Whether a custom picture exists (§5.12). A boolean rather than the path: the
    # path is private and the client cannot fetch it directly anyway — it asks the
    # authenticated avatar endpoint. This just tells the UI whether to try.
    has_avatar: bool = False
    has_recovery_key: bool = False
    # Saved narration voice, or None for "use the default". Sent as-is rather
    # than resolved, so the Settings UI can show "Default" as a real state
    # instead of silently pre-selecting a voice the user never chose.
    tts_voice: str | None = None
    # Whether narration skips section labels the heading above already covered.
    # Always a real boolean, never None — the column has a default, so there is
    # no "unset" state for the UI to represent.
    tts_skip_redundant_headings: bool = True
    tts_code_narration_mode: Literal["ai", "fast"] = "ai"
    tts_engine_mode: Literal["kokoro", "piper_turbo"] = "kokoro"
    tts_narration_style: Literal["auto", "standard", "story"] = "auto"
    ai_fast_mode: bool = False
    ai_fast_mode_tier: Literal["B", "C"] | None = None
    created_at: datetime

    @field_validator("created_at")
    @classmethod
    def _ensure_timezone_aware(cls, value: datetime) -> datetime:
        """Guarantee a timezone-aware (UTC) timestamp at the API boundary.

        SQLite has no native tz-aware type and returns naive values; we stored
        them as UTC, so attach UTC here. On Postgres the value is already aware
        and passes through unchanged.
        """
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value


class UserUpdate(BaseModel):
    """Profile update — display name and narration preferences."""

    name: str = Field(..., min_length=1, max_length=255)
    # Optional so a name-only PATCH keeps working unchanged. ``None`` means
    # "leave it alone", which is why clearing back to the default is expressed
    # by sending the default's id rather than by sending null.
    tts_voice: str | None = Field(default=None, max_length=32)
    # Same convention: ``None`` is "not part of this request". A boolean cannot
    # express that on its own, so the absent case has to be modelled explicitly
    # or every name-only PATCH would silently reset the preference to False.
    tts_skip_redundant_headings: bool | None = None
    tts_code_narration_mode: Literal["ai", "fast"] | None = None
    tts_engine_mode: Literal["kokoro", "piper_turbo"] | None = None
    tts_narration_style: Literal["auto", "standard", "story"] | None = None
    ai_fast_mode: bool | None = None
    ai_fast_mode_tier: Literal["B", "C"] | None = None

    @field_validator("tts_voice")
    @classmethod
    def _known_voice(cls, value: str | None) -> str | None:
        """Reject unknown ids at the edge.

        The synthesis path falls back silently for robustness, but accepting a
        bad id here would save a preference that never takes effect and leave
        the user wondering why the voice never changed.
        """
        if value is not None and not voices.is_valid(value):
            raise ValueError("Unknown voice.")
        return value


class VoiceOption(BaseModel):
    """One selectable narration voice."""

    id: str
    label: str
    sex: str
    accent: str


class PasswordChangeRequest(BaseModel):
    """Step 1 of the change-password panel: prove you know the current password.

    Verifying it *before* mailing a code means an attacker at an unlocked
    machine cannot spam the owner's inbox with change requests.
    """

    current_password: str = Field(..., min_length=1)


class PasswordChange(BaseModel):
    """Step 3: the current password, the mailed code, and the new password.

    The current password is re-sent rather than trusted from step 1 — the steps
    are separate stateless requests, and re-checking it here means a code alone
    can never change a password (brief §7.0 Q11).

    ``code`` is optional at the schema level because the demo fallback
    (``AUTH_OTP_ENABLED=false``) has no way to deliver one. When OTP is on, the
    route treats a missing code exactly like a wrong one — so making it optional
    here weakens nothing.
    """

    current_password: str = Field(..., min_length=1)
    code: str | None = Field(default=None, min_length=4, max_length=12)
    new_password: str = _Password


class RecoveryKeyRotateRequest(BaseModel):
    """Confirm current password before rotating the offline local recovery key."""

    current_password: str = Field(..., min_length=1)


class RecoveryKeyResponse(BaseModel):
    """Returned once when generating or rotating a local recovery key."""

    recovery_key: str
    detail: str


class PronunciationRule(BaseModel):
    """One custom pronunciation override (written term -> spoken form)."""

    term: str = Field(..., min_length=1, max_length=80)
    spoken: str = Field(..., min_length=1, max_length=120)

    @field_validator("term", "spoken")
    @classmethod
    def _strip_and_require_nonempty(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Value must not be blank.")
        return cleaned


class PronunciationLexiconResponse(BaseModel):
    """Saved custom pronunciation entries plus count of built-in tech defaults."""

    entries: list[PronunciationRule]
    defaults_count: int


class PronunciationLexiconUpdate(BaseModel):
    """Replace the user's custom pronunciation dictionary."""

    entries: list[PronunciationRule] = Field(default_factory=list, max_length=100)


class PronunciationPreviewRequest(BaseModel):
    """Sample text plus optional unsaved rules to test how TTS will read it."""

    text: str = Field(..., min_length=1, max_length=1000)
    entries: list[PronunciationRule] | None = Field(default=None, max_length=100)


class PronunciationPreviewResponse(BaseModel):
    """Result of running ``apply_phonetic_lexicon`` over sample text."""

    original: str
    spoken: str
