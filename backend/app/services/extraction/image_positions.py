"""Positional anchor sidecar (``embedded/positions.json``) for extracted images.

Document extractors store raster visuals as ``embedded/img_1.<ext>``, ``img_2.<ext>``,
etc., while ``extracted_text`` appends ``[Embedded image N: ...]`` blocks at the end.
Storing each image's original page, vertical coordinate, and surrounding text anchors in
``embedded/positions.json`` allows the reader, rich editor, and Word exporter to place
every visual back in its exact document location without altering ``extracted_text`` or
requiring a database migration.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from collections import deque
from pathlib import Path
from typing import Any

from app.services.extraction import layout

logger = logging.getLogger(__name__)

POSITIONS_FILENAME = "positions.json"
_SNIPPET_MAX_CHARS = 140
_TEMPLATE_IMAGE_MIN_PAGES = 3
_ALNUM_RE = re.compile(r"[^a-z0-9]+")


def compact_alnum(text: str) -> str:
    """Normalize text for anchor matching across soft hyphens and tracked spaces."""
    return _ALNUM_RE.sub("", text.replace("\u00ad", "").lower())


def _collapse_ws(text: str) -> str:
    return " ".join(text.replace("\u00ad", "").split())


def _tail_snippet(text: str, max_chars: int = _SNIPPET_MAX_CHARS) -> str:
    collapsed = _collapse_ws(text)
    if len(collapsed) <= max_chars:
        return collapsed
    cut = collapsed[-max_chars:]
    space_idx = cut.find(" ")
    if 0 <= space_idx < max_chars // 3:
        cut = cut[space_idx + 1 :]
    return cut.strip()


def _head_snippet(text: str, max_chars: int = _SNIPPET_MAX_CHARS) -> str:
    collapsed = _collapse_ws(text)
    if len(collapsed) <= max_chars:
        return collapsed
    cut = collapsed[:max_chars]
    space_idx = cut.rfind(" ")
    if space_idx > (max_chars * 2) // 3:
        cut = cut[:space_idx]
    return cut.strip()


def _image_index(path: Path) -> int:
    try:
        return int(path.stem.split("_", 1)[1])
    except (IndexError, ValueError):
        return 0


def ordered_image_files(embedded_dir: Path) -> list[Path]:
    if not embedded_dir.is_dir():
        return []
    return sorted(
        (p for p in embedded_dir.glob("img_*") if p.is_file() and _image_index(p) > 0),
        key=_image_index,
    )


def save_positions(
    embedded_dir: Path,
    positions: dict[int, dict[str, Any]],
    *,
    page_count: int | None = None,
) -> None:
    """Persist ``positions.json`` inside ``embedded_dir``."""
    if not positions:
        return
    embedded_dir.mkdir(parents=True, exist_ok=True)
    payload: dict[str, Any] = {
        "version": 1,
        "page_count": page_count,
        "images": {str(idx): entry for idx, entry in sorted(positions.items())},
    }
    target = embedded_dir / POSITIONS_FILENAME
    target.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def load_positions(embedded_dir: Path) -> tuple[dict[int, dict[str, Any]], int | None]:
    """Load ``positions.json`` if present; return ``({}, None)`` otherwise."""
    target = embedded_dir / POSITIONS_FILENAME
    if not target.is_file():
        return {}, None
    try:
        raw = json.loads(target.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            return {}, None
        page_count = raw.get("page_count")
        page_count_int = int(page_count) if isinstance(page_count, int) and page_count > 0 else None
        raw_images = raw.get("images")
        if not isinstance(raw_images, dict):
            return {}, page_count_int
        parsed: dict[int, dict[str, Any]] = {}
        for key, entry in raw_images.items():
            try:
                idx = int(key)
            except (TypeError, ValueError):
                continue
            if idx > 0 and isinstance(entry, dict):
                parsed[idx] = entry
        return parsed, page_count_int
    except Exception:  # noqa: BLE001 - treat unreadable sidecar as absent
        return {}, None


def ensure_positions(embedded_dir: Path) -> tuple[dict[int, dict[str, Any]], int | None]:
    """Return cached image positions, lazily backfilling from ``original.*`` if absent."""
    directory = Path(embedded_dir)
    positions, page_count = load_positions(directory)
    if positions:
        return positions, page_count

    image_files = ordered_image_files(directory)
    if not image_files:
        return {}, None

    parent = directory.parent
    candidates = (
        ("pdf", parent / "original.pdf"),
        ("docx", parent / "original.docx"),
        ("pptx", parent / "original.pptx"),
    )
    for kind, src_path in candidates:
        if not src_path.is_file():
            continue
        try:
            if kind == "pdf":
                positions, page_count = _backfill_pdf(src_path, image_files)
            elif kind == "docx":
                positions, page_count = _backfill_docx(src_path, image_files)
            else:
                positions, page_count = _backfill_pptx(src_path, image_files)
            if positions:
                save_positions(directory, positions, page_count=page_count)
                return positions, page_count
        except Exception:  # noqa: BLE001 - lazy backfill must never break endpoints/exports
            logger.warning("Failed lazy image position backfill for %s", src_path, exc_info=True)
    return {}, None


# --------------------------------------------------------------------------- #
# PDF positioning
# --------------------------------------------------------------------------- #
def _pdf_page_blocks(
    page,
    *,
    furniture: set[str],
    strip_page_numbers: tuple[bool, bool],
) -> list[tuple[float, float, str]]:
    """Sorted text blocks ``(y0, y1, text)`` excluding running furniture & margin page nums."""
    height = float(getattr(page.rect, "height", 0.0) or 0.0)
    margin_top = height * 0.10
    margin_bot = height * 0.90
    strip_top, strip_bot = strip_page_numbers

    out: list[tuple[float, float, str]] = []
    try:
        raw_blocks = page.get_text("blocks")
    except Exception:  # noqa: BLE001
        return out

    sorted_blocks = sorted(
        (b for b in raw_blocks if len(b) >= 7 and b[6] == 0 and str(b[4]).strip()),
        key=lambda b: (float(b[1]), float(b[0])),
    )
    for b in sorted_blocks:
        y0, y1 = float(b[1]), float(b[3])
        raw_text = str(b[4]).strip()
        collapsed = _collapse_ws(raw_text)
        if not collapsed:
            continue
        mid = (y0 + y1) / 2.0
        if height > 0 and (mid < margin_top or mid > margin_bot):
            if layout.normalise(collapsed) in furniture:
                continue
            if strip_top and mid < margin_top and layout._is_margin_page_number(collapsed):
                continue
            if strip_bot and mid > margin_bot and layout._is_margin_page_number(collapsed):
                continue
        out.append((y0, y1, collapsed))
    return out


def compute_pdf_positions(
    doc,
    recorded_images: list[tuple[int, int, int]],
    *,
    furniture: set[str] | None = None,
    strip_page_numbers: tuple[bool, bool] = (False, False),
) -> dict[int, dict[str, Any]]:
    """Build anchor entries for ``(index, page_idx, xref)`` tuples from an open PDF."""
    if not recorded_images:
        return {}
    furn = furniture or set()
    page_blocks_cache: dict[int, list[tuple[float, float, str]]] = {}

    def get_blocks(p_idx: int) -> list[tuple[float, float, str]]:
        if p_idx not in page_blocks_cache:
            page_blocks_cache[p_idx] = _pdf_page_blocks(
                doc[p_idx], furniture=furn, strip_page_numbers=strip_page_numbers
            )
        return page_blocks_cache[p_idx]

    def prev_doc_text(before_page: int) -> str:
        for p in range(before_page - 1, -1, -1):
            blks = get_blocks(p)
            if blks:
                return _tail_snippet(blks[-1][2])
        return ""

    def next_doc_text(after_page: int) -> str:
        for p in range(after_page + 1, doc.page_count):
            blks = get_blocks(p)
            if blks:
                return _head_snippet(blks[0][2])
        return ""

    positions: dict[int, dict[str, Any]] = {}
    for index, page_idx, xref in recorded_images:
        if page_idx < 0 or page_idx >= doc.page_count:
            continue
        page = doc[page_idx]
        page_h = max(1.0, float(getattr(page.rect, "height", 1.0) or 1.0))
        try:
            rects = page.get_image_rects(xref)
        except Exception:  # noqa: BLE001
            rects = []

        if rects:
            rect = min(rects, key=lambda r: (float(r.y0), float(r.x0)))
            y0, y1 = float(rect.y0), float(rect.y1)
        else:
            y0, y1 = 0.0, 0.0

        y_mid = (y0 + y1) / 2.0
        y_ratio = round(max(0.0, min(1.0, y0 / page_h)), 4)
        blks = get_blocks(page_idx)

        before_idxs = [
            i for i, b in enumerate(blks)
            if b[0] < y0 + 4.0 and (b[0] + b[1]) / 2.0 < (y_mid if y1 > y0 else y0 + 1.0)
        ]
        before_set = set(before_idxs)
        before_blks = [blks[i] for i in before_idxs]
        after_blks = [
            b for i, b in enumerate(blks)
            if i not in before_set and (b[1] > y1 - 4.0 or (b[0] + b[1]) / 2.0 >= y_mid)
        ]

        before_text = _tail_snippet(before_blks[-1][2]) if before_blks else prev_doc_text(page_idx)
        after_text = _head_snippet(after_blks[0][2]) if after_blks else next_doc_text(page_idx)

        positions[index] = {
            "page": page_idx + 1,
            "y_ratio": y_ratio,
            "before_text": before_text,
            "after_text": after_text,
            "placement": "before_start" if not before_text else "after",
        }
    return positions


def _hash_queue_for_files(image_files: list[Path]) -> dict[str, deque[int]]:
    by_hash: dict[str, deque[int]] = {}
    for p in image_files:
        idx = _image_index(p)
        if idx <= 0:
            continue
        digest = hashlib.sha1(p.read_bytes()).hexdigest()
        by_hash.setdefault(digest, deque()).append(idx)
    return by_hash


def _backfill_pdf(
    pdf_path: Path, image_files: list[Path]
) -> tuple[dict[int, dict[str, Any]], int | None]:
    import fitz

    remaining = _hash_queue_for_files(image_files)
    if not remaining:
        return {}, None

    with fitz.open(pdf_path) as doc:
        page_count = doc.page_count
        furniture = layout.boilerplate(doc)
        strip_page_numbers = layout.margin_page_number_bands(doc)

        counts: dict[int, int] = {}
        if page_count >= _TEMPLATE_IMAGE_MIN_PAGES:
            for p in doc:
                for xref in {im[0] for im in p.get_images(full=True)}:
                    counts[xref] = counts.get(xref, 0) + 1
        template_xrefs = {x for x, c in counts.items() if c >= _TEMPLATE_IMAGE_MIN_PAGES}

        recorded: list[tuple[int, int, int]] = []
        seen_hashes: set[str] = set()
        for page_idx, page in enumerate(doc):
            for im in page.get_images(full=True):
                xref = im[0]
                if xref in template_xrefs:
                    continue
                try:
                    info = doc.extract_image(xref)
                except Exception:
                    continue
                data = info.get("image")
                if not data:
                    continue
                digest = hashlib.sha1(data).hexdigest()
                if digest in seen_hashes:
                    continue
                seen_hashes.add(digest)
                queue = remaining.get(digest)
                if queue:
                    recorded.append((queue.popleft(), page_idx, xref))

        positions = compute_pdf_positions(
            doc,
            recorded,
            furniture=furniture,
            strip_page_numbers=strip_page_numbers,
        )
        return positions, page_count


# --------------------------------------------------------------------------- #
# Linear sequence anchor builder (shared by DOCX & PPTX)
# --------------------------------------------------------------------------- #
def _positions_from_linear_stream(
    stream: list[tuple[str, Any]],
    image_files: list[Path],
) -> dict[int, dict[str, Any]]:
    """Map linearized ``("text", page, s)`` / ``("image", page, y_ratio, sha1)`` items."""
    remaining = _hash_queue_for_files(image_files)
    if not remaining:
        return {}

    total = max(1, len(stream))
    positions: dict[int, dict[str, Any]] = {}
    last_text = ""

    # Precompute next text for each stream position
    next_texts: list[str] = [""] * len(stream)
    upcoming = ""
    for pos in range(len(stream) - 1, -1, -1):
        kind = stream[pos][0]
        if kind == "text":
            upcoming = _head_snippet(stream[pos][2])
        else:
            next_texts[pos] = upcoming

    for pos, item in enumerate(stream):
        if item[0] == "text":
            last_text = _tail_snippet(item[2])
            continue
        _, page_num, y_ratio, digest = item
        queue = remaining.get(digest)
        if not queue:
            continue
        idx = queue.popleft()
        positions[idx] = {
            "page": page_num,
            "y_ratio": round(y_ratio if y_ratio is not None else (pos / total), 4),
            "before_text": last_text,
            "after_text": next_texts[pos],
            "placement": "before_start" if not last_text else "after",
        }
    return positions


# --------------------------------------------------------------------------- #
# DOCX positioning
# --------------------------------------------------------------------------- #
def _docx_paragraph_image_hashes(paragraph) -> list[str]:
    hashes: list[str] = []
    part = getattr(paragraph, "part", None)
    rels = getattr(part, "rels", None)
    if rels is None:
        return hashes
    elem = paragraph._p
    for node in elem.iter():
        tag = node.tag.rsplit("}", 1)[-1]
        if tag == "blip":
            rid = node.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed")
        elif tag == "imagedata":
            rid = node.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id")
        else:
            rid = None
        if not rid or rid not in rels:
            continue
        try:
            blob = rels[rid].target_part.blob
        except Exception:  # noqa: BLE001
            continue
        if blob:
            hashes.append(hashlib.sha1(blob).hexdigest())
    return hashes


def compute_docx_positions(document, image_files: list[Path]) -> dict[int, dict[str, Any]]:
    """Build anchor entries for saved ``embedded/img_*`` from a python-docx Document."""
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    items = (
        list(document.iter_inner_content())
        if hasattr(document, "iter_inner_content")
        else [*document.paragraphs, *document.tables]
    )
    stream: list[tuple[str, Any]] = []
    for item in items:
        if isinstance(item, Table):
            row_texts = [
                " ".join(cell.text.strip() for cell in row.cells if cell.text.strip())
                for row in item.rows
            ]
            joined = _collapse_ws(" ".join(t for t in row_texts if t))
            if joined:
                stream.append(("text", None, joined))
            continue
        if not isinstance(item, Paragraph):
            continue
        txt = _collapse_ws(item.text)
        if txt:
            stream.append(("text", None, txt))
        for digest in _docx_paragraph_image_hashes(item):
            stream.append(("image", None, None, digest))

    return _positions_from_linear_stream(stream, image_files)


def _backfill_docx(
    docx_path: Path, image_files: list[Path]
) -> tuple[dict[int, dict[str, Any]], int | None]:
    import docx

    document = docx.Document(str(docx_path))
    return compute_docx_positions(document, image_files), None


# --------------------------------------------------------------------------- #
# PPTX positioning
# --------------------------------------------------------------------------- #
def _iter_pptx_shapes(shapes):
    for shape in shapes:
        yield shape
        if hasattr(shape, "shapes"):
            yield from _iter_pptx_shapes(shape.shapes)


_PPTX_CHROME_ROLES = {"FOOTER", "SLIDE_NUMBER", "DATE"}


def _pptx_is_chrome(shape) -> bool:
    if not getattr(shape, "is_placeholder", False):
        return False
    try:
        role = str(shape.placeholder_format.type).split()[0].strip("()")
    except Exception:  # noqa: BLE001
        return False
    return role in _PPTX_CHROME_ROLES


def compute_pptx_positions(
    presentation, image_files: list[Path]
) -> tuple[dict[int, dict[str, Any]], int | None]:
    """Build anchor entries for saved ``embedded/img_*`` from a python-pptx Presentation."""
    slide_count = len(presentation.slides) or None
    slide_h = float(getattr(presentation, "slide_height", 1) or 1)
    stream: list[tuple[str, Any]] = []

    for slide_idx, slide in enumerate(presentation.slides, start=1):
        ordered_shapes = sorted(
            _iter_pptx_shapes(slide.shapes),
            key=lambda s: (int(getattr(s, "top", 0) or 0), int(getattr(s, "left", 0) or 0)),
        )
        has_text_on_slide = False
        has_pic_on_slide = False
        pic_entries: list[tuple[int, float, str]] = []
        for shape in ordered_shapes:
            if _pptx_is_chrome(shape):
                continue
            if getattr(shape, "has_text_frame", False):
                txt = _collapse_ws(shape.text_frame.text.replace("\v", " ").replace("\x0b", " "))
                if txt:
                    stream.append(("text", slide_idx, txt))
                    has_text_on_slide = True
            if getattr(shape, "has_table", False):
                row_txt = _collapse_ws(
                    " ".join(
                        cell.text.strip()
                        for row in shape.table.rows
                        for cell in row.cells
                        if cell.text.strip()
                    )
                )
                if row_txt:
                    stream.append(("text", slide_idx, row_txt))
                    has_text_on_slide = True
            if hasattr(shape, "image"):
                try:
                    blob = shape.image.blob
                except Exception:  # noqa: BLE001
                    blob = b""
                if blob:
                    y_ratio = max(
                        0.0,
                        min(1.0, float(getattr(shape, "top", 0) or 0) / slide_h),
                    )
                    pic_entries.append((len(stream), y_ratio, hashlib.sha1(blob).hexdigest()))
                    stream.append(("image", slide_idx, y_ratio, hashlib.sha1(blob).hexdigest()))
                    has_pic_on_slide = True

        # pptx.py synthesizes "## Slide N" when a slide has images and no text blocks
        if has_pic_on_slide and not has_text_on_slide and pic_entries:
            first_pic_pos = pic_entries[0][0]
            stream.insert(first_pic_pos, ("text", slide_idx, f"Slide {slide_idx}"))

    return _positions_from_linear_stream(stream, image_files), slide_count


def _backfill_pptx(
    pptx_path: Path, image_files: list[Path]
) -> tuple[dict[int, dict[str, Any]], int | None]:
    from pptx import Presentation

    presentation = Presentation(str(pptx_path))
    return compute_pptx_positions(presentation, image_files)
