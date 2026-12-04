"""Recover a PDF's headings from its typography instead of guessing from words.

A PDF has no notion of a heading. What it has is a line the author made *look*
like one — bolder than the prose around it, or larger, and sitting alone on its
own line. ``page.get_text("text")`` returns a bare string, so all of that is
thrown away at extraction and every consumer downstream is left inferring
structure from word length alone.

That inference is why the same document exported with three different looks: a
section head followed by a long sentence was promoted, the identical-looking one
followed by a short bullet was not, and one that happened to start with "1." was
read as a numbered list item. Same role in the source, three fates in the output.

So headings are detected here, where the evidence still exists, and written into
the extracted text as Markdown ``##``. That is not a new convention — tables are
already emitted as Markdown by ``tables.py``, ``speech_text`` already narrates
``## X`` as a spoken sentence, and ``document_export`` already renders it as a
real Word heading. This just stops the structure being destroyed before they see
it.

Two signals, both relative to the document rather than absolute, because "big"
and "bold" only mean anything next to the body text they sit in:

* **Bold**, when the document is not mostly bold. A document set entirely in a
  bold face has no bold headings, it has a bold body.
* **Larger** than the most common size, which catches documents that use size
  alone.

And one structural veto: a heading is **alone on its horizontal band**. Bold
table header cells are the single biggest false positive — "Type", "Covers",
"Risk Type" are all bold, short, and capitalized — and what separates them from
a real heading is that they have a neighbour to the right.

Best-effort throughout. A document with nothing detectable returns nothing, and
the caller emits exactly the plain text it emitted before this existed.
"""

from __future__ import annotations

import logging
import re

from app.services.extraction.typography import (
    clean_unicode,
    join,
    normalise,  # noqa: F401 (re-exported)
    tracked_caps_info,
)

logger = logging.getLogger(__name__)

# PyMuPDF span flag bit 4 is "bold". Some fonts lie about the flag but name
# themselves honestly ("Aptos,Bold"), so both are checked.
_BOLD_FLAG = 1 << 4

# Above this share of bold characters, the document is bold *by default* and
# boldness stops distinguishing anything.
MAX_BOLD_RATIO = 0.35
# A size has to beat the body by this much to read as a heading on its own.
_LARGER_THAN_BODY = 1.15
# Longer than this and it is a sentence, whatever it is set in.
_MAX_HEADING_CHARS = 80
# Markdown levels available to headings; the largest size gets the first.
_LEVELS = (2, 3, 4)


def detect(doc, furniture: set[str] | None = None) -> dict[int, dict[str, int]]:
    """Map page index -> ``{heading text: markdown level}`` for a PyMuPDF doc."""
    try:
        body_size, bold_ratio = _profile(doc)
    except Exception:  # noqa: BLE001 - never let styling break extraction
        logger.warning("Heading detection failed; using plain text.", exc_info=True)
        return {}

    use_bold = bold_ratio < MAX_BOLD_RATIO

    try:
        candidates: dict[int, dict[str, float]] = {}
        for index, page in enumerate(doc):
            found = _page_candidates(page, body_size, use_bold, furniture=furniture)
            if found:
                candidates[index] = found
    except Exception:  # noqa: BLE001
        logger.warning("Heading detection failed; using plain text.", exc_info=True)
        return {}

    sizes = sorted({size for page in candidates.values() for size in page.values()}, reverse=True)
    level_for = {size: _LEVELS[min(rank, len(_LEVELS) - 1)] for rank, size in enumerate(sizes)}

    return {
        index: {text: level_for[size] for text, size in page.items()}
        for index, page in candidates.items()
    }


# --------------------------------------------------------------------------- #
# Detection
# --------------------------------------------------------------------------- #
def bold_is_meaningful(doc) -> bool:
    """Whether bold distinguishes anything in this document.

    A document set entirely in a bold face has no bold *emphasis* — it has a
    bold body. Marking every run of it as ``**bold**`` wraps the whole text in
    markers and renders the page uniformly heavy, which says nothing and reads
    worse than plain. The heading detector already refuses to treat bold as a
    signal here; the emphasis renderer has to make the same judgement, from the
    same measurement.
    """
    try:
        _, bold_ratio = _profile(doc)
    except Exception:  # noqa: BLE001 - never let this break extraction
        return True
    return bold_ratio < MAX_BOLD_RATIO


def _profile(doc) -> tuple[float, float]:
    """The document's body size, and how much of it is bold."""
    sizes: dict[float, int] = {}
    bold_chars = 0
    total_chars = 0

    for page in doc:
        for line in _lines(page):
            sizes[line["size"]] = sizes.get(line["size"], 0) + line["chars"]
            total_chars += line["chars"]
            if line["bold"]:
                bold_chars += line["chars"]

    body_size = max(sizes, key=lambda s: sizes[s]) if sizes else 12.0
    return body_size, (bold_chars / total_chars if total_chars else 0.0)


