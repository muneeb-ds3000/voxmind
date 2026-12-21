"""File-type detection and validation (FileProcessor: validate + detect).

Two responsibilities:
  1. Map the extension to a locked ``FileType`` (reject anything outside the
     Impl. Ref. §4 list with 415).
  2. Verify the bytes really are that kind of file — never trust the extension
     alone (reject a mismatch/garbage with 400).

Detection strategy (brief Gap-note 3): ``filetype`` (pure-Python signature
sniffing) for the binary raster/PDF formats it handles well, complemented by
explicit magic-byte checks for container formats (zip-based OOXML, OLE legacy)
and UTF-8 decodability for the text formats. ``filetype`` is imported lazily so
the app boots even if it is not installed.
"""

from __future__ import annotations

import io
import os
import zipfile
from dataclasses import dataclass

from app.models.enums import FileCategory, FileType


class UnsupportedFileTypeError(Exception):
    """Extension is outside the locked supported set (-> HTTP 415)."""


class InvalidFileError(Exception):
    """Bytes do not match the declared type, or are unreadable (-> HTTP 400)."""


@dataclass(frozen=True)
class DetectionResult:
    file_type: FileType
    category: FileCategory
    mime_type: str


# Extension -> locked FileType (Impl. Ref. §4.1 / §4.2).
ALLOWED_EXTENSIONS: dict[str, FileType] = {
    ".pdf": FileType.PDF,
    ".docx": FileType.DOCX,
    ".txt": FileType.TXT,
    ".epub": FileType.EPUB,
    ".pptx": FileType.PPTX,
    ".doc": FileType.DOC,
    ".ppt": FileType.PPT,
    ".rtf": FileType.RTF,
    ".md": FileType.MARKDOWN,
    ".markdown": FileType.MARKDOWN,
    ".jpg": FileType.JPG,
    ".jpeg": FileType.JPG,
    ".png": FileType.PNG,
    ".tif": FileType.TIFF,
    ".tiff": FileType.TIFF,
    ".heic": FileType.HEIC,
    ".heif": FileType.HEIC,
    ".webp": FileType.WEBP,
}

IMAGE_TYPES: frozenset[FileType] = frozenset(
    {FileType.JPG, FileType.PNG, FileType.TIFF, FileType.HEIC, FileType.WEBP}
)

# Text formats validated by UTF-8 decodability (no reliable magic bytes).
_TEXT_TYPES: dict[FileType, str] = {
    FileType.TXT: "text/plain",
    FileType.MARKDOWN: "text/markdown",
}

