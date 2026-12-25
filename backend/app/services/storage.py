"""Private, per-user file storage on the local disk.

Layout under ``settings.STORAGE_DIR`` (Document Input brief):

    {STORAGE_DIR}/uploads/{user_id}/{file_id}/original{ext}
    {STORAGE_DIR}/uploads/{user_id}/{file_id}/embedded/img_{n}{ext}

Files are NEVER served as static/public assets — there is no path-to-URL mapping
anywhere. Raw bytes are reachable only through authenticated endpoints, and the
DB stores a path RELATIVE to ``STORAGE_DIR`` (so the install can be relocated).

``settings.STORAGE_DIR`` is read on every call (not cached at import) so tests
can point it at a temp directory via monkeypatch.
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path

from app.core.config import settings

EXTRACTION_FORMAT_VERSION = 2


def _root() -> Path:
    """Absolute storage root (created lazily by callers that write)."""
    return Path(settings.STORAGE_DIR).resolve()


def file_dir(user_id: int, file_id: int) -> Path:
    """Absolute directory holding one uploaded file and its assets."""
    return _root() / "uploads" / str(user_id) / str(file_id)


def embedded_dir(user_id: int, file_id: int) -> Path:
    """Absolute directory for images extracted out of a document."""
    return file_dir(user_id, file_id) / "embedded"


def raw_extracted_path(user_id: int, file_id: int) -> Path:
    """Sidecar path holding the untouched pre-normalized extracted text."""
    return file_dir(user_id, file_id) / "raw_extracted.md"


def save_raw_extracted_text(user_id: int, file_id: int, text: str) -> None:
    """Write untouched extracted text to a lightweight sidecar file (zero DB bloat)."""
    if not text or not text.strip():
        return
    path = raw_extracted_path(user_id, file_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def read_raw_extracted_text(user_id: int, file_id: int) -> str | None:
    """Read untouched pre-normalized extracted text if recorded for this upload."""
    path = raw_extracted_path(user_id, file_id)
    if not path.is_file():
        return None
    try:
        return path.read_text(encoding="utf-8")
    except OSError:
        return None


def extraction_meta_path(user_id: int, file_id: int) -> Path:
    """Sidecar path recording deterministic extractor format version."""
    return file_dir(user_id, file_id) / "extraction_meta.json"


def get_extraction_version(user_id: int, file_id: int) -> int:
    """Return stored extractor version for this upload (0 for legacy pre-v3.35 files)."""
    path = extraction_meta_path(user_id, file_id)
    if not path.is_file():
        return 0
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return int(data.get("version") or 0) if isinstance(data, dict) else 0
    except Exception:  # noqa: BLE001
        return 0


def set_extraction_version(
    user_id: int, file_id: int, version: int = EXTRACTION_FORMAT_VERSION
) -> None:
    """Persist extractor format version in lightweight sidecar JSON."""
    path = extraction_meta_path(user_id, file_id)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"version": int(version)}), encoding="utf-8")
    except OSError:
        pass


def relative_original_path(user_id: int, file_id: int, ext: str) -> str:
    """Path to the original file, RELATIVE to STORAGE_DIR (forward slashes)."""
    ext = _normalize_ext(ext)
    return f"uploads/{user_id}/{file_id}/original{ext}"


def absolute_path(relative_path: str) -> Path:
    """Resolve a stored (relative) path back to an absolute filesystem path."""
    return _root() / relative_path


def save_upload(user_id: int, file_id: int, ext: str, content: bytes) -> str:
    """Persist the uploaded bytes; return the stored path relative to STORAGE_DIR."""
    target_dir = file_dir(user_id, file_id)
    target_dir.mkdir(parents=True, exist_ok=True)
    ext = _normalize_ext(ext)
    (target_dir / f"original{ext}").write_bytes(content)
    return relative_original_path(user_id, file_id, ext)


def delete_file_dir(user_id: int, file_id: int) -> None:
    """Remove a file's on-disk directory (and prune the user dir if now empty).

    Idempotent: a missing directory is not an error, so deleting a record whose
    bytes were never written (or already cleaned) still succeeds.
    """
    target = file_dir(user_id, file_id)
    if target.exists():
        shutil.rmtree(target, ignore_errors=True)
    user_dir = target.parent
    try:
        if user_dir.exists() and not any(user_dir.iterdir()):
            user_dir.rmdir()
    except OSError:  # pragma: no cover - best-effort cleanup only
        pass


def _normalize_ext(ext: str) -> str:
    """Lowercase the extension and guarantee a single leading dot (or empty)."""
    if not ext:
        return ""
    return ("." + ext.lstrip(".")).lower()
