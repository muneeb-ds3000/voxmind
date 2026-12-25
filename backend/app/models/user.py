"""User ORM model.

Exact columns per the brief and Implementation Reference §5.5:
``id``, ``name``, ``email`` (unique, indexed), ``hashed_password``,
``role`` (default "user"), ``is_active`` (default true), ``created_at``
(timezone-aware), plus ``is_verified`` / ``verified_at`` added for the
supervisor-mandated OTP email verification (Impl. Ref. §5.9).

The ``role`` column always holds "user" and gates nothing today; it exists only
so roles could be added later without a redesign. Column types are deliberately
generic so the same model runs on Postgres unchanged.
"""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import (
    Boolean,
    DateTime,
    Integer,
    String,
    Text,
    false,
    func,
    text,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


def _utcnow() -> datetime:
    """Timezone-aware UTC now (portable Python-side default)."""
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)

    name: Mapped[str] = mapped_column(String(255), nullable=False)

    # Login identifier. Unique + indexed; verified via OTP (see is_verified).
    email: Mapped[str] = mapped_column(
        String(255), unique=True, index=True, nullable=False
    )

    # bcrypt hash only — plain text is never stored (SRS 2.4.6).
    hashed_password: Mapped[str] = mapped_column(String(255), nullable=False)

    # Single human role today; present for future-proofing, gates nothing.
    role: Mapped[str] = mapped_column(
        String(50), nullable=False, default="user", server_default="user"
    )

    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=true()
    )

    # Email verification (frontend brief §7 / Impl. Ref. §5.9). Sections 5.3–5.4
    # recorded auth as 100% offline with no email verification; that decision is
    # overridden by supervisor request, scoped to three flows. An unverified
    # account cannot log in at all (brief §7.0 Q8) — there is no partial state.
    # Defaults false so existing rows keep the stricter setting explicitly; the
    # migration backfills already-registered users to true.
    is_verified: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    # Optional profile picture, stored as a path RELATIVE to STORAGE_DIR — never
    # an absolute path and never a public URL, so avatars follow the same rule as
    # every other user file (SRS 2.4.6/2.4.7) and are served only through an
    # authenticated endpoint. NULL means "use the generated initials", which stays
    # the default and the offline-safe fallback (§5.12).
    avatar_path: Mapped[str | None] = mapped_column(String(512), nullable=True)

    # Preferred narration voice (a Kokoro voice id — see audio/tts/voices.py).
    #
    # NULL means "whatever the default is", which keeps the choice a preference
    # rather than a snapshot: change the default in a later version and everyone
    # who never expressed an opinion moves with it. Unknown ids fall back rather
    # than fail, so retiring a voice cannot strand an account.
    tts_voice: Mapped[str | None] = mapped_column(String(32), nullable=True)

    # Skip section labels the heading above already covered, when narrating.
    #
    # A preference rather than a per-request flag, for the same reason
    # ``tts_voice`` is one: audio is generated from several entry points (the
    # endpoint, a regenerate, job recovery after a restart) and a listening
    # choice that only some of them honour is a bug waiting to happen.
    #
    # NOT NULL with a default, because "no opinion" and "off" would otherwise be
    # indistinguishable, and this defaults to on.
    tts_skip_redundant_headings: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=true()
    )

    # JSON object mapping custom pronunciation terms -> spoken form (e.g. {"PyTorch": "pie torch"}).
    tts_custom_lexicon: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Code-block TTS narration mode: "ai" (default spoken explanation) or "fast" (deterministic cue).
    tts_code_narration_mode: Mapped[str] = mapped_column(
        String(16), nullable=False, default="ai", server_default="ai"
    )

    # Preferred local TTS engine mode: "kokoro" (studio ONNX default) or "piper_turbo" (ultra-fast CPU).
    tts_engine_mode: Mapped[str] = mapped_column(
        String(24), nullable=False, default="kokoro", server_default="kokoro"
    )

    # Narration prosody style: "auto" (story/play auto-detect), "standard", or "story".
    tts_narration_style: Mapped[str] = mapped_column(
        String(16), nullable=False, default="auto", server_default="auto"
    )

    # Opt-in Fast Mode for Tiers A/B: routes LLM tasks to lighter local weights
    # (Tier B Qwen 3.5 4B or Tier C Qwen 3.5 2B on Tier A; Tier C on Tier B).
    ai_fast_mode: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    ai_fast_mode_tier: Mapped[str | None] = mapped_column(String(8), nullable=True)

    # Bcrypt hash of the user's offline Local Recovery Key (never plaintext).
    recovery_key_hash: Mapped[str | None] = mapped_column(String(255), nullable=True)

    # Makes stateless JWTs revocable in bulk (§5.11).
    #
    # §5.2 chose stateless tokens deliberately, and the price is that a token
    # stays valid until it expires — so changing your password signed you out of
    # the current device only, while a token on another machine kept working.
    # Every token embeds the version it was minted under; bumping this column
    # invalidates all of them at once, which is what a password change should do.
    #
    # A counter rather than a timestamp: it cannot collide with tokens issued in
    # the same second, and it needs no clock-skew tolerance.
    token_version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )

    # Timezone-aware. Python-side default guarantees an aware value on every
    # backend; server_default also records a DB-level default for portability.
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        server_default=func.now(),
    )

    @property
    def has_avatar(self) -> bool:
        """Whether a custom picture is set (§5.12).

        Read by ``UserRead`` via ``from_attributes``, so the API exposes the fact
        that one exists without ever exposing its on-disk path.
        """
        return bool(self.avatar_path)

    @property
    def has_recovery_key(self) -> bool:
        """Whether an offline local recovery key hash is configured."""
        return bool(self.recovery_key_hash)

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"<User id={self.id} email={self.email!r} role={self.role!r}>"
