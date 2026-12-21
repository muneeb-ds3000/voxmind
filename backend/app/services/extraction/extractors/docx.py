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

    # Blocks, not lines. Word paragraphs are separate blocks and Markdown joins
    # consecutive lines into one paragraph, so writing them out with a single
    # newline glued a heading-like lead-in onto the prose above it. Consecutive
    # list items are the exception: they must stay adjacent to remain one list.
    # Iterating `iter_inner_content()` keeps tables where they appear in the
    # document flow rather than pushing all tables to the end.
    blocks: list[str] = []
    items = (
        list(document.iter_inner_content())
        if hasattr(document, "iter_inner_content")
        else [*document.paragraphs, *document.tables]
    )
    for item in items:
        if isinstance(item, Table):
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
            continue
        level = _heading_level(paragraph)
        indent = _list_level(paragraph)
        if not level and indent is None and use_bold and _is_bold_heading(paragraph):
            level = 2

        if level:
            blocks.append(f"{'#' * level} {paragraph.text.strip()}")
        elif indent is not None:
            bullet_line = f"{'  ' * indent}- {_with_emphasis(paragraph).strip()}"
            if blocks and blocks[-1].lstrip().startswith("- "):
                blocks[-1] += f"\n{bullet_line}"
            else:
                blocks.append(bullet_line)
        else:
            blocks.append(_with_emphasis(paragraph).strip())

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


def _list_level(paragraph) -> int | None:
    """Nesting level if this paragraph is a list item, else ``None``.

    Word stores the fact in the paragraph's numbering properties (``w:numPr``),
    which is what both bulleted and numbered lists carry — the "List Paragraph"
    style name is only a convention and plenty of documents bullet without it.
    Reading the XML is the reliable test, and it is where the indent level lives
    anyway.
    """
    try:
        properties = paragraph._p.pPr
        if properties is None or properties.numPr is None:
            return None
        level = properties.numPr.ilvl
        return min(int(level.val) if level is not None and level.val is not None else 0, 2)
    except Exception:  # noqa: BLE001 - an unusual or malformed paragraph
        return None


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
