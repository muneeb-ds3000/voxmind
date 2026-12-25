"""DOCX extractor — python-docx for text, the zip container for embedded images.

Text is collected from paragraphs and tables in document order (FR-04). Embedded
images live under ``word/media/`` in the .docx zip and are copied out verbatim
and counted.

A Word file states its headings outright, in the paragraph's style, so they are
carried through as Markdown rather than being flattened into prose and guessed at
later — the same structure ``headings.py`` has to reconstruct from fonts for a
PDF, available here for free.
"""

from __future__ import annotations

import re
import zipfile
from pathlib import Path

from app.services.extraction import headings, image_positions, tables
from app.services.extraction.extractors import ExtractionResult
from app.services.extraction.media_safety import ALLOWED_MEDIA_EXTS, sanitize_svg_bytes
from app.services.extraction.typography import emphasise

# "Heading 1".."Heading 9" in the default template. Word localises style names,
# but python-docx reports the built-in English name for built-in styles.
_HEADING_STYLE = re.compile(r"^Heading (?P<level>[1-9])$")
# Markdown has six levels; Word has nine plus a Title.
_MAX_LEVEL = 6


def extract(file_path: Path, embedded_dir: Path | None = None) -> ExtractionResult:
    import docx  # python-docx
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    file_path = Path(file_path)
    document = docx.Document(str(file_path))

    # Plenty of documents never touch the Heading styles and mark their sections
    # by setting the whole line bold — the same convention a PDF uses, and the
    # same test applies. Measured first, because in a document that is mostly
    # bold, bold means nothing.
    use_bold = _bold_ratio(document) < headings.MAX_BOLD_RATIO
    ordered_nums = _ordered_num_formats(document)

    # Blocks, not lines. Word paragraphs are separate blocks and Markdown joins
    # consecutive lines into one paragraph, so writing them out with a single
    # newline glued a heading-like lead-in onto the prose above it. Consecutive
    # list items are the exception: they must stay adjacent to remain one list.
    # Iterating `iter_inner_content()` keeps tables where they appear in the
    # document flow rather than pushing all tables to the end.
    blocks: list[str] = []
    ord_counters: dict[int, int] = {}
    items = (
        list(document.iter_inner_content())
        if hasattr(document, "iter_inner_content")
        else [*document.paragraphs, *document.tables]
    )
    for item in items:
        if isinstance(item, Table):
            ord_counters.clear()
            markdown = tables.rows_to_markdown(
                [[cell.text for cell in row.cells] for row in item.rows]
            )
            if markdown:
                blocks.append(markdown)
            continue

        if not isinstance(item, Paragraph):
            continue
        paragraph = item
        if not paragraph.text.strip():
            if _is_horizontal_rule(paragraph):
                ord_counters.clear()
                if blocks and blocks[-1] != "---":
                    blocks.append("---")
            continue
        level = _heading_level(paragraph)
        list_info = _list_info(paragraph, ordered_nums)
        if not level and list_info is None and use_bold and _is_bold_heading(paragraph):
            level = 2

        if level:
            ord_counters.clear()
            blocks.append(f"{'#' * level} {paragraph.text.strip()}")
        elif list_info is not None:
            indent, is_ordered = list_info
            if is_ordered:
                ord_counters[indent] = ord_counters.get(indent, 0) + 1
                for deeper in [k for k in ord_counters if k > indent]:
                    del ord_counters[deeper]
                marker = f"{ord_counters[indent]}."
            else:
                marker = "-"
            # CommonMark requires 4 spaces (at least len("1. ") = 3) so nested
            # sub-bullets stay inside numbered parent items without breaking <ol>.
            item_line = f"{'    ' * indent}{marker} {_with_emphasis(paragraph).strip()}"
            if blocks and _is_list_block(blocks[-1]):
                blocks[-1] += f"\n{item_line}"
            else:
                blocks.append(item_line)
        else:
            ord_counters.clear()
            blocks.append(_with_emphasis(paragraph).strip())
            if _has_bottom_rule_border(paragraph) and blocks[-1] != "---":
                blocks.append("---")

    while blocks and blocks[-1] == "---":
        blocks.pop()
    text = "\n\n".join(b for b in blocks if b.strip()).strip()
    embedded_count = (
        _extract_media(file_path, embedded_dir) if embedded_dir is not None else 0
    )
    if embedded_dir is not None and embedded_count > 0:
        positions = image_positions.compute_docx_positions(
            document, image_positions.ordered_image_files(embedded_dir)
        )
        image_positions.save_positions(embedded_dir, positions)
    return ExtractionResult(text=text, embedded_image_count=embedded_count)


