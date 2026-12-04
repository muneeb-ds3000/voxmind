"""Render a PDF page as Markdown, from its typography rather than its pixels.

A PDF stores glyphs at coordinates. It has no lists, no emphasis and no
paragraphs — only text that was *drawn* to look like them. ``get_text("text")``
returns those glyphs as a flat string, and every trace of what they meant is
gone: a bullet becomes the character "•", a bold phrase becomes plain words, and
the indentation that expressed nesting becomes leading spaces.

Leading spaces are not harmless. Extracted text is Markdown now — it carries
tables and headings — so four spaces at the start of a line is an indented code
block, and a run of lines with no blank between them is one paragraph. The page's
layout was being read as markup, which is why a list of bullets rendered as a
monospaced block and a whole section collapsed into a single paragraph.

So the page is rebuilt rather than post-processed. Everything needed is in the
span data and nowhere else:

* **Bullets.** The glyph is its own text line, to the left of the text it
  introduces — "•" at x=90, its sentence at x=108. Pairing them by row recovers
  a list item; ranking the distinct indents recovers the nesting.
* **Emphasis.** A bold or italic run is a span with its own font, so it becomes
  ``**bold**`` instead of vanishing.
* **Paragraphs.** Blank lines go where the structure changes, so Markdown reads
  the blocks the author drew rather than gluing them together.

Ordering is by position, which is what ``sort=True`` did before and what a reader
does. The one thing this does not do is tables: ruling lines are pdfplumber's
job, and the caller renders those bands separately and splices them in.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from app.services.extraction.typography import (
    add_gap_spaces,
    clean_unicode,
    collapse_prose_spaces,
    dehyphenate_join,
    normalise,
    place_markers,
    strip_private_use,
    tracked_caps_info,
    translate_known_symbols,
)

# Glyphs a PDF uses for a bullet. Markdown knows none of them.
#
# The private-use range matters as much as the obvious ones. Word writes its
# bullets in Symbol and Wingdings, whose glyphs have no real Unicode identity —
# they extract as U+F0B7, U+F06E and friends, characters no font the reader has
# will draw and no voice can pronounce. One test document carried 150 of them.
_BULLET_GLYPHS = "•●▪‣◦·▫◾◽"
_PRIVATE_USE = "\uf000-\uf0ff"
_ANY_BULLET = _BULLET_GLYPHS + _PRIVATE_USE
# A line that is *only* a glyph: the marker drawn beside its text.
_GLYPH_ONLY = re.compile(rf"^[{_ANY_BULLET}o]$")
# A glyph that leads the text on its own line — "o Brainstorming — …". The
# letter "o" is Word's second-level bullet, so it has to be recognised, but only
# when it stands alone before real content rather than beginning a word.
_LEADING_GLYPH = re.compile(rf"^(?P<glyph>[{_ANY_BULLET}]|o(?=\s))\s+(?P<text>\S.*)$")

# Rows within this many points of each other are the same visual row, so a
# bullet glyph finds the sentence it belongs to. Generous, because the glyph
# sits a little below the text baseline.
_SAME_ROW_POINTS = 12.0

# Indents closer together than this are the same level, not two.
_INDENT_TOLERANCE = 6.0

_BOLD_FLAG = 1 << 4
_ITALIC_FLAG = 1 << 1


@dataclass
class _Row:
    """One visual row of the page, ready to be written out."""

    y: float
    x0: float
    x1: float = 0.0
    spans: list = field(default_factory=list)
    bullet_at: float | None = None   # x of the marker, when this row is a list item
    font_size: float = 12.0
    is_toc: bool = False

    @property
    def plain(self) -> str:
        return "".join(s["text"] for s in self.spans).strip()


@dataclass
class PageRender:
    """One rendered Markdown page plus boundary metadata for cross-page reflow."""

    text: str
    starts_plain_text: bool = False
    starts_indented: bool = False
    starts_centered: bool = False
    ends_plain_text: bool = False
    ends_near_right: bool = False
    ends_hyphenated: str | None = None
    has_indented_para: bool = False


# Margin-zone page numbers recognised across multi-page documents.
_MARGIN_PAGE_NUMBER_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"^\d{1,4}$"),
    re.compile(r"^[-–—·|•]\s*\d{1,4}\s*[-–—·|•]$"),
    re.compile(r"^(?:page|p\.?)\s*\d{1,4}(?:\s*(?:of|/)\s*\d{1,4})?$", re.I),
    re.compile(r"^\d{1,4}\s*/\s*\d{1,4}$"),
    re.compile(
        r"^(?=[ivxlcdm]{1,6}$)m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$"
    ),
)

_TRAILING_DOT_LEADER = re.compile(
    r"^(?P<label>.+?)\s*(?:(?:[ \t]*\.){4,}|[\u2024\u2025\u2026·…]{2,})[ \t]*$"
)
_INLINE_TOC = re.compile(
    r"^(?P<label>.+?)\s*(?:(?:[ \t]*\.){4,}|[\u2024\u2025\u2026·…]{2,})[ \t]*"
    r"(?P<page>\d{1,4}|[ivxlcdm]{1,6})\s*$"
)
_TOC_PAGE_NUM = re.compile(r"^(?:\d{1,4}|[ivxlcdm]{1,6})$")
_SENTENCE_END = re.compile(r"""[.!?…]["'”’)\]]*$""")
_URL_IN_TEXT = re.compile(r"(?:https?://\S+|\b[a-z0-9-]+\.(?:org|com|net|edu|io|gov)/\S+)", re.I)
_ORDERED_START = re.compile(r"^\d+[.)]\s+")


