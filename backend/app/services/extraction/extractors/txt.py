"""Plain-text extractor — the fastest path (no parsing library needed)."""

from __future__ import annotations

from pathlib import Path

from app.services.extraction.extractors import ExtractionResult


def extract(file_path: Path, embedded_dir: Path | None = None) -> ExtractionResult:
    """Read a UTF-8 text file as-is (tolerating a BOM and stray bytes)."""
    data = Path(file_path).read_bytes()
    # ``utf-8-sig`` strips a BOM if present; ``replace`` keeps a stray byte from
    # aborting an otherwise-readable file.
    text = data.decode("utf-8-sig", errors="replace")
    return ExtractionResult(text=text)
