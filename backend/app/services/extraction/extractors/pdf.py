"""PDF extractor — PyMuPDF (fitz) for text + embedded images.

Text is extracted in logical reading order across all pages (FR-04). Embedded
raster images are written to the ``embedded/`` directory and counted; their
*descriptions* are produced later by the Image module — this module only
surfaces and stores them.

``page_count`` is returned so the pipeline can apply the scanned-PDF
average-chars-per-page check and reroute low-text PDFs to OCR.

pdfplumber is used opportunistically for table-bearing pages (Impl. Ref. §9.1);
if it is unavailable or errors, plain text extraction still stands.

Headings are recovered from the page's typography (``headings.py``) and written
into the text as Markdown, because a PDF's structure exists only in its fonts and
is otherwise destroyed here — everything downstream would be left guessing.
"""

from __future__ import annotations

import hashlib
import logging
from pathlib import Path

from app.services.extraction import headings, image_positions, layout, tables
from app.services.extraction.extractors import ExtractionResult

logger = logging.getLogger(__name__)

_TEMPLATE_IMAGE_MIN_PAGES = 3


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
        # Running headers and footers, found once across the whole document.
        furniture = layout.boilerplate(doc)
        # Alternating/consistent margin page-number bands, found once across the doc.
        strip_page_numbers = layout.margin_page_number_bands(doc)
        # Read the typography once, before any page is flattened to a string.
        page_headings = headings.detect(doc, furniture=furniture)
        # A wholly bold document has a bold body, not bold emphasis.
        bold_means_emphasis = headings.bold_is_meaningful(doc)
        # Repeated slide-template graphics (logos, watermarks) that recur across
        # 3+ pages in a deck are furniture, not content figures.
        template_xrefs = _template_image_xrefs(doc)
        seen_hashes: set[str] = set()
        recorded_images: list[tuple[int, int, int]] = []
        page_renders: list[layout.PageRender] = []

        for index, page in enumerate(doc):
            rendered = _render_page_with_meta(
                page,
                page_headings.get(index, {}),
                table_pages.get(index, []),
                furniture,
                bold_means_emphasis,
                strip_page_numbers=strip_page_numbers,
            )
            if rendered.text:
                page_renders.append(rendered)
            if embedded_dir is not None:
                embedded_count += _save_page_images(
                    doc,
                    page,
                    embedded_dir,
                    skip_xrefs=template_xrefs,
                    seen_hashes=seen_hashes,
                    page_index=index,
                    recorded=recorded_images,
                )

        if embedded_dir is not None and recorded_images:
            positions = image_positions.compute_pdf_positions(
                doc,
                recorded_images,
                furniture=furniture,
                strip_page_numbers=strip_page_numbers,
            )
            image_positions.save_positions(embedded_dir, positions, page_count=page_count)

    text = layout.join_pages(page_renders).strip()
    return ExtractionResult(
        text=text,
        page_count=page_count,
        embedded_image_count=embedded_count,
    )


def extract_page_range(file_path: Path, page_start: int, page_end: int) -> str:
    """Extract clean layout-aware Markdown from 1-based inclusive ``[page_start, page_end]``."""
    import fitz  # PyMuPDF

    file_path = Path(file_path)
    table_pages = _pages_with_tables(file_path)

    with fitz.open(file_path) as doc:
        page_count = doc.page_count
        if page_count <= 0:
            raise ValueError("This PDF has no pages.")
        if page_start < 1 or page_end < page_start or page_start > page_count:
            raise ValueError(
                f"Invalid page range {page_start}–{page_end} for a {page_count}-page document."
            )
        clamped_end = min(page_end, page_count)
        furniture = layout.boilerplate(doc)
        strip_page_numbers = layout.margin_page_number_bands(doc)
        page_headings = headings.detect(doc, furniture=furniture)
        bold_means_emphasis = headings.bold_is_meaningful(doc)

        page_renders: list[layout.PageRender] = []
        for index in range(page_start - 1, clamped_end):
            page = doc[index]
            rendered = _render_page_with_meta(
                page,
                page_headings.get(index, {}),
                table_pages.get(index, []),
                furniture,
                bold_means_emphasis,
                strip_page_numbers=strip_page_numbers,
            )
            if rendered.text:
                page_renders.append(rendered)

    return layout.join_pages(page_renders).strip()


def _render_page(
    page,
    page_headings: dict[str, int],
    page_tables: list,
    furniture: set[str],
    bold_means_emphasis: bool = True,
    strip_page_numbers: tuple[bool, bool] = (False, False),
) -> str:
    return _render_page_with_meta(
        page,
        page_headings,
        page_tables,
        furniture,
        bold_means_emphasis,
        strip_page_numbers=strip_page_numbers,
    ).text.replace("\u00ad", "")