def _is_margin_page_number(text: str) -> bool:
    cleaned = clean_unicode(text, strip_soft_hyphen=True).strip()
    if not cleaned:
        return False
    return any(p.match(cleaned) for p in _MARGIN_PAGE_NUMBER_PATTERNS)


# A running header or footer lives in the page's margin. Ten per cent of the
# height at each end is where slide templates and document furniture sit.
_MARGIN = 0.10
# ...and it appears on most pages. A line that recurs but only a few times is
# repeated *content*, not furniture.
_BOILERPLATE_SHARE = 0.6
_BOILERPLATE_MIN_PAGES = 4


def boilerplate(doc) -> set[str]:
    """Normalised text of the document's running headers and footers.

    Checks both document-wide repetition and alternating verso/recto
    (even/odd) running headers, keeping everything strictly gated to the
    top/bottom 10% margin bands so repeated body text is never touched.
    """
    try:
        pages = doc.page_count
        if pages < _BOILERPLATE_MIN_PAGES:
            return set()

        seen_all: dict[str, int] = {}
        seen_even: dict[str, int] = {}
        seen_odd: dict[str, int] = {}
        n_even = 0
        n_odd = 0
        for idx, page in enumerate(doc):
            height = page.rect.height
            is_even = (idx % 2) == 0
            if is_even:
                n_even += 1
            else:
                n_odd += 1
            for text in set(_margin_texts(page, height)):
                seen_all[text] = seen_all.get(text, 0) + 1
                bucket = seen_even if is_even else seen_odd
                bucket[text] = bucket.get(text, 0) + 1

        threshold_all = max(3, int(pages * _BOILERPLATE_SHARE))
        out = {text for text, count in seen_all.items() if count >= threshold_all}
        if pages >= 6:
            if n_even >= 3:
                thresh_e = max(3, int(n_even * _BOILERPLATE_SHARE))
                out.update(t for t, c in seen_even.items() if c >= thresh_e)
            if n_odd >= 3:
                thresh_o = max(3, int(n_odd * _BOILERPLATE_SHARE))
                out.update(t for t, c in seen_odd.items() if c >= thresh_o)
        return out
    except Exception:  # noqa: BLE001 - furniture detection must never break extraction
        return set()


def margin_page_number_bands(doc) -> tuple[bool, bool]:
    """Return ``(strip_top, strip_bottom)`` when margin bands carry page numbers."""
    try:
        pages = doc.page_count
        if pages < 3:
            return (False, False)
        top_hits = 0
        bot_hits = 0
        for page in doc:
            height = page.rect.height
            has_top = False
            has_bot = False
            for block in page.get_text("dict").get("blocks", []):
                for line in block.get("lines", []):
                    text = clean_unicode(
                        "".join(s["text"] for s in line["spans"]),
                        strip_soft_hyphen=True,
                    ).strip()
                    if not text or not _is_margin_page_number(text):
                        continue
                    middle = (line["bbox"][1] + line["bbox"][3]) / 2
                    if middle < height * _MARGIN:
                        has_top = True
                    elif middle > height * (1 - _MARGIN):
                        has_bot = True
            if has_top:
                top_hits += 1
            if has_bot:
                bot_hits += 1
        min_pages = max(3, int(pages * 0.25))
        return (top_hits >= min_pages, bot_hits >= min_pages)
    except Exception:  # noqa: BLE001
        return (False, False)


def _margin_texts(page, height: float) -> list[str]:
    out: list[str] = []
    for block in page.get_text("dict").get("blocks", []):
        for line in block.get("lines", []):
            text = clean_unicode(
                "".join(s["text"] for s in line["spans"]),
                strip_soft_hyphen=True,
            ).strip()
            if not text:
                continue
            middle = (line["bbox"][1] + line["bbox"][3]) / 2
            if middle < height * _MARGIN or middle > height * (1 - _MARGIN):
                out.append(normalise(text))
    return out


def render(
    page,
    page_headings: dict[str, int],
    skip: list[tuple[float, float]],
    furniture: set[str] | None = None,
    bold_means_emphasis: bool = True,
    strip_page_numbers: tuple[bool, bool] = (False, False),
) -> str:
    """The page as Markdown, ignoring any vertical band in ``skip``."""
    rendered = render_with_meta(
        page,
        page_headings,
        skip,
        furniture=furniture,
        bold_means_emphasis=bold_means_emphasis,
        strip_page_numbers=strip_page_numbers,
    )
    return rendered.text.replace("\u00ad", "")


def render_with_meta(
    page,
    page_headings: dict[str, int],
    skip: list[tuple[float, float]],
    furniture: set[str] | None = None,
    bold_means_emphasis: bool = True,
    strip_page_numbers: tuple[bool, bool] = (False, False),
) -> PageRender:
    """Render one page as Markdown plus boundary hints for cross-page reflow."""
    rows, gutter = _rows(
        page,
        skip,
        furniture or set(),
        page.rect.height,
        strip_page_numbers=strip_page_numbers,
    )
    if not rows:
        return PageRender(text="")

    levels = _bullet_levels(rows)
    return _write_with_meta(
        rows,
        levels,
        page_headings,
        bold_means_emphasis,
        page_width=float(getattr(page.rect, "width", 0.0) or 0.0),
        gutter=gutter,
    )


# --------------------------------------------------------------------------- #
# Reading the page
# --------------------------------------------------------------------------- #
def _row_is_monospace(spans: list[dict]) -> bool:
    for s in spans:
        font = s.get("font", "").lower()
        flags = s.get("flags", 0)
        if (flags & 8) or any(mf in font for mf in _MONO_FONTS):
            return True
    return False