# Zip-based OOXML containers: verified by the ZIP local-file-header magic.
_ZIP_BASED: dict[FileType, str] = {
    FileType.DOCX: (
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ),
    FileType.PPTX: (
        "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    ),
    FileType.EPUB: "application/epub+zip",
}

# Legacy OLE/CFB compound documents.
_OLE_BASED: dict[FileType, str] = {
    FileType.DOC: "application/msword",
    FileType.PPT: "application/vnd.ms-powerpoint",
}

# Acceptable ``filetype`` extension labels per raster/PDF type.
_FILETYPE_FAMILY: dict[FileType, frozenset[str]] = {
    FileType.PDF: frozenset({"pdf"}),
    FileType.JPG: frozenset({"jpg", "jpeg"}),
    FileType.PNG: frozenset({"png"}),
    FileType.TIFF: frozenset({"tif", "tiff"}),
    FileType.HEIC: frozenset({"heic", "heif"}),
    FileType.WEBP: frozenset({"webp"}),
}

_ZIP_MAGICS = (b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08")
_OLE_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"

# Guardrails against OOXML/EPUB zip decompression bombs before python-docx/pptx/ebooklib unpack them.
_MAX_ZIP_ENTRIES = 2000
_MAX_ZIP_MEMBER_BYTES = 100 * 1024 * 1024
_MAX_ZIP_TOTAL_BYTES = 250 * 1024 * 1024


def _verify_zip_safety(content: bytes) -> None:
    """Reject corrupt archives and extreme zip decompression bombs."""
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as zf:
            infos = zf.infolist()
    except (zipfile.BadZipFile, RuntimeError, OSError) as exc:
        raise InvalidFileError(
            "File is not a valid Office/EPUB (zip) document."
        ) from exc

    if len(infos) > _MAX_ZIP_ENTRIES:
        raise InvalidFileError(
            f"Archive contains too many entries ({len(infos)} > {_MAX_ZIP_ENTRIES})."
        )

    total_uncompressed = 0
    for info in infos:
        size = max(0, int(info.file_size))
        if size > _MAX_ZIP_MEMBER_BYTES:
            raise InvalidFileError(
                "Archive contains an entry that exceeds the safe uncompressed size limit."
            )
        total_uncompressed += size
        if total_uncompressed > _MAX_ZIP_TOTAL_BYTES:
            raise InvalidFileError(
                "Archive exceeds the safe uncompressed size limit."
            )


def file_type_for_filename(filename: str) -> FileType:
    """Resolve the declared FileType from the extension, or raise 415."""
    ext = os.path.splitext(filename)[1].lower()
    file_type = ALLOWED_EXTENSIONS.get(ext)
    if file_type is None:
        raise UnsupportedFileTypeError(
            f"Unsupported file type '{ext or filename}'."
        )
    return file_type


def category_for(file_type: FileType) -> FileCategory:
    """Initial routing category (PDF starts as DOCUMENT; may reclassify later)."""
    return FileCategory.IMAGE if file_type in IMAGE_TYPES else FileCategory.DOCUMENT


def detect(filename: str, content: bytes) -> DetectionResult:
    """Validate extension + signature and return the detection result.

    Raises ``UnsupportedFileTypeError`` (415) for a disallowed extension and
    ``InvalidFileError`` (400) when the bytes don't match the declared type.
    """
    file_type = file_type_for_filename(filename)
    mime = _verify_signature(file_type, content)
    return DetectionResult(
        file_type=file_type,
        category=category_for(file_type),
        mime_type=mime,
    )


def _verify_signature(file_type: FileType, content: bytes) -> str:
    """Confirm the bytes match ``file_type``; return the resolved MIME type."""
    # --- text formats: must be valid UTF-8 (allow a BOM) ---
    if file_type in _TEXT_TYPES:
        try:
            content.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise InvalidFileError(
                "File is not valid UTF-8 text."
            ) from exc
        return _TEXT_TYPES[file_type]

    # --- RTF: must carry the RTF control-word header ---
    if file_type is FileType.RTF:
        if not content.lstrip()[:5].startswith(b"{\\rtf"):
            raise InvalidFileError("File does not look like an RTF document.")
        return "application/rtf"

    # --- zip-based OOXML / EPUB containers ---
    if file_type in _ZIP_BASED:
        if not content.startswith(_ZIP_MAGICS):
            raise InvalidFileError(
                "File is not a valid Office/EPUB (zip) document."
            )
        _verify_zip_safety(content)
        return _ZIP_BASED[file_type]

    # --- legacy OLE compound documents (DOC / PPT) ---
    if file_type in _OLE_BASED:
        if not content.startswith(_OLE_MAGIC):
            raise InvalidFileError(
                "File is not a valid legacy Office document."
            )
        return _OLE_BASED[file_type]

    # --- PDF: header check (filetype as primary sniff, magic as backstop) ---
    if file_type is FileType.PDF:
        if _filetype_extension(content) == "pdf" or content[:5].startswith(b"%PDF"):
            return "application/pdf"
        raise InvalidFileError("File is not a valid PDF.")

    # --- raster images: trust filetype's signature sniff ---
    family = _FILETYPE_FAMILY.get(file_type)
    if family is not None:
        kind = _filetype_guess(content)
        if kind is None or kind.extension not in family:
            raise InvalidFileError(
                f"File content does not match a {file_type.value} image."
            )
        return kind.mime

    # Should be unreachable (every allowed type is handled above).
    raise InvalidFileError("Unable to verify file type.")  # pragma: no cover


def _filetype_guess(content: bytes):
    """Lazy ``filetype.guess`` (kept out of import path for app-boot safety)."""
    import filetype  # local import: pure-Python, no native deps

    return filetype.guess(content)


def _filetype_extension(content: bytes) -> str | None:
    kind = _filetype_guess(content)
    return kind.extension if kind is not None else None
