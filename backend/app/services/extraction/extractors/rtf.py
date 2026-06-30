"""RTF extractor — striprtf converts RTF control codes to plain text.

(Brief Gap-note 1: striprtf is the chosen lightweight, pure-Python RTF reader;
LibreOffice is reserved for legacy binary DOC/PPT.)
"""

from __future__ import annotations

from pathlib import Path

from app.services.extraction.extractors import ExtractionResult


def extract(file_path: Path, embedded_dir: Path | None = None) -> ExtractionResult:
    from striprtf.striprtf import rtf_to_text

    raw = Path(file_path).read_bytes().decode("utf-8-sig", errors="replace")
    text = rtf_to_text(raw).strip()
    return ExtractionResult(text=text)
