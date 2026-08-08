"""Export text as a formatted Word document (§5.13).

Summarize and Explain are generated as Markdown so the screen can show headings
and bullet points. A plain-text download throws all of that away — the user gets
a wall of prose with literal `##` and `**` in it, which is worse than what they
were looking at.

This walks the same Markdown and produces a real ``.docx``: heading styles,
bullet and numbered lists (including one level of nesting), and bold/italic/code
as character formatting. The result is editable in Word, Google Docs, or
LibreOffice, which a PDF would not be.

``python-docx`` is already a dependency — it is how DOCX uploads are *read* — so
this adds no install weight. That is why Word is the export format and PDF is not:
the usable PDF renderers need system libraries (GTK for WeasyPrint), which would
have to be present on every machine of an app that ships to run offline.

Everything here is pure: it takes text and returns bytes, touching neither the
database nor the filesystem.
"""

from __future__ import annotations

import io
import re

# --- block-level patterns (mirrors audio/speech_text.py, different output) --- #
_HEADING = re.compile(r"^[ \t]{0,3}(?P<hashes>#{1,6})[ \t]+(?P<text>.+?)[ \t]*#*$")
_BULLET = re.compile(r"^(?P<indent>[ \t]*)[-*+][ \t]+(?P<text>.+)$")
_ORDERED = re.compile(r"^(?P<indent>[ \t]*)\d+[.)][ \t]+(?P<text>.+)$")
_QUOTE = re.compile(r"^[ \t]*>[ \t]?(?P<text>.*)$")
_RULE = re.compile(r"^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$")
_FENCE = re.compile(r"^[ \t]*(?:```|~~~)")

# --- inline formatting ------------------------------------------------------ #
# Ordered longest-first so `**bold**` is never read as two `*italic*` markers.
_INLINE = re.compile(
    r"(?P<bold_italic>\*\*\*(?P<bi>.+?)\*\*\*)"
    r"|(?P<bold>\*\*(?P<b>.+?)\*\*|__(?P<b2>.+?)__)"
    r"|(?P<italic>\*(?P<i>[^*]+?)\*|_(?P<i2>[^_]+?)_)"
    r"|(?P<code>`(?P<c>[^`]+?)`)"
    r"|(?P<link>\[(?P<label>[^\]]*)\]\([^)]*\))"
)


# Typography. Word's default template gives 11pt body and a Heading 2 barely
# larger than it, so a document whose sections are all `##` came out looking
# flat — one big coloured title and an undifferentiated wall beneath it.
#
# These are applied to the document's own styles rather than to each run, so the
# result stays editable: changing "Heading 2" in Word restyles every heading at
# once, which is what someone who opens this in Word will expect.
_BODY_PT = 12

# Sized so adjacent levels are actually distinguishable at a glance. `##` is by
# far the most common heading in our output, so Heading 2 gets a size that reads
# as a real section head rather than emphasised body text.
_HEADING_PT = {1: 17, 2: 15, 3: 13, 4: 12}

# The product's own blue (--blue-ink in globals.css), so an exported document
# looks like it came from VoxMind rather than from Word's default template.
_HEADING_RGB = (0x1F, 0x62, 0xD6)
_TITLE_PT = 26


def markdown_to_docx(text: str, *, title: str | None = None) -> bytes:
    """Render Markdown ``text`` as a .docx file and return its bytes."""
    from docx import Document

    document = Document()
    _apply_theme(document)

    if title:
        document.add_heading(title, level=0)

    for block in _blocks(text or ""):
        _render(document, block)

    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def _apply_theme(document) -> None:
    """Give the document a real visual hierarchy before anything is written."""
    from docx.shared import Pt, RGBColor

    colour = RGBColor(*_HEADING_RGB)

    # Body. Lists and quotes inherit from Normal, so this covers them too.
    normal = document.styles["Normal"]
    normal.font.size = Pt(_BODY_PT)

    for level, size in _HEADING_PT.items():
        try:
            style = document.styles[f"Heading {level}"]
        except KeyError:  # pragma: no cover - present in the default template
            continue
        style.font.size = Pt(size)
        style.font.bold = True
        style.font.color.rgb = colour
        # Word's built-in headings inherit a lighter face; the body font keeps
        # the document looking like one piece rather than two.
        style.font.name = normal.font.name

    try:
        title_style = document.styles["Title"]
    except KeyError:  # pragma: no cover - present in the default template
        return
    title_style.font.size = Pt(_TITLE_PT)
    title_style.font.bold = True
    title_style.font.color.rgb = colour


