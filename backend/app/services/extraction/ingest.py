"""Ingest conversion shims (Impl. Ref. §4.3) — internal preprocessing only.

These are NOT extraction; they normalize an awkward input into a format an
extractor already handles, then hand off:

  * legacy binary DOC / PPT  -> LibreOffice headless -> DOCX / PPTX
  * HEIC / HEIF              -> pillow-heif           -> PNG

Both run entirely locally (a subprocess and a pure-Python codec) — no network.
Failures raise ``IngestError`` with a short, user-safe message; the pipeline
turns that into a FAILED status (e.g. "LibreOffice is required ... not
installed") rather than a crash.
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

from app.models.enums import FileType

_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class IngestError(Exception):
    """A conversion shim could not produce its output (-> sanitized FAILED)."""


# Where LibreOffice's headless binary may live (PATH first, then common spots).
_SOFFICE_CANDIDATES = (
    "soffice",
    "soffice.exe",
    r"C:\Program Files\LibreOffice\program\soffice.exe",
    r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
    "/usr/bin/soffice",
    "/usr/local/bin/soffice",
    "/Applications/LibreOffice.app/Contents/MacOS/soffice",
)

# Legacy type -> (LibreOffice convert-to target, resulting suffix).
_LEGACY_TARGET = {
    FileType.DOC: ("docx", ".docx"),
    FileType.PPT: ("pptx", ".pptx"),
}


def find_soffice() -> str | None:
    """Locate the LibreOffice headless binary, or ``None`` if not installed."""
    for candidate in _SOFFICE_CANDIDATES:
        resolved = shutil.which(candidate)
        if resolved:
            return resolved
        if Path(candidate).is_file():
            return candidate
    return None


def convert_legacy_office(file_path: Path, file_type: FileType) -> Path:
    """Convert a legacy DOC/PPT to DOCX/PPTX via LibreOffice; return the path."""
    if file_type not in _LEGACY_TARGET:  # pragma: no cover - guarded by caller
        raise IngestError(f"{file_type.value} is not a legacy Office format.")

    soffice = find_soffice()
    if soffice is None:
        raise IngestError(
            "LibreOffice is required to process legacy .doc/.ppt files and is "
            "not installed on this machine."
        )

    target_fmt, target_suffix = _LEGACY_TARGET[file_type]
    file_path = Path(file_path)
    out_dir = file_path.parent

    try:
        subprocess.run(
            [
                soffice,
                "--headless",
                "--convert-to",
                target_fmt,
                "--outdir",
                str(out_dir),
                str(file_path),
            ],
            check=True,
            capture_output=True,
            timeout=120,
            creationflags=_NO_WINDOW,
        )
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
        raise IngestError(
            "Could not convert the legacy Office file. It may be corrupt or "
            "password-protected."
        ) from exc

    converted = out_dir / (file_path.stem + target_suffix)
    if not converted.is_file():
        raise IngestError("Legacy Office conversion produced no output file.")
    return converted


def convert_heic_to_png(file_path: Path) -> Path:
    """Convert a HEIC/HEIF image to PNG via pillow-heif; return the PNG path."""
    try:
        from PIL import Image
        from pillow_heif import register_heif_opener
    except ImportError as exc:
        raise IngestError(
            "HEIC/HEIF support (pillow-heif) is not installed on this machine."
        ) from exc

    register_heif_opener()
    file_path = Path(file_path)
    out_path = file_path.with_name("normalized.png")
    try:
        with Image.open(file_path) as img:
            img.convert("RGB").save(out_path, format="PNG")
    except Exception as exc:
        raise IngestError("Could not read the HEIC/HEIF image.") from exc
    return out_path
