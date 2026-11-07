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
import re
from typing import Any

from app.services.extraction.typography import translate_symbols

logger = logging.getLogger(__name__)

# A "table" of one column, or one row, is almost always a false positive — a
# boxed callout or a rule under a heading. Rendering those as tables is worse
# than leaving them as prose.
_MIN_ROWS = 2
_MIN_COLS = 2


def find(page: Any) -> list[tuple[float, float, str]]:
    """The page's tables as ``(top, bottom, markdown)``, in reading order.

    Positions rather than composed text, because the prose around a table is
    rendered from its typography (``layout.py``) — bullets, emphasis, nesting —
    and pdfplumber's ``extract_text`` gives back a flat string that has none of
    that. So this returns *where* each table is, and the caller fills the gaps.

    An empty list means "nothing table-shaped here", which is not an error.
    """
    try:
        found = [t for t in page.find_tables() if _is_real_table(t)]
    except Exception:  # noqa: BLE001 - a page pdfplumber cannot parse
        logger.debug("Table detection failed on a page; using plain text.")
        return []

    found.sort(key=lambda t: t.bbox[1])  # top to bottom

    out: list[tuple[float, float, str]] = []
    for table in found:
        markdown = _to_markdown(table)
        if markdown:
            out.append((table.bbox[1], table.bbox[3], markdown))
    return out


def _is_real_table(table: Any) -> bool:
    try:
        raw_rows = table.extract()
    except Exception:  # noqa: BLE001
        return False
    if not raw_rows or len(raw_rows) < _MIN_ROWS:
        return False

    rows = [[_clean_cell(cell) for cell in row] for row in raw_rows]
    rows = [r for r in rows if any(cell for cell in r)]
    if len(rows) < _MIN_ROWS:
        return False

    width = max((len(r) for r in rows), default=0)
    if width < _MIN_COLS:
        return False
    padded = [r + [""] * (width - len(r)) for r in rows]

    # Prune columns that are empty across every row (e.g. background-shading
    # boxes in PDFs that pdfplumber mistakes for a 2-column grid with a blank
    # right column).
    active_cols = [c for c in range(width) if any(r[c] for r in padded)]
    if len(active_cols) < _MIN_COLS:
        return False

    # A genuine multi-column table has >=2 populated cells on most rows (or at
    # least 2 rows), whereas a shaded paragraph block with one indented line has
    # almost every row in a single column.
    multi_col_rows = sum(1 for r in padded if sum(1 for c in active_cols if r[c]) >= 2)
    return multi_col_rows >= 2


def _to_markdown(table: Any) -> str:
    """Render one pdfplumber table as a Markdown table."""
    try:
        return rows_to_markdown(table.extract())
    except Exception:  # noqa: BLE001
        return ""


def rows_to_markdown(raw_rows: list) -> str:
    """Render rows of cells as a Markdown table, or ``""`` if there is no table.

    Shared by every extractor that finds a grid — PDF ruling lines, a Word
    table, a PowerPoint table — because a table is a table, and three different
    renderings of one would give the screen, the Word export and the voice three
    different documents.

    Cells are flattened to a single line: a newline inside a cell would break
    the row, and the wrapping belongs to the page rather than to the content.
    Pipes are escaped so a cell containing one cannot forge a column.
    """
    rows = [[_clean_cell(cell) for cell in row] for row in raw_rows]
    rows = [r for r in rows if any(cell for cell in r)]
    if len(rows) < _MIN_ROWS:
        return ""

    width = max(len(r) for r in rows)
    if width < _MIN_COLS:
        return ""
    rows = [r + [""] * (width - len(r)) for r in rows]

    # Drop completely empty columns so single-column boxes never render with a
    # phantom blank column (`| text |  |`).
    active_cols = [c for c in range(width) if any(r[c] for r in rows)]
    if len(active_cols) < _MIN_COLS:
        return ""
    rows = [[r[c] for c in active_cols] for r in rows]
    width = len(active_cols)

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


# Symbol/Wingdings bullets, which extract into the private use area. A cell
# often opens with one, and it is a character no font draws and no voice speaks.
#
# Written as escapes rather than as the characters themselves: they are
# invisible in an editor and do not survive every tool that touches a file. This
# pattern had already been silently reduced to a bare "-", which stripped the
# leading hyphen off any cell that legitimately began with one.
_PRIVATE_USE = re.compile("[\uf000-\uf0ff]\\s*")


def _clean_cell(cell: Any) -> str:
    text = " ".join(str(cell or "").split())
    text = translate_symbols(_PRIVATE_USE.sub("", text, count=1))
    return text.replace("|", "\\|")
