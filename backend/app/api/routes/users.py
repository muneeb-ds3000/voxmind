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

from fastapi import (
    APIRouter,
    BackgroundTasks,
    File,
    HTTPException,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.responses import FileResponse

from app.api.deps import CurrentUser, DbSession
from app.api.otp_http import (
    enforce_rate_limit,
    issue_and_send,
    raise_for_verify_failure,
)
from app.core.config import settings
from app.core.security import generate_recovery_key, hash_recovery_key, verify_password
from app.crud import user as user_crud
from app.models.enums import OtpPurpose
from app.schemas.otp import OtpStatusResponse
from app.schemas.user import (
    PasswordChange,
    PasswordChangeRequest,
    PronunciationLexiconResponse,
    PronunciationLexiconUpdate,
    PronunciationPreviewRequest,
    PronunciationPreviewResponse,
    PronunciationRule,
    RecoveryKeyResponse,
    RecoveryKeyRotateRequest,
    UserRead,
    UserUpdate,
    VoiceOption,
)
from app.services.audio.speech_text import DEFAULT_PHONETIC_LEXICON, apply_phonetic_lexicon
from app.services import avatar as avatar_service
from app.services.audio import voice_sample
from app.services.audio.tts import voices
from app.services.auth import otp_service
from app.services.models.errors import ModelUnavailableError

router = APIRouter(prefix="/users", tags=["users"])


@router.get("/me", response_model=UserRead, summary="View own profile")
def get_my_profile(current_user: CurrentUser) -> UserRead:
    return UserRead.model_validate(current_user)


@router.get(
    "/me/voices",
    response_model=list[VoiceOption],
    summary="Narration voices available for audio",
)
def list_voices(_current_user: CurrentUser) -> list[VoiceOption]:
    """The selectable voices.

    Served from the backend rather than hardcoded in the UI because the voice
    catalogue is a property of the installed model, and the two must not be
    able to drift apart.
    """
    return [VoiceOption(**vars(v)) for v in voices.VOICES]


@router.get(
    "/me/voices/{voice_id}/sample",
    summary="A short spoken sample of one voice",
    response_class=Response,
)
def get_voice_sample(voice_id: str, current_user: CurrentUser) -> Response:
    """Let someone hear a voice before committing to it.

    Rendered once and cached on disk, so the first request costs about a second
    and the rest are file reads. Auth-gated like every other audio route, even
    though the content is not user data — an unauthenticated endpoint that runs
    a speech model on demand is a free denial-of-service.
    """
    if not voices.is_valid(voice_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Unknown voice."
        )
    try:
        path = voice_sample.get_or_render(voice_id)
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc

    return Response(
        content=path.read_bytes(),
        media_type="audio/wav",
        headers={"Cache-Control": "private, max-age=86400"},
    )


@router.patch("/me", response_model=UserRead, summary="Update own profile")
def update_my_profile(
    data: UserUpdate, current_user: CurrentUser, db: DbSession
) -> UserRead:
    from app.core.tiers import Tier, get_active_tier

    next_fast_enabled = (
        data.ai_fast_mode
        if data.ai_fast_mode is not None
        else bool(current_user.ai_fast_mode)
    )
    next_fast_tier = (
        data.ai_fast_mode_tier
        if data.ai_fast_mode_tier is not None
        else getattr(current_user, "ai_fast_mode_tier", None)
    )
    active_tier = get_active_tier().tier
    if next_fast_tier == "B" and active_tier is not Tier.A:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Qwen 3.5 4B Fast Mode is only available on Tier A machines.",
        )

    if next_fast_enabled and (
        data.ai_fast_mode is True
        or (
            data.ai_fast_mode_tier is not None
            and data.ai_fast_mode_tier != getattr(current_user, "ai_fast_mode_tier", None)
        )
    ):
        from app.services.models import ollama_client

        resolved_tier = next_fast_tier if next_fast_tier in ("B", "C") else "C"
        target_model = (
            settings.OLLAMA_MODEL_TIER_B
            if resolved_tier == "B" and active_tier is Tier.A
            else settings.OLLAMA_MODEL_TIER_C
        )
        if target_model not in ollama_client.list_models():
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"Fast Mode model ({target_model}) is not downloaded yet. "
                    "Download it from Settings first."
                ),
            )
    user = user_crud.update_profile(
        db,
        current_user,
        data.name,
        data.tts_voice,
        data.tts_skip_redundant_headings,
        tts_code_narration_mode=data.tts_code_narration_mode,
        tts_engine_mode=data.tts_engine_mode,
        tts_narration_style=data.tts_narration_style,
        ai_fast_mode=data.ai_fast_mode,
        ai_fast_mode_tier=data.ai_fast_mode_tier,
    )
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


