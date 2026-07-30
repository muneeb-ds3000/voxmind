"""Profile picture handling (§5.12).

Avatars live beside every other private user file, under ``STORAGE_DIR``:

    {STORAGE_DIR}/avatars/{user_id}/avatar.png

Two decisions worth stating, because both are security rather than style:

**Always re-encode, never store the upload.** The bytes that arrive are decoded
and written out fresh as PNG. That strips EXIF — phone photos routinely carry GPS
coordinates, and silently publishing a user's home location inside their profile
picture would be a genuine privacy failure in an app whose whole claim is
privacy. Re-encoding also means a malformed or hostile image fails here, during a
guarded decode, rather than in whatever renders it later.

**Bounded output.** The image is cropped to a centred square and capped at
``AVATAR_MAX_PX``, so one upload cannot consume unbounded disk or memory. Decode
is additionally guarded against decompression bombs.

Serving stays on the authenticated endpoint; nothing here is ever exposed as a
static path. A missing avatar is not an error — the initials avatar is the normal
case and needs no storage at all.
"""

from __future__ import annotations

import io
import shutil
from pathlib import Path

from app.core.config import settings

# Formats we accept. Deliberately narrow: these are the ones browsers produce
# from a file picker, and each has a well-tested Pillow decoder.
ALLOWED_CONTENT_TYPES = frozenset(
    {"image/png", "image/jpeg", "image/webp", "image/gif"}
)

_FILENAME = "avatar.png"


class InvalidAvatarError(ValueError):
    """The upload was not a decodable image, or was too large to accept."""


def _root() -> Path:
    """Read ``STORAGE_DIR`` per call (not at import) so tests can redirect it."""
    return Path(settings.STORAGE_DIR).resolve()


def avatar_dir(user_id: int) -> Path:
    return _root() / "avatars" / str(user_id)


def relative_avatar_path(user_id: int) -> str:
    """Stored path, RELATIVE to ``STORAGE_DIR``, with forward slashes."""
    return f"avatars/{user_id}/{_FILENAME}"


def absolute_avatar_path(relative_path: str) -> Path:
    return _root() / relative_path


def save_avatar(user_id: int, content: bytes) -> str:
    """Normalize ``content`` to a square PNG on disk; return the relative path.

    Raises ``InvalidAvatarError`` if the bytes are not a decodable image or exceed
    the configured size limit.
    """
    if len(content) > settings.AVATAR_MAX_UPLOAD_KB * 1024:
        raise InvalidAvatarError(
            f"Image must be under {settings.AVATAR_MAX_UPLOAD_KB} KB."
        )

    image = _decode_square(content)

    dest_dir = avatar_dir(user_id)
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / _FILENAME
    # `optimize` keeps these small; they are fetched on every page render.
    image.save(dest, format="PNG", optimize=True)
    return relative_avatar_path(user_id)


def delete_avatar(user_id: int) -> None:
    """Remove a user's avatar directory. Absent is fine — this is idempotent."""
    shutil.rmtree(avatar_dir(user_id), ignore_errors=True)


def _decode_square(content: bytes):
    """Decode, centre-crop to a square, and cap the size. Never trusts the input."""
    try:
        from PIL import Image, ImageFile
    except ImportError as exc:  # pragma: no cover - Pillow is a hard requirement
        raise InvalidAvatarError("Image support is unavailable.") from exc

    # A decompression bomb is a small file that expands to gigabytes; Pillow
    # raises instead of allocating once this ceiling is crossed.
    Image.MAX_IMAGE_PIXELS = settings.AVATAR_MAX_DECODED_PIXELS
    ImageFile.LOAD_TRUNCATED_IMAGES = False

    try:
        with Image.open(io.BytesIO(content)) as src:
            src.load()                      # forces a full decode inside the guard
            # Flatten to RGB: drops alpha, palettes, CMYK, and any EXIF along with
            # the original container.
            image = src.convert("RGB")
    except Exception as exc:  # noqa: BLE001 - any decode failure is a bad upload
        raise InvalidAvatarError(
            "That file could not be read as an image. Try a PNG or JPEG."
        ) from exc

    width, height = image.size
    side = min(width, height)
    left = (width - side) // 2
    top = (height - side) // 2
    image = image.crop((left, top, left + side, top + side))

    limit = settings.AVATAR_MAX_PX
    if side > limit:
        from PIL import Image as _Image

        image = image.resize((limit, limit), _Image.Resampling.LANCZOS)
    return image
