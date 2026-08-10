"""Recover tables from a PDF page as Markdown instead of flattened text.

PyMuPDF returns a page as a stream of positioned text. For prose that is fine;
for a table it is destructive. The cells arrive in whatever order their
coordinates suggest, so a two-column table comes out as fragments of both
columns interleaved — readable as a picture of the page, meaningless as text.
Read aloud, it is gibberish; summarized, it feeds the model nonsense.

pdfplumber can find the ruling lines and give back real rows and columns, so a
table can be emitted as a Markdown table. Everything downstream then works from
structure rather than guesswork: ``speech_text`` narrates rows with their column
headers, ``document_export`` writes a real Word table, and the model sees an
actual grid.

Page content is rebuilt top to bottom — text above the first table, the table,
text between tables, and so on — so a table stays where it was rather than being
appended to the end of the page.

The whole module is best-effort. pdfplumber can fail on a malformed page, and a
table it cannot see is not an error: the caller falls back to plain text, which
is exactly what happened before this existed.
"""

from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger(__name__)

# A "table" of one column, or one row, is almost always a false positive — a
# boxed callout or a rule under a heading. Rendering those as tables is worse
# than leaving them as prose.
_MIN_ROWS = 2
_MIN_COLS = 2


def page_text_with_tables(page: Any) -> str | None:
    """Return the page as text with its tables as Markdown, or ``None``.

    ``None`` means "nothing table-shaped here" — the caller should use its own
    text extraction rather than this module's.
    """
    try:
        found = [t for t in page.find_tables() if _is_real_table(t)]
    except Exception:  # noqa: BLE001 - a page pdfplumber cannot parse
        logger.debug("Table detection failed on a page; using plain text.")
        return None

    if not found:
        return None

    found.sort(key=lambda t: t.bbox[1])  # top to bottom

    parts: list[str] = []
    cursor = 0.0
    for table in found:
        top, bottom = table.bbox[1], table.bbox[3]
        above = _crop_text(page, cursor, top)
        if above:
            parts.append(above)
        markdown = _to_markdown(table)
        if markdown:
            parts.append(markdown)
        cursor = bottom

    trailing = _crop_text(page, cursor, page.height)
    if trailing:
        parts.append(trailing)

    return "\n\n".join(parts).strip() or None


def _is_real_table(table: Any) -> bool:
    try:
        rows = table.extract()
    except Exception:  # noqa: BLE001
        return False
    if len(rows) < _MIN_ROWS:
        return False
    return max((len(r) for r in rows), default=0) >= _MIN_COLS


def _crop_text(page: Any, top: float, bottom: float) -> str:
    """Text from a horizontal band of the page."""
    if bottom - top < 1:
        return ""
    try:
        band = page.crop((0, max(top, 0), page.width, min(bottom, page.height)))
        return (band.extract_text() or "").strip()
    except Exception:  # noqa: BLE001 - a crop outside the page box
        return ""


def _to_markdown(table: Any) -> str:
    """Render one table as a Markdown table.

    Cells are flattened to a single line: a newline inside a cell would break
    the row, and the wrapping is the PDF's rather than the content's anyway.
    Pipes are escaped so a cell containing one cannot forge a column.
    """
    try:
        rows = [
            [_clean_cell(cell) for cell in row]
            for row in table.extract()
        ]
    except Exception:  # noqa: BLE001
        return ""

    rows = [r for r in rows if any(cell for cell in r)]
    if len(rows) < _MIN_ROWS:
        return ""

    width = max(len(r) for r in rows)
    rows = [r + [""] * (width - len(r)) for r in rows]

    header, *body = rows
    # A header row of blanks helps nobody; number the columns instead so the
    # spoken form still has labels to use.
    if not any(header):
        header = [f"Column {i + 1}" for i in range(width)]
        body = rows

    lines = [
        "| " + " | ".join(header) + " |",
        "| " + " | ".join("---" for _ in header) + " |",
    ]
    lines += ["| " + " | ".join(row) + " |" for row in body]
    return "\n".join(lines)


def _clean_cell(cell: Any) -> str:
    text = " ".join(str(cell or "").split())
    return text.replace("|", "\\|")