@router.post(
    "/me/recovery-key",
    response_model=RecoveryKeyResponse,
    status_code=status.HTTP_200_OK,
    summary="Generate or rotate the user's offline local recovery key",
)
def rotate_my_recovery_key(
    data: RecoveryKeyRotateRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> RecoveryKeyResponse:
    """Confirm current password, issue a fresh recovery key, and store only its hash."""
    if not verify_password(data.current_password, current_user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect.",
        )

    recovery_key = generate_recovery_key()
    user_crud.set_recovery_key_hash(db, current_user, hash_recovery_key(recovery_key))
    return RecoveryKeyResponse(
        recovery_key=recovery_key,
        detail="New local recovery key generated. Previous keys are now invalid.",
    )


# --------------------------------------------------------------------------- #
# Profile picture (§5.12)
# --------------------------------------------------------------------------- #
@router.put(
    "/me/avatar",
    response_model=UserRead,
    summary="Upload or replace my profile picture",
)
def upload_avatar(
    current_user: CurrentUser,
    db: DbSession,
    file: UploadFile = File(...),
) -> UserRead:
    """Accept an image, normalize it, and store it against the account.

    The upload is re-encoded to a square PNG rather than stored as sent — that
    strips EXIF (phone photos carry GPS) and makes a malformed image fail here
    instead of downstream. 400 for anything undecodable or oversized.
    """
    if file.content_type not in avatar_service.ALLOWED_CONTENT_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please choose a PNG, JPEG, WebP, or GIF image.",
        )

    max_avatar_bytes = settings.AVATAR_MAX_UPLOAD_KB * 1024
    content = file.file.read(max_avatar_bytes + 1)
    if not content:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="That file is empty."
        )

    try:
        relative = avatar_service.save_avatar(current_user.id, content)
    except avatar_service.InvalidAvatarError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc

    return UserRead.model_validate(
        user_crud.set_avatar_path(db, current_user, relative)
    )


@router.get(
    "/me/avatar",
    summary="My profile picture",
    responses={404: {"description": "No custom picture set"}},
)
def get_avatar(current_user: CurrentUser) -> FileResponse:
    """Stream the caller's own picture.

    Authenticated like every other user file — avatars are never served from a
    public path (SRS 2.4.6/2.4.7). 404 when none is set, which is the normal case:
    the client then renders the generated initials.
    """
    if not current_user.avatar_path:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="No profile picture set."
        )

    path = avatar_service.absolute_avatar_path(current_user.avatar_path)
    if not path.is_file():
        # The row points at a file that is gone (manual deletion, restore, etc.).
        # Report it as absent rather than 500 — the initials fallback covers it.
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="No profile picture set."
        )

    return FileResponse(
        path,
        media_type="image/png",
        # Private: must not be cached by any shared proxy.
        headers={"Cache-Control": "private, max-age=60"},
    )


@router.delete(
    "/me/avatar",
    response_model=UserRead,
    summary="Remove my profile picture (back to initials)",
)
def remove_avatar(current_user: CurrentUser, db: DbSession) -> UserRead:
    """Delete the stored image and clear the path. Idempotent."""
    avatar_service.delete_avatar(current_user.id)
    return UserRead.model_validate(user_crud.set_avatar_path(db, current_user, None))


@router.get(
    "/me/lexicon",
    response_model=PronunciationLexiconResponse,
    summary="List custom TTS pronunciation rules",
)
def get_my_lexicon(current_user: CurrentUser) -> PronunciationLexiconResponse:
    """Return the signed-in user's custom pronunciation rules plus built-in count."""
    custom = user_crud.get_custom_lexicon(current_user)
    return PronunciationLexiconResponse(
        entries=[PronunciationRule(term=term, spoken=spoken) for term, spoken in custom.items()],
        defaults_count=len(DEFAULT_PHONETIC_LEXICON),
    )


@router.put(
    "/me/lexicon",
    response_model=PronunciationLexiconResponse,
    summary="Replace custom TTS pronunciation rules",
)
def update_my_lexicon(
    body: PronunciationLexiconUpdate,
    current_user: CurrentUser,
    db: DbSession,
) -> PronunciationLexiconResponse:
    """Validate and save the user's custom pronunciation dictionary."""
    saved = user_crud.set_custom_lexicon(
        db,
        current_user,
        [(rule.term, rule.spoken) for rule in body.entries],
    )
    return PronunciationLexiconResponse(
        entries=[PronunciationRule(term=term, spoken=spoken) for term, spoken in saved.items()],
        defaults_count=len(DEFAULT_PHONETIC_LEXICON),
    )


@router.post(
    "/me/lexicon/preview",
    response_model=PronunciationPreviewResponse,
    summary="Preview how TTS will pronounce a sample phrase",
)
def preview_my_lexicon(
    body: PronunciationPreviewRequest,
    current_user: CurrentUser,
) -> PronunciationPreviewResponse:
    """Apply built-in + custom pronunciation rules to sample text without running TTS."""
    if body.entries is not None:
        custom = {
            rule.term.strip(): rule.spoken.strip()
            for rule in body.entries
            if rule.term.strip() and rule.spoken.strip()
        }
    else:
        custom = user_crud.get_custom_lexicon(current_user)
    spoken = apply_phonetic_lexicon(body.text, custom_lexicon=custom or None)
    return PronunciationPreviewResponse(original=body.text, spoken=spoken)


@router.post(
    "/me/lexicon/preview-audio",
    summary="Synthesize live audio preview of a sample phrase using active TTS rules",
    response_class=Response,
)
def preview_my_lexicon_audio(
    body: PronunciationPreviewRequest,
    current_user: CurrentUser,
) -> Response:
    """Apply built-in + custom pronunciation rules and synthesize spoken WAV audio."""
    if body.entries is not None:
        custom = {
            rule.term.strip(): rule.spoken.strip()
            for rule in body.entries
            if rule.term.strip() and rule.spoken.strip()
        }
    else:
        custom = user_crud.get_custom_lexicon(current_user)
    spoken = apply_phonetic_lexicon(body.text, custom_lexicon=custom or None)
    try:
        wav_bytes = voice_sample.render_preview_wav_bytes(current_user.tts_voice, spoken)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc

    return Response(
        content=wav_bytes,
        media_type="audio/wav",
        headers={"Cache-Control": "no-store"},
    )