def _is_centered_tracked_heading(
    line: dict,
    lines: list[dict],
    body_size: float,
    page_width: float,
    page_height: float,
    furniture: set[str] | None,
) -> bool:
    """Recognise standalone centered, letter-spaced ALL-CAPS section titles."""
    text = line["text"]
    if furniture and normalise(text) in furniture:
        return False
    if page_height > 0 and not (0.095 * page_height <= line["middle"] <= 0.85 * page_height):
        return False
    if line.get("tracking_em", 0.0) < 0.06:
        return False
    letters = [c for c in text if c.isalpha()]
    if not (4 <= len(letters) <= 60 and all(c.isupper() for c in letters)):
        return False

    x0, y0, x1, y1 = line["bbox"]
    if page_width <= 0:
        return False
    if (x1 - x0) >= page_width * 0.75:
        return False
    if abs(((x0 + x1) / 2) - page_width / 2) > page_width * 0.08:
        return False

    # Exclude author bylines directly underneath a larger title on the same page.
    above_max_size = max(
        (other["size"] for other in lines if other is not line and other["bbox"][3] <= y0 + 2.0),
        default=0.0,
    )
    if above_max_size >= body_size * 1.3:
        return False

    below_y0s = [other["bbox"][1] for other in lines if other is not line and other["bbox"][1] > y1 + 1.0]
    if not below_y0s:
        return False
    min_gap = min(below_y0s) - y1
    return min_gap >= max(line["height"] * 2.0, 22.0)


def _page_candidates(
    page,
    body_size: float,
    use_bold: bool,
    furniture: set[str] | None = None,
) -> dict[str, float]:
    """Heading text -> its size, for one page."""
    lines = _lines(page)
    rect = getattr(page, "rect", None)
    page_width = float(getattr(rect, "width", 0.0) or 0.0)
    page_height = float(getattr(rect, "height", 0.0) or 0.0)
    found: dict[str, float] = {}

    for line in lines:
        text = line["text"]
        if not could_be_heading(text):
            continue
        larger = line["size"] >= body_size * _LARGER_THAN_BODY
        bold_hit = use_bold and line["bold"]
        tracked_hit = (
            not larger
            and not bold_hit
            and _is_centered_tracked_heading(line, lines, body_size, page_width, page_height, furniture)
        )
        if not larger and not bold_hit and not tracked_hit:
            continue
        if _has_sibling(line, lines):
            continue
        found[normalise(text)] = line["size"]

    return found


# An enumerator a heading may open with: "a)", "b.", "1.", "iv)". Its case says
# nothing about the heading — "a) Business Risk" is a section head whose first
# letter is lowercase only because it is a list letter.
_ENUMERATOR = re.compile(r"^\s*[(\[]?(?:\d+|[a-z]|[ivx]+)[.)\]]\s+", re.I)


def could_be_heading(text: str) -> bool:
    """Word-level plausibility, applied before the typographic test."""
    if len(text) > _MAX_HEADING_CHARS or not any(c.isalpha() for c in text):
        return False
    # Terminal punctuation means a sentence — a bold lead-in sentence is not a
    # heading, however emphatic.
    if text[-1] in ".,;:":
        return False
    body = _ENUMERATOR.sub("", text, count=1)
    first = next((c for c in body if c.isalpha()), "") or next(
        (c for c in text if c.isalpha()), ""
    )
    return not first.islower()


def _has_sibling(line: dict, lines: list[dict]) -> bool:
    """Whether another line shares this one's vertical band.

    A heading owns its line. Cells of a table row do not — and a bold header
    cell is otherwise indistinguishable from a heading.
    """
    x0, _, x1, _ = line["bbox"]
    middle = line["middle"]
    height = line["height"]

    for other in lines:
        if other is line:
            continue
        if abs(other["middle"] - middle) >= height * 0.6:
            continue  # different row
        ox0, _, ox1, _ = other["bbox"]
        if ox0 > x1 + 2 or ox1 < x0 - 2:  # side by side, not overlapping
            return True
    return False


def _lines(page) -> list[dict]:
    """Every non-empty line on a page, with the typography kept."""
    page_dict = page.get_text("dict")
    tracked = tracked_caps_info(page, page_dict=page_dict)
    out: list[dict] = []
    for block in page_dict.get("blocks", []):
        for line in block.get("lines", []):
            info = _line_info(line, tracked=tracked)
            if info:
                out.append(info)
    return out


def _line_info(
    line,
    tracked: dict[tuple[float, float], tuple[str, float]] | None = None,
) -> dict | None:
    # Spans that are pure whitespace carry no weight — an emoji bullet renders
    # as a blank span here, and judging a line by it would call every heading
    # non-bold.
    spans = [dict(s) for s in line["spans"] if s["text"].strip()]
    if not spans:
        return None

    # `join` restores the spaces the page expressed as distance rather than as
    # characters, so this text matches what `layout` writes out and the lookup
    # actually finds the heading.
    x0, y0, x1, y1 = line["bbox"]
    cap_entry = (tracked or {}).get((round(float(y0), 1), round(float(x0), 1)))
    tracking_em = cap_entry[1] if cap_entry else 0.0
    if cap_entry and cap_entry[0]:
        text = clean_unicode(cap_entry[0], strip_soft_hyphen=True).strip()
    else:
        text = clean_unicode(join([dict(s) for s in line["spans"]]), strip_soft_hyphen=True).strip()
    if not text:
        return None

    return {
        "text": text,
        "bold": all(_is_bold(s) for s in spans),
        "size": max(round(s["size"], 1) for s in spans),
        "chars": sum(len(s["text"].strip()) for s in spans),
        "bbox": (x0, y0, x1, y1),
        "middle": (y0 + y1) / 2,
        "height": max(y1 - y0, 1.0),
        "tracking_em": tracking_em,
    }


def _is_bold(span) -> bool:
    return bool(span["flags"] & _BOLD_FLAG) or "bold" in span["font"].lower()