def _rows(
    page,
    skip: list[tuple[float, float]],
    furniture: set[str],
    height: float,
    strip_page_numbers: tuple[bool, bool] = (False, False),
) -> tuple[list[_Row], float | None]:
    """Visual rows, in reading order, with bullet markers and TOC lines merged."""
    page_dict = page.get_text("dict")
    tracked_caps = tracked_caps_info(page, page_dict=page_dict)
    lines: list[_Row] = []
    for block in page_dict.get("blocks", []):
        for line in block.get("lines", []):
            spans = [dict(s) for s in line["spans"] if s["text"].strip()]
            if not spans:
                continue
            x0, y0, x1, y1 = line["bbox"]
            middle = (y0 + y1) / 2
            if any(top <= middle <= bottom for top, bottom in skip):
                continue
            in_top = middle < height * _MARGIN
            in_bot = middle > height * (1 - _MARGIN)
            if in_top or in_bot:
                raw_margin = clean_unicode(
                    "".join(s["text"] for s in line["spans"]),
                    strip_soft_hyphen=True,
                ).strip()
                if furniture and normalise(raw_margin) in furniture:
                    continue
                if (in_top and strip_page_numbers[0] and _is_margin_page_number(raw_margin)) or (
                    in_bot and strip_page_numbers[1] and _is_margin_page_number(raw_margin)
                ):
                    continue

            cap_entry = tracked_caps.get((round(float(y0), 1), round(float(x0), 1)))
            if cap_entry is not None:
                fixed_caps = cap_entry[0]
                orig_caps = collapse_prose_spaces(
                    clean_unicode(
                        "".join(s["text"] for s in line["spans"]),
                        strip_soft_hyphen=True,
                    ).strip()
                )
                if fixed_caps and fixed_caps != orig_caps:
                    spans = [{**spans[0], "text": fixed_caps}]

            add_gap_spaces(spans)
            is_mono = _row_is_monospace(spans)
            for span in spans:
                t = translate_known_symbols(span["text"])
                if is_mono:
                    t = clean_unicode(t, strip_soft_hyphen=True)
                else:
                    t = collapse_prose_spaces(clean_unicode(t, strip_soft_hyphen=False))
                span["text"] = t

            font_size = max((float(s.get("size", 12.0)) for s in spans), default=12.0)
            lines.append(_Row(y=y0, x0=x0, x1=x1, spans=spans, font_size=font_size))

    lines, gutter = _reading_order_info(lines, page.rect.width)

    # A glyph drawn on its own is the marker for the text beside it.
    markers = [r for r in lines if _GLYPH_ONLY.match(r.plain)]
    rows = [r for r in lines if not _GLYPH_ONLY.match(r.plain)]

    for marker in markers:
        target = _nearest_right_of(marker, rows)
        if target is not None:
            target.bullet_at = marker.x0

    # A glyph that leads its own line is the same thing, written differently.
    for row in rows:
        if row.bullet_at is not None:
            continue
        match = _LEADING_GLYPH.match(row.plain)
        if match:
            row.bullet_at = row.x0
            _strip_leading_glyph(row, match.group("glyph"))

    # Strip any remaining private-use glyphs now that bullet markers have been
    # identified, and drop empty ghost rows.
    cleaned_rows: list[_Row] = []
    for row in rows:
        for span in row.spans:
            span["text"] = strip_private_use(span["text"])
        row.spans = [s for s in row.spans if s["text"].strip()]
        if row.plain:
            cleaned_rows.append(row)

    return _merge_toc_rows(cleaned_rows), gutter


def _merge_toc_rows(rows: list[_Row]) -> list[_Row]:
    """Merge split ``Chapter 1 . . . . .`` + ``1`` baseline pairs into TOC items."""
    out: list[_Row] = []
    i = 0
    while i < len(rows):
        curr = rows[i]
        curr_text = clean_unicode(curr.plain, strip_soft_hyphen=True).strip()
        inline_m = _INLINE_TOC.match(curr_text)
        if inline_m and curr.bullet_at is None:
            label = inline_m.group("label").strip()
            page_num = inline_m.group("page").strip()
            curr.spans = [{**curr.spans[0], "text": f"{label} — p. {page_num}"}]
            curr.is_toc = True
            out.append(curr)
            i += 1
            continue

        if i + 1 < len(rows) and curr.bullet_at is None:
            nxt = rows[i + 1]
            lead_m = _TRAILING_DOT_LEADER.match(curr_text)
            nxt_text = clean_unicode(nxt.plain, strip_soft_hyphen=True).strip()
            if (
                lead_m
                and nxt.bullet_at is None
                and abs(curr.y - nxt.y) <= 2.5
                and nxt.x0 > curr.x1 - 4.0
                and _TOC_PAGE_NUM.match(nxt_text)
            ):
                label = lead_m.group("label").strip()
                merged = _Row(
                    y=curr.y,
                    x0=curr.x0,
                    x1=nxt.x1,
                    spans=[{**curr.spans[0], "text": f"{label} — p. {nxt_text}"}],
                    font_size=curr.font_size,
                    is_toc=True,
                )
                out.append(merged)
                i += 2
                continue

        out.append(curr)
        i += 1
    return out


