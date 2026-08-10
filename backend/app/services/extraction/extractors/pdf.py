"""PDF extractor — PyMuPDF (fitz) for text + embedded images.

Text is extracted in logical reading order across all pages (FR-04). Embedded
raster images are written to the ``embedded/`` directory and counted; their
*descriptions* are produced later by the Image module — this module only
surfaces and stores them.

``page_count`` is returned so the pipeline can apply the scanned-PDF
average-chars-per-page check and reroute low-text PDFs to OCR.

pdfplumber is used opportunistically for table-bearing pages (Impl. Ref. §9.1);
if it is unavailable or errors, plain text extraction still stands.
"""

from __future__ import annotations

import logging
from pathlib import Path

from app.services.extraction import tables
from app.services.extraction.extractors import ExtractionResult

logger = logging.getLogger(__name__)


def extract(file_path: Path, embedded_dir: Path | None = None) -> ExtractionResult:
    import fitz  # PyMuPDF

    file_path = Path(file_path)
    text_parts: list[str] = []
    embedded_count = 0
    page_count = 0

    # Tables are recovered as Markdown where they exist. PyMuPDF returns a table
    # as positioned fragments of every column interleaved, which is unreadable
    # as text and unlistenable as audio; pdfplumber can see the ruling lines and
    # give back real rows. Pages without tables keep the faster PyMuPDF path.
    table_pages = _pages_with_tables(file_path)

    with fitz.open(file_path) as doc:
        page_count = doc.page_count
        for index, page in enumerate(doc):
            page_text = table_pages.get(index)
            if page_text is None:
                # "text" sort=True approximates human reading order.
                page_text = page.get_text("text", sort=True)
            if page_text:
                text_parts.append(page_text)
            if embedded_dir is not None:
                embedded_count += _save_page_images(doc, page, embedded_dir)

    text = "\n".join(text_parts).strip()
    return ExtractionResult(
        text=text,
        page_count=page_count,
        embedded_image_count=embedded_count,
    )


def _pages_with_tables(file_path: Path) -> dict[int, str]:
    """Page index -> that page's text with its tables as Markdown.

    Only pages that actually contain a table appear. A failure here is not an
    error: the caller falls back to plain PyMuPDF text, which is what every page
    used before tables were handled at all.
    """
    try:
        import pdfplumber
    except ImportError:  # pragma: no cover - pdfplumber is a declared dependency
        logger.info("pdfplumber not installed; tables will be read as plain text.")
        return {}

    rendered: dict[int, str] = {}
    try:
        with pdfplumber.open(file_path) as pdf:
            for index, page in enumerate(pdf.pages):
                text = tables.page_text_with_tables(page)
                if text:
                    rendered[index] = text
    except Exception:  # noqa: BLE001 - never let table detection break extraction
        logger.warning("Table extraction failed; falling back to plain text.", exc_info=True)
        return {}
    return rendered


def _save_page_images(doc, page, embedded_dir: Path) -> int:
    """Extract embedded raster images on a page to disk; return how many."""
    import fitz

    saved = 0
    for img in page.get_images(full=True):
        xref = img[0]
        try:
            info = doc.extract_image(xref)
        except Exception:  # pragma: no cover - skip an unreadable image
            continue
        ext = info.get("ext", "png")
        data = info.get("image")
        if not data:
            continue
        embedded_dir.mkdir(parents=True, exist_ok=True)
        # Index across the whole document by counting existing files.
        index = sum(1 for _ in embedded_dir.glob("img_*")) + 1
        (embedded_dir / f"img_{index}.{ext}").write_bytes(data)
        saved += 1
    return saved