def _render_page_with_meta(
    page,
    page_headings: dict[str, int],
    page_tables: list,
    furniture: set[str],
    bold_means_emphasis: bool = True,
    strip_page_numbers: tuple[bool, bool] = (False, False),
) -> layout.PageRender:
    """One page as Markdown: prose from its typography, tables from their rules."""
    bands = [(top, bottom) for top, bottom, _ in page_tables]
    if not page_tables:
        return layout.render_with_meta(
            page,
            page_headings,
            bands,
            furniture,
            bold_means_emphasis,
            strip_page_numbers=strip_page_numbers,
        )

    # Rebuild top to bottom so a table stays where the author put it.
    parts: list[str] = []
    first_slice: layout.PageRender | None = None
    last_slice: layout.PageRender | None = None
    has_indented = False
    cursor = 0.0
    for top, bottom, markdown in page_tables:
        above = layout.render_with_meta(
            page,
            page_headings,
            _outside(bands, cursor, top),
            furniture,
            bold_means_emphasis,
            strip_page_numbers=strip_page_numbers,
        )
        if above.text:
            if first_slice is None:
                first_slice = above
            last_slice = above
            has_indented = has_indented or above.has_indented_para
            parts.append(above.text)
        elif first_slice is None:
            first_slice = layout.PageRender(text="", starts_plain_text=False)
        parts.append(markdown)
        last_slice = layout.PageRender(text=markdown, ends_plain_text=False)
        cursor = bottom

    trailing = layout.render_with_meta(
        page,
        page_headings,
        _outside(bands, cursor, page.rect.y1),
        furniture,
        bold_means_emphasis,
        strip_page_numbers=strip_page_numbers,
    )
    if trailing.text:
        if first_slice is None:
            first_slice = trailing
        last_slice = trailing
        has_indented = has_indented or trailing.has_indented_para
        parts.append(trailing.text)

    combined = "\n\n".join(parts).strip()
    return layout.PageRender(
        text=combined,
        starts_plain_text=bool(first_slice and first_slice.starts_plain_text),
        starts_indented=bool(first_slice and first_slice.starts_indented),
        starts_centered=bool(first_slice and first_slice.starts_centered),
        ends_plain_text=bool(last_slice and last_slice.ends_plain_text),
        ends_near_right=bool(last_slice and last_slice.ends_near_right),
        ends_hyphenated=last_slice.ends_hyphenated if last_slice else None,
        has_indented_para=has_indented,
    )


def _outside(bands: list, top: float, bottom: float) -> list[tuple[float, float]]:
    """Skip-bands that keep only the slice between ``top`` and ``bottom``."""
    return [(-1e9, top), (bottom, 1e9), *bands]


def _pages_with_tables(file_path: Path) -> dict[int, list]:
    """Page index -> its tables as ``(top, bottom, markdown)``.

    Only pages that actually contain a table appear. A failure here is not an
    error: the caller renders the page as prose, which is what every page did
    before tables were handled at all.
    """
    try:
        import pdfplumber
    except ImportError:  # pragma: no cover - pdfplumber is a declared dependency
        logger.info("pdfplumber not installed; tables will be read as plain text.")
        return {}

    found: dict[int, list] = {}
    try:
        with pdfplumber.open(file_path) as pdf:
            for index, page in enumerate(pdf.pages):
                page_tables = tables.find(page)
                if page_tables:
                    found[index] = page_tables
    except Exception:  # noqa: BLE001 - never let table detection break extraction
        logger.warning("Table extraction failed; falling back to plain text.", exc_info=True)
        return {}
    return found


def _template_image_xrefs(doc) -> set[int]:
    """Image xrefs that recur across 3+ pages (slide template banners/logos)."""
    if doc.page_count < _TEMPLATE_IMAGE_MIN_PAGES:
        return set()
    counts: dict[int, int] = {}
    for page in doc:
        page_xrefs = {img[0] for img in page.get_images(full=True)}
        for xref in page_xrefs:
            counts[xref] = counts.get(xref, 0) + 1
    return {xref for xref, c in counts.items() if c >= _TEMPLATE_IMAGE_MIN_PAGES}


def _save_page_images(
    doc,
    page,
    embedded_dir: Path,
    *,
    skip_xrefs: set[int] | None = None,
    seen_hashes: set[str] | None = None,
    page_index: int | None = None,
    recorded: list[tuple[int, int, int]] | None = None,
) -> int:
    """Extract embedded raster images on a page to disk; return how many."""
    saved = 0
    for img in page.get_images(full=True):
        xref = img[0]
        if skip_xrefs and xref in skip_xrefs:
            continue
        try:
            info = doc.extract_image(xref)
        except Exception:  # pragma: no cover - skip an unreadable image
            continue
        ext = info.get("ext", "png")
        data = info.get("image")
        if not data:
            continue
        if seen_hashes is not None:
            digest = hashlib.sha1(data).hexdigest()
            if digest in seen_hashes:
                continue
            seen_hashes.add(digest)
        embedded_dir.mkdir(parents=True, exist_ok=True)
        # Index across the whole document by counting existing files.
        index = sum(1 for _ in embedded_dir.glob("img_*")) + 1
        (embedded_dir / f"img_{index}.{ext}").write_bytes(data)
        if recorded is not None and page_index is not None:
            recorded.append((index, page_index, xref))
        saved += 1
    return saved