def _runs_of(paragraph) -> list:
    return [r for r in paragraph.runs if r.text.strip()]


def _bold_ratio(document) -> float:
    """How much of the document's text is bold."""
    bold = total = 0
    for paragraph in document.paragraphs:
        for run in _runs_of(paragraph):
            length = len(run.text.strip())
            total += length
            if run.bold:
                bold += length
    return bold / total if total else 0.0


def _is_bold_heading(paragraph) -> bool:
    """Whether a wholly-bold paragraph is acting as a section heading.

    The word-level test is ``headings.could_be_heading`` — the same one the PDF
    path uses — so "1. Software Testing – Meaning and Purpose" is a heading in a
    Word file for exactly the reason it is one in a PDF, and the two do not
    drift apart.
    """
    runs = _runs_of(paragraph)
    if not runs or not all(run.bold for run in runs):
        return False
    return headings.could_be_heading(paragraph.text.strip())


_ORDERED_NUM_FMTS = {
    "decimal",
    "decimalZero",
    "lowerLetter",
    "upperLetter",
    "lowerRoman",
    "upperRoman",
}
_W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def _is_list_block(block: str) -> bool:
    first = block.lstrip()
    return first.startswith("- ") or bool(re.match(r"^\d+\.\s+", first))


def _has_bottom_rule_border(paragraph) -> bool:
    """True when the paragraph carries a visible bottom border acting as a topic rule."""
    try:
        ppr = getattr(paragraph._p, "pPr", None)
        if ppr is None:
            return False
        pbdr = ppr.find(f"{_W_NS}pBdr")
        if pbdr is None:
            return False
        bottom = pbdr.find(f"{_W_NS}bottom")
        if bottom is None:
            return False
        val = (bottom.get(f"{_W_NS}val") or "").lower()
        return val not in ("", "none", "nil")
    except Exception:  # noqa: BLE001
        return False


def _is_horizontal_rule(paragraph) -> bool:
    """True when an empty-text Word paragraph renders a horizontal divider bar.

    Word stores inserted horizontal rules either as a VML ``<v:rect o:hr="t"/>``
    inside ``<w:pict>`` or as an empty paragraph with a bottom ``<w:pBdr>``.
    """
    if _has_bottom_rule_border(paragraph):
        return True
    try:
        xml = paragraph._p.xml or ""
        return 'o:hr="t"' in xml or "o:hr='t'" in xml
    except Exception:  # noqa: BLE001
        return False


def _ordered_num_formats(document) -> dict[tuple[int, int], bool]:
    """Map ``(numId, ilvl) -> is_ordered`` by reading ``word/numbering.xml``."""
    out: dict[tuple[int, int], bool] = {}
    try:
        numbering_part = getattr(document.part, "numbering_part", None)
        if numbering_part is None:
            return out
        root = numbering_part._element
        abstract_fmts: dict[int, dict[int, bool]] = {}
        for ab in root.findall(f"{_W_NS}abstractNum"):
            ab_id_raw = ab.get(f"{_W_NS}abstractNumId")
            if ab_id_raw is None:
                continue
            ab_id = int(ab_id_raw)
            lvl_map: dict[int, bool] = {}
            for lvl in ab.findall(f"{_W_NS}lvl"):
                ilvl_raw = lvl.get(f"{_W_NS}ilvl")
                if ilvl_raw is None:
                    continue
                fmt_el = lvl.find(f"{_W_NS}numFmt")
                fmt_val = fmt_el.get(f"{_W_NS}val") if fmt_el is not None else ""
                lvl_map[int(ilvl_raw)] = fmt_val in _ORDERED_NUM_FMTS
            abstract_fmts[ab_id] = lvl_map

        for num in root.findall(f"{_W_NS}num"):
            num_id_raw = num.get(f"{_W_NS}numId")
            ab_ref = num.find(f"{_W_NS}abstractNumId")
            if num_id_raw is None or ab_ref is None:
                continue
            ab_ref_val = ab_ref.get(f"{_W_NS}val")
            if ab_ref_val is None:
                continue
            num_id = int(num_id_raw)
            ab_id = int(ab_ref_val)
            for ilvl, is_ord in abstract_fmts.get(ab_id, {}).items():
                out[(num_id, ilvl)] = is_ord
    except Exception:  # noqa: BLE001 - missing or malformed numbering.xml
        return {}
    return out