# --------------------------------------------------------------------------- #
# Reading order
# --------------------------------------------------------------------------- #
# A gutter has to be a real one: this share of the page width, and somewhere
# near the middle. Small numbers would find the gap between a bullet and its
# own text, and split the two into different columns.
_MIN_GUTTER_WIDTH = 0.04
_GUTTER_ZONE = (0.35, 0.65)
# Each side must carry this share of the page's lines, or it is a stray caption
# beside a paragraph rather than a column.
_MIN_COLUMN_SHARE = 0.2
_MIN_LINES_FOR_COLUMNS = 10


def _reading_order(lines: list[_Row], width: float) -> list[_Row]:
    ordered, _ = _reading_order_info(lines, width)
    return ordered


def _reading_order_info(lines: list[_Row], width: float) -> tuple[list[_Row], float | None]:
    """Lines in the order a person reads them, plus detected column gutter if any."""
    ordered = sorted(lines, key=lambda r: (round(r.y, 1), r.x0))
    gutter = _find_gutter(ordered, width)
    if gutter is None:
        return ordered, None

    out: list[_Row] = []
    band: list[_Row] = []
    for row in ordered:
        if row.x0 < gutter < row.x1:      # spans the gutter: full width
            out.extend(_by_column(band, gutter))
            band = []
            out.append(row)
        else:
            band.append(row)
    out.extend(_by_column(band, gutter))
    return out, gutter


def _by_column(band: list[_Row], gutter: float) -> list[_Row]:
    """One band of a two-column page: all of the left, then all of the right."""
    left = [r for r in band if r.x1 <= gutter]
    right = [r for r in band if r.x0 >= gutter]
    return left + right


def _find_gutter(lines: list[_Row], width: float) -> float | None:
    """The x of a vertical strip no line crosses, or None for one column."""
    if len(lines) < _MIN_LINES_FOR_COLUMNS or width <= 0:
        return None

    low, high = int(width * _GUTTER_ZONE[0]), int(width * _GUTTER_ZONE[1])
    if high <= low:
        return None

    # Walk the middle of the page a point at a time, collecting the runs of x
    # that no line's box covers.
    free = [x for x in range(low, high) if not any(r.x0 < x < r.x1 for r in lines)]
    if not free:
        return None

    runs: list[list[int]] = [[free[0]]]
    for x in free[1:]:
        if x == runs[-1][-1] + 1:
            runs[-1].append(x)
        else:
            runs.append([x])

    widest = max(runs, key=len)
    if len(widest) < width * _MIN_GUTTER_WIDTH:
        return None

    gutter = (widest[0] + widest[-1]) / 2
    left = sum(1 for r in lines if r.x1 <= gutter)
    right = sum(1 for r in lines if r.x0 >= gutter)
    need = len(lines) * _MIN_COLUMN_SHARE
    return gutter if left >= need and right >= need else None


def _nearest_right_of(marker: _Row, rows: list[_Row]) -> _Row | None:
    """The row this marker labels: same visual row, starting to its right."""
    best: _Row | None = None
    best_gap = _SAME_ROW_POINTS
    for row in rows:
        if row.x0 <= marker.x0 or row.bullet_at is not None:
            continue
        gap = abs(row.y - marker.y)
        if gap <= best_gap:
            best, best_gap = row, gap
    return best


def _strip_leading_glyph(row: _Row, glyph: str) -> None:
    """Remove the marker from the row's first span, keeping the words.

    The trailing space is optional here even though the pattern that found this
    glyph demanded one: the marker frequently *is* the whole span, with the gap
    to the next one being distance rather than a character. Requiring the space
    within the span left every "o" bullet reading "- o Non-Technical".

    Safe despite `o` being a letter, because this only runs once the row as a
    whole has been seen to start with the glyph followed by whitespace.
    """
    for span in row.spans:
        if not span["text"].strip():
            continue
        span["text"] = re.sub(rf"^\s*{re.escape(glyph)}\s*", "", span["text"], count=1)
        return


def _bullet_levels(rows: list[_Row]) -> dict[float, int]:
    """Nesting level for each distinct bullet indent, shallowest first."""
    indents: list[float] = []
    for row in rows:
        if row.bullet_at is None:
            continue
        if not any(abs(row.bullet_at - seen) <= _INDENT_TOLERANCE for seen in indents):
            indents.append(row.bullet_at)
    indents.sort()
    # Word's own list styles stop being visually distinct past the third level,
    # and Markdown nesting deeper than that reads worse than it renders.
    return {indent: min(level, 2) for level, indent in enumerate(indents)}


def _level_of(row: _Row, levels: dict[float, int]) -> int:
    for indent, level in levels.items():
        if abs(row.bullet_at - indent) <= _INDENT_TOLERANCE:
            return level
    return 0


# --------------------------------------------------------------------------- #
# Code block detection & language classification
# --------------------------------------------------------------------------- #
_MONO_FONTS = (
    "mono",
    "courier",
    "consolas",
    "menlo",
    "source code",
    "fira",
    "inconsolata",
    "monaco",
    "dejavu sans mono",
    "lucida console",
)

_STRONG_CODE_START = re.compile(
    r"^\s*(?:"
    r"from\s+[A-Za-z0-9_.]+\s+import\s+[A-Za-z0-9_.*,\s]+|"
    r"import\s+[A-Za-z0-9_.]+|"
    r"#include\s+[<\"].+[>\"]|"
    r"(?:async\s+)?def\s+[A-Za-z0-9_]+\s*\(|"
    r"(?:public|private|protected)?\s*(?:static\s+)?(?:class|interface|enum|struct)\s+[A-Za-z0-9_]+|"
    r"public\s+static\s+void\s+main|"
    r"if\s+__name__\s*==\s*['\"]__main__['\"]|"
    r"@(?:abstractmethod|override|staticmethod|classmethod|property|[A-Za-z0-9_]+)(?:\(.*\))?$"
    r")",
    re.I,
)

