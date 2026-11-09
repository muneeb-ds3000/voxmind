"""Automatic local document to PDF preview converter (Office COM automation).

Converts uploaded PPTX and DOCX files into authentic native PDF previews
so they can be viewed in the browser's native PDF reader in Split View.
100% local, 100% offline.
"""

from __future__ import annotations

import logging
import subprocess
from pathlib import Path

logger = logging.getLogger(__name__)

_CONVERT_SCRIPT = """
param(
    [string]$InputFile,
    [string]$OutputFile,
    [string]$Format
)

$ErrorActionPreference = "Stop"

try {
    if ($Format -eq "pptx") {
        $app = New-Object -ComObject PowerPoint.Application
        $doc = $app.Presentations.Open($InputFile, 0, 0, 0)
        $doc.SaveAs($OutputFile, 32)
        $doc.Close()
        $app.Quit()
    } elseif ($Format -eq "docx") {
        $app = New-Object -ComObject Word.Application
        $app.Visible = $false
        $doc = $app.Documents.Open($InputFile)
        $doc.SaveAs([ref]$OutputFile, [ref]17)
        $doc.Close()
        $app.Quit()
    }
    exit 0
} catch {
    Write-Error $_.Exception.Message
    exit 1
}
"""


def get_preview_pdf_path(original_path: Path) -> Path:
    """Return the sibling preview.pdf path for an uploaded original file."""
    return original_path.parent / "preview.pdf"


def ensure_pdf_preview(original_path: Path) -> Path | None:
    """Ensure a PDF version exists for rendering in the Split View reader.

    Returns the path to the PDF (either the original if already PDF, or the converted preview.pdf).
    Returns None if conversion is not possible or failed.
    """
    if not original_path.is_file():
        return None

    ext = original_path.suffix.lower()
    if ext == ".pdf":
        return original_path

    if ext not in (".pptx", ".ppt", ".docx", ".doc"):
        return None

    preview_pdf = get_preview_pdf_path(original_path)
    if preview_pdf.is_file() and preview_pdf.stat().st_size > 0:
        return preview_pdf

    fmt = "pptx" if ext in (".pptx", ".ppt") else "docx"
    script_file = original_path.parent / "_convert.ps1"

    try:
        script_file.write_text(_CONVERT_SCRIPT, encoding="utf-8")
        cmd = [
            "powershell",
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(script_file),
            "-InputFile",
            str(original_path.resolve()),
            "-OutputFile",
            str(preview_pdf.resolve()),
            "-Format",
            fmt,
        ]

        result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        if result.returncode == 0 and preview_pdf.is_file() and preview_pdf.stat().st_size > 0:
            logger.info("Successfully converted %s to %s for Split View preview", original_path.name, preview_pdf.name)
            return preview_pdf
        else:
            logger.warning("Conversion script returned %d: %s", result.returncode, result.stderr or result.stdout)
            return None

    except Exception as exc:
        logger.warning("Failed to convert %s to PDF preview: %s", original_path.name, exc)
        return None
    finally:
        if script_file.exists():
            try:
                script_file.unlink()
            except OSError:
                pass