def _list_info(
    paragraph, ordered_nums: dict[tuple[int, int], bool]
) -> tuple[int, bool] | None:
    """Return ``(indent_level, is_ordered)`` if this paragraph is a list item.

    Checks direct paragraph ``w:numPr`` first, then inherits from ``paragraph.style``
    (Word's built-in ``List Number`` / ``List Bullet`` styles carry numbering on
    the style definition rather than inline on each paragraph).
    """
    try:
        num_pr = None
        properties = getattr(paragraph._p, "pPr", None)
        if properties is not None and properties.numPr is not None:
            num_pr = properties.numPr
        else:
            style = getattr(paragraph, "style", None)
            seen = set()
            while style is not None and id(style) not in seen:
                seen.add(id(style))
                st_ppr = getattr(getattr(style, "element", None), "pPr", None)
                if st_ppr is not None and st_ppr.numPr is not None:
                    num_pr = st_ppr.numPr
                    break
                style = getattr(style, "base_style", None)

        if num_pr is not None:
            level_el = num_pr.ilvl
            num_el = num_pr.numId
            ilvl = int(level_el.val) if level_el is not None and level_el.val is not None else 0
            num_id = int(num_el.val) if num_el is not None and num_el.val is not None else None
            is_ordered = (
                bool(ordered_nums.get((num_id, ilvl), False))
                if num_id is not None
                else False
            )
            style_name = str(getattr(getattr(paragraph, "style", None), "name", "") or "")
            if not is_ordered and style_name.startswith("List Number"):
                is_ordered = True
            return min(max(ilvl, 0), 2), is_ordered

        # Final fallback for built-in Word list style names without embedded numbering.xml
        style_name = str(getattr(getattr(paragraph, "style", None), "name", "") or "")
        m_num = re.match(r"^List Number(?:\s+(\d+))?$", style_name)
        if m_num:
            depth = min(max(int(m_num.group(1) or 1) - 1, 0), 2)
            return depth, True
        m_bul = re.match(r"^List Bullet(?:\s+(\d+))?$", style_name)
        if m_bul:
            depth = min(max(int(m_bul.group(1) or 1) - 1, 0), 2)
            return depth, False
        return None
    except Exception:  # noqa: BLE001 - an unusual or malformed paragraph
        return None


def _list_level(paragraph) -> int | None:
    """Nesting level if this paragraph is a list item, else ``None``."""
    info = _list_info(paragraph, {})
    return info[0] if info is not None else None


def _with_emphasis(paragraph) -> str:
    """The paragraph's runs, with bold and italic kept as Markdown."""
    rendered = emphasise([(r.text, bool(r.bold), bool(r.italic)) for r in paragraph.runs])
    return rendered or paragraph.text


def _heading_level(paragraph) -> int:
    """Markdown heading level for a paragraph, or 0 if it is body text.

    A missing or unnamed style is body text — a document that styles nothing is
    the normal case, not an error, and must still extract cleanly.
    """
    name = getattr(getattr(paragraph, "style", None), "name", None)
    if not name:
        return 0
    if name == "Title":
        return 1
    match = _HEADING_STYLE.match(name)
    return min(int(match.group("level")), _MAX_LEVEL) if match else 0


def _extract_media(file_path: Path, embedded_dir: Path) -> int:
    """Copy allowlisted ``word/media/*`` images out of the docx zip; return how many."""
    saved = 0
    with zipfile.ZipFile(file_path) as zf:
        for name in zf.namelist():
            if name.startswith("word/media/") and not name.endswith("/"):
                ext = Path(name).suffix.lower()
                if ext not in ALLOWED_MEDIA_EXTS:
                    continue
                data = zf.read(name)
                if not data:
                    continue
                if ext == ".svg":
                    data = sanitize_svg_bytes(data)
                embedded_dir.mkdir(parents=True, exist_ok=True)
                saved += 1
                (embedded_dir / f"img_{saved}{ext}").write_bytes(data)
    return saved