_CODE_LINE = re.compile(
    r"^\s*(?:"
    r"(?:return|yield|raise|throw|pass|break|continue)\b|"
    r"self\.[A-Za-z0-9_]+\s*=|"
    r"[A-Za-z0-9_]+\s*=\s*.+|"
    r"(?:print|console\.log|printf|cout|System\.out\.println)\s*\(|"
    r"[A-Za-z0-9_]+\.[A-Za-z0-9_]+\s*\(|"
    r"(?:if|elif|else|for|while|try|except|finally)\b.*[:{]$|"
    r"[{}\[\]();]\s*$|"
    r"raise\s+NotImplementedError|"
    r"#\s+.*|"
    r"//\s+.*|"
    r"main\(\)\s*$"
    r")"
)

_PROSE_LINE = re.compile(
    r"^(?:[A-Z][a-z]+(?:\s+[a-z]+){3,}[.!?:]?|"
    r"(?:Complete\s+Code|Below\s+is|Let['’]?s\s+Breakdown|Example\s+of|The\s+following|In\s+this\s+example).*)$",
    re.I,
)


def _is_monospace_row(row: _Row) -> bool:
    for s in row.spans:
        font = s.get("font", "").lower()
        flags = s.get("flags", 0)
        if (flags & 8) or any(mf in font for mf in _MONO_FONTS):
            return True
    return False


def _row_raw_text(row: _Row) -> str:
    return "".join(s["text"] for s in row.spans).rstrip()


def _classify_code_row(row: _Row, page_headings: dict[str, int]) -> str:
    text = row.plain
    if not text:
        return "empty"
    if page_headings.get(normalise(text)):
        return "heading"
    if row.bullet_at is not None:
        return "bullet"
    if _is_monospace_row(row):
        return "code"

    raw = _row_raw_text(row).strip()
    if _PROSE_LINE.match(raw) and not any(kw in raw for kw in ["def ", "class ", "return ", "print("]):
        return "text"
    if _STRONG_CODE_START.search(raw):
        return "code"
    if _CODE_LINE.search(raw):
        return "code"
    if raw.startswith("    ") or raw.startswith("\t"):
        if re.search(r"[=+\-*/<>()\[\]{}:;]", raw):
            return "code_continuation"
    return "text"


def _detect_code_language(lines: list[str]) -> str:
    combined = "\n".join(lines)
    if re.search(r"\b(?:def|self|abstractmethod|elif|from\s+\w+\s+import|__name__)\b", combined):
        return "python"
    if re.search(r"\b(?:public\s+class|System\.out\.println|public\s+static\s+void)\b", combined):
        return "java"
    if re.search(r"\b(?:#include|std::|cout\s*<<)\b", combined):
        return "cpp"
    if re.search(r"\b(?:console\.log|const\s+\w+\s*=|let\s+\w+\s*=)\b", combined):
        return "javascript"
    if re.search(r"<(?:div|span|html|body|table|script)[ >]", combined):
        return "html"
    return ""


# --------------------------------------------------------------------------- #
# Writing it out
# --------------------------------------------------------------------------- #
def _is_centered(row: _Row, page_width: float) -> bool:
    if page_width <= 0:
        return False
    width = row.x1 - row.x0
    center = (row.x0 + row.x1) / 2
    return width < page_width * 0.55 and abs(center - page_width / 2) <= page_width * 0.05


