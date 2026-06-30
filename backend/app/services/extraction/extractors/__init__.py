"""Per-format text extractors (DocumentExtractor in the class diagram).

Every extractor returns a plain ``ExtractionResult`` and reads from a path on
disk. Heavy parsing libraries are imported lazily *inside* each extractor so a
missing optional dependency only affects its own format — the app still boots
and the other formats still work (the pipeline turns an import/parse failure
into a sanitized FAILED status, never a crash).

Extractors return **raw** text in logical reading order (FR-04). Cleaning,
normalization, and chunking are the Text Understanding module's job, not this
one.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass
class ExtractionResult:
    """Outcome of extracting one digital document."""

    text: str = ""
    # Pages seen (PDF only) — used for the scanned-PDF avg-chars-per-page check.
    page_count: int = 0
    # Embedded images written to disk (PDF/DOCX/PPTX).
    embedded_image_count: int = 0
