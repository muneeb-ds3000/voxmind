"""PPTX extractor — python-pptx for slide text, the zip container for images.

Slide text is read shape-by-shape in slide order (FR-04). Slide/media images
live under ``ppt/media/`` in the .pptx zip and are copied out and counted.

Unlike a PDF, a deck does not have to be interrogated about its typography — it
*states* its structure, and this reads it rather than flattening it:

* The **title placeholder** is a heading. It is the one thing every slide has
  that names what follows, and it was arriving as another line of prose.
* **Body paragraphs** are bullets, and ``paragraph.level`` is their nesting —
  the outline depth the author typed, exactly.
* **Bold runs** are emphasis, and **tables** are tables.

That matters beyond looks. A deck extracted flat is a wall of undifferentiated
sentences: every slide title reads as a statement mid-paragraph, and the
Summarize prompt sees no sections. Ten of the test decks came out with zero
headings and zero lists between them.

Free-floating text boxes are left as plain lines. They are captions, footers and
labels rather than outline content, and bulleting them would invent structure
the author did not write.
"""

from __future__ import annotations

import re
import zipfile
from pathlib import Path

from app.services.extraction import tables
from app.services.extraction.extractors import ExtractionResult
from app.services.extraction.typography import emphasise

# Markdown nesting for a slide's outline level. Decks rarely go past three, and
# deeper than that stops being legible read aloud.
_MAX_LEVEL = 2
_LONE_PUNCT = re.compile(r"^[:;.,!?]+$")


def extract(file_path: Path, embedded_dir: Path | None = None) -> ExtractionResult:
    from pptx import Presentation  # python-pptx

    file_path = Path(file_path)
    presentation = Presentation(str(file_path))
    slide_count = len(presentation.slides)

    blocks: list[str] = []
    for slide in presentation.slides:
        for shape in slide.shapes:
            if shape.has_text_frame:
                lines = _text_frame(shape)
                if lines:
                    blocks.append("\n".join(lines))
            if getattr(shape, "has_table", False):
                markdown = tables.rows_to_markdown(
                    [[cell.text for cell in row.cells] for row in shape.table.rows]
                )
                if markdown:
                    blocks.append(markdown)

    # Merge any shape block that is just a standalone punctuation character (e.g.
    # a stray ":" in a separate text frame) onto the preceding block.
    merged_blocks: list[str] = []
    for blk in blocks:
        if _LONE_PUNCT.match(blk.strip()) and merged_blocks:
            merged_blocks[-1] = merged_blocks[-1].rstrip() + blk.strip()
        else:
            merged_blocks.append(blk)

    # One blank line between shapes. A shape IS a block — a title, a bullet
    # list, a caption — and without the separation Markdown runs consecutive
    # lines together: a deck built entirely from loose text boxes came out as a
    # single paragraph forty slides long, and an indented bullet landing under a
    # plain line was read as a code block.
    text = "\n\n".join(merged_blocks).strip()
    embedded_count = (
        _extract_media(file_path, embedded_dir) if embedded_dir is not None else 0
    )
    return ExtractionResult(
        text=text,
        page_count=slide_count if slide_count > 0 else None,
        embedded_image_count=embedded_count,
    )


# Placeholder roles, by name so a python-pptx enum change cannot silently break
# the mapping. `slide.shapes.title` is NOT used to spot the title: it builds a
# fresh proxy object on each access, so comparing shapes by identity against it
# is always false — which is why every deck extracted without a single heading.
_TITLE_ROLES = {"TITLE", "CENTER_TITLE", "VERTICAL_TITLE"}
# Repeated on every slide and worth nothing read aloud: the same copyright line
# forty times, and a slide number between every section.
_CHROME_ROLES = {"FOOTER", "SLIDE_NUMBER", "DATE"}


def _role_of(shape) -> str | None:
    """The placeholder role of a shape, or ``None`` if it is a loose text box."""
    if not getattr(shape, "is_placeholder", False):
        return None
    try:
        return str(shape.placeholder_format.type).split()[0].strip("()")
    except Exception:  # noqa: BLE001 - an unusual placeholder
        return None


def _text_frame(shape) -> list[str]:
    """One shape's paragraphs as Markdown lines."""
    role = _role_of(shape)
    if role in _CHROME_ROLES:
        return []

    is_title = role in _TITLE_ROLES
    # Content placeholders hold the slide's outline; a loose text box does not.
    is_outline = role is not None and not is_title and role != "SUBTITLE"

    paragraphs = [
        (p, _clean(p.text if is_title else _with_emphasis(p)))
        for p in shape.text_frame.paragraphs
    ]
    paragraphs = [(p, line) for p, line in paragraphs if line]

    # Outline levels are relative to the shape, not absolute. A slide whose
    # bullets all sit at level 2 with nothing above them is common, and writing
    # that out as four leading spaces makes an indented code block — Markdown
    # has no notion of a list item nested under nothing. Rebasing on the
    # shallowest level keeps the author's relative nesting and never orphans it.
    levels = [_level_of(p) for p, _ in paragraphs] if is_outline else []
    base = min(levels) if levels else 0

    out: list[str] = []
    for paragraph, line in paragraphs:
        if _LONE_PUNCT.match(line) and out:
            out[-1] = out[-1].rstrip() + line
            continue
        if is_title:
            # One heading per slide; further lines in the title shape are its
            # continuation, not more headings.
            out.append(f"## {line}" if not out else line)
        elif is_outline:
            level = min(_level_of(paragraph) - base, _MAX_LEVEL)
            out.append(f"{'  ' * level}- {line}")
        else:
            out.append(line)
    return out


def _level_of(paragraph) -> int:
    return max(getattr(paragraph, "level", 0) or 0, 0)


def _clean(text: str) -> str:
    """Collapse PowerPoint's soft line breaks, which are layout, not structure.

    A title split over three lines with vertical tabs is one title; left in, it
    becomes a stray control character in the middle of a heading.
    """
    return " ".join(text.replace("\v", " ").replace("\x0b", " ").split())


def _with_emphasis(paragraph) -> str:
    """The paragraph's runs, with bold and italic kept as Markdown.

    ``font.bold`` is None when inherited from the slide layout, which is not the
    same as False — only an explicit True is emphasis the author applied.
    """
    return emphasise(
        [
            (r.text.replace("\v", " ").replace("\x0b", " "), bool(r.font.bold), bool(r.font.italic))
            for r in paragraph.runs
        ]
    )


def _extract_media(file_path: Path, embedded_dir: Path) -> int:
    """Copy ``ppt/media/*`` entries out of the pptx zip; return how many."""
    saved = 0
    with zipfile.ZipFile(file_path) as zf:
        for name in zf.namelist():
            if name.startswith("ppt/media/") and not name.endswith("/"):
                data = zf.read(name)
                if not data:
                    continue
                embedded_dir.mkdir(parents=True, exist_ok=True)
                ext = Path(name).suffix or ".bin"
                saved += 1
                (embedded_dir / f"img_{saved}{ext}").write_bytes(data)
    return saved