def _col_bounds_map(
    rows: list[_Row],
    page_headings: dict[str, int],
    page_width: float,
    gutter: float | None,
) -> dict[str, tuple[float, float, float, int]]:
    buckets: dict[str, list[_Row]] = {"all": [], "left": [], "right": []}
    for r in rows:
        t = r.plain
        if not t or r.is_toc or r.bullet_at is not None:
            continue
        if page_headings.get(normalise(t)) and not (_row_is_monospace(r.spans) and t.lstrip().startswith("#")):
            continue
        if _classify_code_row(r, page_headings) in ("code", "code_continuation"):
            continue
        if _is_centered(r, page_width):
            continue
        buckets["all"].append(r)
        if gutter is not None:
            if r.x1 <= gutter:
                buckets["left"].append(r)
            elif r.x0 >= gutter:
                buckets["right"].append(r)

    out: dict[str, tuple[float, float, float, int]] = {}
    for key, items in buckets.items():
        if not items:
            out[key] = (0.0, page_width, page_width, 0)
            continue
        x0s = sorted(r.x0 for r in items)
        x1s = sorted(r.x1 for r in items)
        bx0 = x0s[len(x0s) // 10]
        bx1 = x1s[min(len(x1s) - 1, (len(x1s) * 85) // 100)]
        out[key] = (bx0, bx1, max(bx1 - bx0, 0.0), len(items))
    return out


def _col_for_row(
    row: _Row,
    col_map: dict[str, tuple[float, float, float, int]],
    gutter: float | None,
) -> tuple[float, float, float, int]:
    if gutter is not None:
        if row.x1 <= gutter and col_map["left"][3] >= 4:
            return col_map["left"]
        if row.x0 >= gutter and col_map["right"][3] >= 4:
            return col_map["right"]
    return col_map["all"]


def _ends_sentence(text: str) -> bool:
    return bool(_SENTENCE_END.search(text.rstrip()))


def _should_unwrap(
    prev_row: _Row,
    prev_marked: str,
    curr_row: _Row,
    col_x1: float,
    col_width: float,
    page_width: float,
) -> bool:
    prev_plain = prev_row.plain
    curr_plain = curr_row.plain
    if not prev_plain or not curr_plain:
        return False

    # Mandatory unwrap for soft-hyphenated or line-wrap-hyphenated words.
    if prev_plain.endswith("\u00ad") and curr_plain[:1].isalpha():
        return True
    if (
        re.search(r"[a-z]{2,}-$", prev_plain)
        and not prev_plain.endswith("--")
        and curr_plain[:1].islower()
    ):
        return True

    if _is_centered(prev_row, page_width):
        return False
    if _is_centered(curr_row, page_width) and abs(curr_row.x0 - (col_x1 - col_width)) > 8.0:
        return False
    if col_width < 180.0 or len(prev_plain) < 30:
        return False
    if prev_row.x1 < col_x1 - max(prev_row.font_size * 5.0, col_width * 0.16):
        return False
    if prev_plain.endswith(":") or _ORDERED_START.match(curr_plain):
        return False
    if _URL_IN_TEXT.search(prev_plain) or _URL_IN_TEXT.search(curr_plain):
        return False
    pm = prev_marked.strip()
    if pm.startswith("**") and pm.endswith("**") and pm.count("**") == 2:
        return False
    return True


def _write(
    rows: list[_Row],
    levels: dict[float, int],
    page_headings: dict[str, int],
    bold_means_emphasis: bool = True,
) -> str:
    return _write_with_meta(rows, levels, page_headings, bold_means_emphasis).text.replace("\u00ad", "")


def _write_with_meta(
    rows: list[_Row],
    levels: dict[float, int],
    page_headings: dict[str, int],
    bold_means_emphasis: bool = True,
    *,
    page_width: float = 0.0,
    gutter: float | None = None,
) -> PageRender:
    out: list[str] = []
    previous = ""   # "heading" | "bullet" | "toc" | "text" | "code"
    bullet_x: float | None = None   # where the open bullet's marker sits
    last_y: float | None = None
    leading = _leading_of(rows)

    col_map = _col_bounds_map(rows, page_headings, page_width, gutter)
    prev_text_row: _Row | None = None
    prev_text_marked = ""
    first_kind: str | None = None
    first_row: _Row | None = None
    last_kind: str | None = None
    last_row: _Row | None = None
    last_marked = ""
    has_indented_para = False

    def _note_first(kind: str, r: _Row) -> None:
        nonlocal first_kind, first_row
        if first_kind is None:
            first_kind = kind
            first_row = r

    i = 0
    while i < len(rows):
        row = rows[i]
        text = row.plain
        if not text:
            i += 1
            continue

        clean_heading_text = clean_unicode(text, strip_soft_hyphen=True).strip()
        level = page_headings.get(normalise(clean_heading_text))
        if level and not (_is_monospace_row(row) and clean_heading_text.lstrip().startswith("#")):
            _separate(out)
            out.append(f"{'#' * level} {clean_heading_text}")
            _note_first("heading", row)
            last_kind, last_row, last_marked = "heading", row, clean_heading_text
            previous = "heading"
            bullet_x = None
            prev_text_row = None
            last_y = row.y
            i += 1
            continue

        if row.is_toc:
            if previous != "toc":
                _separate(out)
            toc_text = clean_unicode(text, strip_soft_hyphen=True).strip()
            out.append(f"- {toc_text}")
            _note_first("toc", row)
            last_kind, last_row, last_marked = "toc", row, toc_text
            previous = "toc"
            bullet_x = None
            prev_text_row = None
            last_y = row.y
            i += 1
            continue

        # Check for start of a code block (monospace, strong keyword, or >= 2 code lines)
        c_type = _classify_code_row(row, page_headings)
        if c_type in ("code", "code_continuation") and row.bullet_at is None:
            j = i
            cluster: list[_Row] = []
            while j < len(rows):
                curr = rows[j]
                if (
                    not curr.is_toc
                    and _classify_code_row(curr, page_headings) in ("code", "code_continuation")
                    and curr.bullet_at is None
                ):
                    cluster.append(curr)
                    j += 1
                else:
                    break

            raw_first = _row_raw_text(row).strip()
            is_valid_block = (
                len(cluster) >= 2
                or _STRONG_CODE_START.search(raw_first)
                or _is_monospace_row(row)
            )

            if is_valid_block:
                _separate(out)
                code_lines: list[str] = []
                prev_cy: float | None = None
                for c_row in cluster:
                    if prev_cy is not None and leading > 0 and (c_row.y - prev_cy) > leading * 2.2:
                        code_lines.append("")
                    code_lines.append(_row_raw_text(c_row))
                    prev_cy = c_row.y

                lang = _detect_code_language(code_lines)
                out.append(f"```{lang}")
                out.extend(code_lines)
                out.append("```")
                _note_first("code", row)
                last_kind, last_row, last_marked = "code", cluster[-1], "```"
                previous = "code"
                bullet_x = None
                prev_text_row = None
                last_y = cluster[-1].y
                i = j
                continue

        marked = _with_emphasis(row.spans, bold_means_emphasis)
        if marked.startswith("#"):
            marked = "\\" + marked

        if row.bullet_at is not None:
            if previous in ("text", "code", "toc"):
                _separate(out)
            marked_clean = marked.replace("\u00ad", "") if not marked.rstrip().endswith("\u00ad") else marked
            out.append(f"{'  ' * _level_of(row, levels)}- {marked_clean}")
            _note_first("bullet", row)
            last_kind, last_row, last_marked = "bullet", row, marked_clean
            previous = "bullet"
            bullet_x = row.bullet_at
            prev_text_row = None
            last_y = row.y
            i += 1
            continue

        col_x0, col_x1, col_width, col_count = _col_for_row(row, col_map, gutter)
        indent_threshold = max(8.0, row.font_size * 0.7)
        row_indented = (
            col_count >= 4
            and not _is_centered(row, page_width)
            and (row.x0 - col_x0 >= indent_threshold)
        )
        indent_break = (
            previous == "text"
            and prev_text_row is not None
            and row_indented
            and (row.x0 - prev_text_row.x0 >= 6.0 or _ends_sentence(prev_text_row.plain))
        )
        if row_indented:
            has_indented_para = True

        starts_block = (last_y is not None and row.y - last_y > leading * _NEW_BLOCK_LEADING) or indent_break
        leaves_list = (
            previous == "bullet" and bullet_x is not None and row.x0 < bullet_x - _WRAP_SLACK
        )
        if (starts_block or leaves_list or previous == "toc") and previous in ("bullet", "text", "code", "toc"):
            _separate(out)
            previous = "heading"   # so the branch below leaves it alone
            bullet_x = None
            prev_text_row = None

        if previous == "heading":
            _separate(out)
        if previous == "bullet" and out:
            out[-1], _ = dehyphenate_join(out[-1], marked)
            last_kind, last_row, last_marked = "bullet", row, out[-1]
        elif (
            previous == "text"
            and prev_text_row is not None
            and out
            and _should_unwrap(prev_text_row, prev_text_marked, row, col_x1, col_width, page_width)
        ):
            out[-1], _ = dehyphenate_join(out[-1], marked)
            prev_text_row = row
            prev_text_marked = marked
            last_kind, last_row, last_marked = "text", row, marked
        else:
            if out and out[-1] and "\u00ad" in out[-1]:
                out[-1] = out[-1].replace("\u00ad", "")
            out.append(marked)
            previous = "text"
            prev_text_row = row
            prev_text_marked = marked
            _note_first("text", row)
            last_kind, last_row, last_marked = "text", row, marked
        last_y = row.y
        i += 1

    # Strip internal soft hyphens in finished lines, preserving a trailing soft hyphen
    # on the very last plain-text line for cross-page reflow.
    for idx in range(len(out)):
        if idx == len(out) - 1 and last_kind == "text" and out[idx].rstrip().endswith("\u00ad"):
            head = out[idx].rstrip()
            out[idx] = head[:-1].replace("\u00ad", "") + "\u00ad"
        elif "\u00ad" in out[idx]:
            out[idx] = out[idx].replace("\u00ad", "")

    rendered_text = merge_adjacent_code_blocks("\n".join(out).strip())

    starts_indented = False
    starts_centered = False
    if first_kind == "text" and first_row is not None:
        fc_x0, _, _, fc_count = _col_for_row(first_row, col_map, gutter)
        starts_centered = _is_centered(first_row, page_width)
        starts_indented = (
            fc_count >= 4
            and not starts_centered
            and (first_row.x0 - fc_x0 >= max(8.0, first_row.font_size * 0.7))
        )
        if starts_indented:
            has_indented_para = True

    ends_near_right = False
    ends_hyphenated: str | None = None
    if last_kind == "text" and last_row is not None:
        _, lc_x1, lc_width, lc_count = _col_for_row(last_row, col_map, gutter)
        if lc_count >= 4 and lc_width > 0:
            ends_near_right = last_row.x1 >= lc_x1 - max(last_row.font_size * 5.0, lc_width * 0.16)
        elif page_width > 0:
            ends_near_right = (last_row.x1 - last_row.x0) >= page_width * 0.55

        tail = last_marked.rstrip()
        if tail.endswith("\u00ad"):
            ends_hyphenated = "soft"
        elif re.search(r"[a-z]{2,}-$", tail) and not tail.endswith("--"):
            ends_hyphenated = "hard"

    return PageRender(
        text=rendered_text,
        starts_plain_text=(first_kind == "text"),
        starts_indented=starts_indented,
        starts_centered=starts_centered,
        ends_plain_text=(last_kind == "text"),
        ends_near_right=ends_near_right,
        ends_hyphenated=ends_hyphenated,
        has_indented_para=has_indented_para,
    )


def join_pages(renders: list[PageRender]) -> str:
    """Join rendered pages with paragraph breaks, merging mid-paragraph page continuations."""
    non_empty = [r for r in renders if r.text and r.text.strip()]
    if not non_empty:
        return ""

    doc_uses_indent = sum(1 for r in non_empty if r.has_indented_para) >= 3
    acc = non_empty[0].text.strip()
    prev = non_empty[0]

    for curr in non_empty[1:]:
        curr_text = curr.text.strip()
        tail = acc.rstrip()
        head = curr_text.lstrip()

        can_merge = (
            prev.ends_plain_text
            and curr.starts_plain_text
            and not curr.starts_indented
            and not curr.starts_centered
            and not tail.endswith((":", "```"))
            and not bool(_URL_IN_TEXT.search(tail.splitlines()[-1]))
            and not head.startswith(("#", "- ", "```", "|"))
            and not bool(_ORDERED_START.match(head))
            and not bool(_URL_IN_TEXT.search(head.splitlines()[0]))
            and (
                prev.ends_hyphenated is not None
                or not _ends_sentence(tail)
                or (doc_uses_indent and prev.ends_near_right)
            )
        )
        if can_merge:
            acc, _ = dehyphenate_join(acc, curr_text)
        else:
            if acc.rstrip().endswith("\u00ad"):
                acc = acc.rstrip()[:-1]
            acc = f"{acc}\n\n{curr_text}"
        prev = curr

    if "\u00ad" in acc:
        acc = acc.replace("\u00ad", "")
    return merge_adjacent_code_blocks(acc).strip()


def merge_adjacent_code_blocks(markdown: str) -> str:
    """Merge consecutive fenced code blocks separated only by whitespace/page breaks."""
    if not markdown or "```" not in markdown:
        return markdown

    lines = markdown.splitlines()
    tokens: list[tuple[str, str, list[str]]] = []
    i = 0
    while i < len(lines):
        m_open = re.match(r"^```([A-Za-z0-9_+-]*)\s*$", lines[i])
        if m_open:
            lang = m_open.group(1)
            body: list[str] = []
            j = i + 1
            closed = False
            while j < len(lines):
                if lines[j].strip() == "```":
                    closed = True
                    j += 1
                    break
                body.append(lines[j])
                j += 1
            if closed:
                tokens.append(("fence", lang, body))
                i = j
                continue
        tokens.append(("line", "", [lines[i]]))
        i += 1

    merged: list[tuple[str, str, list[str]]] = []
    idx = 0
    while idx < len(tokens):
        kind, lang, payload = tokens[idx]
        if kind != "fence":
            merged.append((kind, lang, payload))
            idx += 1
            continue

        cur_lang = lang
        cur_body = list(payload)
        look = idx + 1
        while look < len(tokens):
            ws = look
            while ws < len(tokens) and tokens[ws][0] == "line" and not tokens[ws][2][0].strip():
                ws += 1
            if ws < len(tokens) and tokens[ws][0] == "fence":
                next_lang = tokens[ws][1]
                a = cur_lang.strip().lower()
                b = next_lang.strip().lower()
                if a == b or not a or not b:
                    cur_lang = cur_lang.strip() or next_lang.strip()
                    next_body = tokens[ws][2]
                    while cur_body and not cur_body[-1].strip():
                        cur_body.pop()
                    while next_body and not next_body[0].strip():
                        next_body = next_body[1:]
                    if cur_body and next_body:
                        cur_body.append("")
                    cur_body.extend(next_body)
                    look = ws + 1
                    continue
            break
        merged.append(("fence", cur_lang, cur_body))
        idx = look

    out_lines: list[str] = []
    for kind, lang, payload in merged:
        if kind == "fence":
            out_lines.append(f"```{lang}")
            out_lines.extend(payload)
            out_lines.append("```")
        else:
            out_lines.extend(payload)
    return "\n".join(out_lines)


# How far left of a bullet's marker a line must start before it counts as
# leaving the list rather than wrapping inside it. A wrapped line is indented
# *past* the marker — 126pt marker, 144pt wrap in the risk notes — and a new
# block returns to the margin at 72pt, so the gap being judged is tens of
# points. This only has to absorb the jitter of a glyph's reported left edge.
_WRAP_SLACK = 2.0

# How much further apart than the body's own leading two lines must be before
# the space between them reads as a paragraph break rather than a line break.
# Measured on the risk notes: wrapped lines sit 17pt apart and new blocks 25pt,
# so anything from about 1.15 to 1.45 separates them. The middle of that range
# leaves room for a document with tighter paragraph spacing than this one.
_NEW_BLOCK_LEADING = 1.3


def _leading_of(rows: list[_Row]) -> float:
    """The page's *tightest* ordinary line spacing, as the page reports it.

    Taken from the document rather than assumed, because leading follows the
    font size and every deck sets its own.

    A low percentile rather than the median, which was the first attempt and was
    wrong: on a page that is mostly bullets, most gaps are the *paragraph* gap,
    so the median measured the thing being detected and nothing was ever far
    enough apart to count. The tight end of the distribution is where a wrapped
    line lives, which is the spacing this needs to know. Low rather than the
    minimum so one stray superscript cannot define the page.
    """
    gaps = sorted(b.y - a.y for a, b in zip(rows, rows[1:]) if 0 < b.y - a.y < 100)
    if not gaps:
        return 0.0
    return gaps[len(gaps) // 5]


def _separate(out: list[str]) -> None:
    """One blank line, so Markdown sees a new block rather than one paragraph."""
    if out and out[-1] != "":
        out.append("")


# --------------------------------------------------------------------------- #
# Emphasis
# --------------------------------------------------------------------------- #
def _style_of(span, bold_means_emphasis: bool = True) -> str:
    bold = bool(span["flags"] & _BOLD_FLAG) or "bold" in span["font"].lower()
    bold = bold and bold_means_emphasis
    italic = bool(span["flags"] & _ITALIC_FLAG) or "italic" in span["font"].lower()
    if bold and italic:
        return "***"
    if bold:
        return "**"
    if italic:
        return "*"
    return ""


def _with_emphasis(spans: list, bold_means_emphasis: bool = True) -> str:
    """The row's text with bold and italic runs marked up.

    Adjacent spans of the same style are merged first: a PDF splits a phrase
    wherever it likes, and "**Quantifies** **areas**" is both uglier and, where
    the split falls mid-word, wrong.

    Where the markers may then go is `place_markers`' problem, and shared with
    the Word path on purpose — this function had its own copy of that placement
    and its own copy of the same bug, which is how a defect gets fixed in one
    format and not the other.
    """
    groups: list[tuple[str, str]] = []
    for span in spans:
        style = _style_of(span, bold_means_emphasis)
        if groups and groups[-1][0] == style:
            groups[-1] = (style, groups[-1][1] + span["text"])
        else:
            groups.append((style, span["text"]))

    return place_markers(groups).strip()
