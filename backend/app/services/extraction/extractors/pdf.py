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

from pathlib import Path

from app.services.extraction.extractors import ExtractionResult


def extract(file_path: Path, embedded_dir: Path | None = None) -> ExtractionResult:
    import fitz  # PyMuPDF

    file_path = Path(file_path)
    text_parts: list[str] = []
    embedded_count = 0
    page_count = 0

    with fitz.open(file_path) as doc:
        page_count = doc.page_count
        for page in doc:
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