# --------------------------------------------------------------------------- #
# Parsing — a line classifier, not a full Markdown implementation. The input is
# our own model output plus extracted document text, not arbitrary Markdown.
# --------------------------------------------------------------------------- #
def _blocks(text: str) -> list[dict]:
    """Classify lines into blocks: heading / bullet / number / quote / paragraph."""
    blocks: list[dict] = []
    paragraph: list[str] = []
    in_fence = False

    def flush() -> None:
        if paragraph:
            blocks.append({"kind": "p", "text": " ".join(paragraph).strip()})
            paragraph.clear()

    for raw in (text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = raw.rstrip()

        if _FENCE.match(line):
            # Keep fenced contents as plain paragraphs; drop the fence markers.
            flush()
            in_fence = not in_fence
            continue
        if in_fence:
            blocks.append({"kind": "code", "text": raw})
            continue

        if not line.strip():
            flush()
            continue
        if _RULE.match(line):
            flush()
            continue

        heading = _HEADING.match(line)
        if heading:
            flush()
            blocks.append(
                {
                    "kind": "h",
                    "level": len(heading.group("hashes")),
                    "text": heading.group("text").strip(),
                }
            )
            continue

        bullet = _BULLET.match(line)
        if bullet:
            flush()
            blocks.append(
                {
                    "kind": "ul",
                    "level": _depth(bullet.group("indent")),
                    "text": bullet.group("text").strip(),
                }
            )
            continue

        ordered = _ORDERED.match(line)
        if ordered:
            flush()
            blocks.append(
                {
                    "kind": "ol",
                    "level": _depth(ordered.group("indent")),
                    "text": ordered.group("text").strip(),
                }
            )
            continue

        quote = _QUOTE.match(line)
        if quote:
            flush()
            blocks.append({"kind": "quote", "text": quote.group("text").strip()})
            continue

        # Otherwise it continues the current paragraph (Markdown soft-wraps).
        paragraph.append(line.strip())

    flush()
    return blocks


def _depth(indent: str) -> int:
    """Nesting depth from leading whitespace. Word's list styles stop at 3."""
    width = indent.replace("\t", "    ").count(" ")
    return min(width // 2, 2)


# --------------------------------------------------------------------------- #
# Rendering
# --------------------------------------------------------------------------- #
def _render(document, block: dict) -> None:
    kind = block["kind"]

    if kind == "h":
        # Cap at Word's Heading 4 — deeper nesting stops being visually distinct.
        document.add_heading(block["text"], level=min(block["level"], 4))
        return

    if kind in ("ul", "ol"):
        base = "List Bullet" if kind == "ul" else "List Number"
        level = block["level"]
        style = base if level == 0 else f"{base} {level + 1}"
        paragraph = _add_paragraph(document, style, base)
        _add_runs(paragraph, block["text"])
        return

    if kind == "quote":
        paragraph = _add_paragraph(document, "Quote", None)
        _add_runs(paragraph, block["text"])
        return

    if kind == "code":
        paragraph = document.add_paragraph()
        run = paragraph.add_run(block["text"])
        run.font.name = "Consolas"
        return

    paragraph = document.add_paragraph()
    _add_runs(paragraph, block["text"])


def _add_paragraph(document, style: str, fallback: str | None):
    """Add a styled paragraph, falling back when a style is absent.

    Nested list styles ("List Bullet 2") exist in the default template but a
    custom one may not carry them, and an unknown style raises rather than
    degrading — so a missing style must never lose the user's content.
    """
    try:
        return document.add_paragraph(style=style)
    except KeyError:
        if fallback:
            try:
                return document.add_paragraph(style=fallback)
            except KeyError:
                pass
        return document.add_paragraph()


def _add_runs(paragraph, text: str) -> None:
    """Split inline Markdown into formatted runs."""
    position = 0
    for match in _INLINE.finditer(text):
        if match.start() > position:
            paragraph.add_run(text[position : match.start()])

        if match.group("bold_italic"):
            run = paragraph.add_run(match.group("bi"))
            run.bold = True
            run.italic = True
        elif match.group("bold"):
            run = paragraph.add_run(match.group("b") or match.group("b2"))
            run.bold = True
        elif match.group("italic"):
            run = paragraph.add_run(match.group("i") or match.group("i2"))
            run.italic = True
        elif match.group("code"):
            run = paragraph.add_run(match.group("c"))
            run.font.name = "Consolas"
        elif match.group("link"):
            # Keep the label; a bare URL is noise in a document meant to be read.
            paragraph.add_run(match.group("label"))

        position = match.end()

    if position < len(text):
        paragraph.add_run(text[position:])
