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
    normalise,
    place_markers,
    strip_private_use,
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

    @property
    def plain(self) -> str:
        return "".join(s["text"] for s in self.spans).strip()


# A running header or footer lives in the page's margin. Ten per cent of the
# height at each end is where slide templates and document furniture sit.
_MARGIN = 0.10
# ...and it appears on most pages. A line that recurs but only a few times is
# repeated *content*, not furniture.
_BOILERPLATE_SHARE = 0.6
_BOILERPLATE_MIN_PAGES = 4


def boilerplate(doc) -> set[str]:
    """Normalised text of the document's running headers and footers.

    A lecture deck repeats its title and copyright on all forty slides. On paper
    the eye never lands on them; read aloud they are spoken forty times, and in
    one of these documents they were a fifth of the whole text.

    Both tests are needed, and position is the one that makes it safe. Judging
    by repetition alone flagged ``@abstractmethod``, ``pass``, ``Inputs:`` and
    ``Example:`` — real content that a tutorial legitimately repeats. Adding the
    margin requirement dropped the false positives to none across thirty-one
    documents while still catching every genuine footer.
    """
    try:
        pages = doc.page_count
        if pages < _BOILERPLATE_MIN_PAGES:
            return set()

        seen: dict[str, int] = {}
        for page in doc:
            height = page.rect.height
            for text in {t for t in _margin_texts(page, height)}:
                seen[text] = seen.get(text, 0) + 1

        threshold = max(3, int(pages * _BOILERPLATE_SHARE))
        return {text for text, count in seen.items() if count >= threshold}
    except Exception:  # noqa: BLE001 - furniture detection must never break extraction
        return set()


def _margin_texts(page, height: float) -> list[str]:
    out: list[str] = []
    for block in page.get_text("dict").get("blocks", []):
        for line in block.get("lines", []):
            text = "".join(s["text"] for s in line["spans"]).strip()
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
) -> str:
    """The page as Markdown, ignoring any vertical band in ``skip``.

    ``skip`` is where the tables are: the caller renders those with pdfplumber,
    which can see ruling lines, and splices them back in at the right place.
    ``furniture`` is the running headers and footers, dropped only where they
    appear in the margin — the same words in the body are the author's.
    """
    rows = _rows(page, skip, furniture or set(), page.rect.height)
    if not rows:
        return ""

    levels = _bullet_levels(rows)
    return _write(rows, levels, page_headings, bold_means_emphasis)


# --------------------------------------------------------------------------- #
# Reading the page
# --------------------------------------------------------------------------- #
def _rows(
    page,
    skip: list[tuple[float, float]],
    furniture: set[str],
    height: float,
) -> list[_Row]:
    """Visual rows, in reading order, with bullet markers attached."""
    lines: list[_Row] = []
    for block in page.get_text("dict").get("blocks", []):
        for line in block.get("lines", []):
            spans = [s for s in line["spans"] if s["text"].strip()]
            if not spans:
                continue
            x0, y0, x1, y1 = line["bbox"]
            middle = (y0 + y1) / 2
            if any(top <= middle <= bottom for top, bottom in skip):
                continue
            in_margin = middle < height * _MARGIN or middle > height * (1 - _MARGIN)
            if in_margin and furniture:
                text = "".join(s["text"] for s in line["spans"]).strip()
                if normalise(text) in furniture:
                    continue
            # Once, here, so `plain` and the marked-up text agree and the
            # heading lookup sees the same string `headings` built its key from.
            # Only known symbols (arrows, checkmarks, >=) are translated before
            # bullet matching; private-use bullet glyphs (\uf06e, \uf06c, \uf0b7)
            # are preserved until `_GLYPH_ONLY` and `_LEADING_GLYPH` have matched.
            add_gap_spaces(spans)
            for span in spans:
                span["text"] = translate_known_symbols(span["text"])
            lines.append(_Row(y=y0, x0=x0, x1=x1, spans=spans))

    lines = _reading_order(lines, page.rect.width)

    # A glyph drawn on its own is the marker for the text beside it.
    markers = [r for r in lines if _GLYPH_ONLY.match(r.plain)]
    rows = [r for r in lines if not _GLYPH_ONLY.match(r.plain)]

    for marker in markers:
        target = _nearest_right_of(marker, rows)
        if target is not None:
            target.bullet_at = marker.x0
        # A marker with nothing beside it is a drawing artefact; dropping it is
        # better than reading "•" aloud or printing it as a stray paragraph.

    # A glyph that leads its own line is the same thing, written differently.
    for row in rows:
        if row.bullet_at is not None:
            continue
        match = _LEADING_GLYPH.match(row.plain)
        if match:
            row.bullet_at = row.x0
            _strip_leading_glyph(row, match.group("glyph"))

    # Strip any remaining private-use glyphs now that bullet markers have been
    # identified, and drop any rows that became empty so ghost rows never skew
    # the line-spacing calculation in `_leading_of`.
    cleaned_rows: list[_Row] = []
    for row in rows:
        for span in row.spans:
            span["text"] = strip_private_use(span["text"])
        row.spans = [s for s in row.spans if s["text"].strip()]
        if row.plain:
            cleaned_rows.append(row)

    return cleaned_rows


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
    """Lines in the order a person reads them.

    Sorting by vertical position alone is right for one column and wrong for
    two: a paper set in columns comes back as left line, right line, left line,
    which is unreadable as text and gibberish as audio.

    So a gutter is looked for first — a vertical strip down the middle that no
    line crosses. When there is one, each band of the page is emitted a column
    at a time. A line that spans the gutter (a title, a full-width figure) is
    neither column's, and closes the band: everything above it is read in
    columns, then it, then the next band begins.
    """
    ordered = sorted(lines, key=lambda r: (round(r.y, 1), r.x0))
    gutter = _find_gutter(ordered, width)
    if gutter is None:
        return ordered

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
    return out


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
def _write(
    rows: list[_Row],
    levels: dict[float, int],
    page_headings: dict[str, int],
    bold_means_emphasis: bool = True,
) -> str:
    out: list[str] = []
    previous = ""   # "heading" | "bullet" | "text" | "code"
    bullet_x: float | None = None   # where the open bullet's marker sits
    last_y: float | None = None
    leading = _leading_of(rows)

    i = 0
    while i < len(rows):
        row = rows[i]
        text = row.plain
        if not text:
            i += 1
            continue

        level = page_headings.get(normalise(text))
        if level and not (_is_monospace_row(row) and text.lstrip().startswith("#")):
            # A heading is wholly bold by definition; marking it up again would
            # put `**` inside the `##`.
            _separate(out)
            out.append(f"{'#' * level} {text}")
            previous = "heading"
            bullet_x = None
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
                if _classify_code_row(curr, page_headings) in ("code", "code_continuation") and curr.bullet_at is None:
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
                    # If there was an actual empty line gap between blocks
                    if prev_cy is not None and leading > 0 and (c_row.y - prev_cy) > leading * 2.2:
                        code_lines.append("")
                    code_lines.append(_row_raw_text(c_row))
                    prev_cy = c_row.y

                lang = _detect_code_language(code_lines)
                out.append(f"```{lang}")
                out.extend(code_lines)
                out.append("```")
                previous = "code"
                bullet_x = None
                last_y = cluster[-1].y
                i = j
                continue

        marked = _with_emphasis(row.spans, bold_means_emphasis)
        # A non-heading line that starts with `#` (such as a Python comment `# Plain Coffee`
        # in a code listing) must not be emitted as a Markdown heading.
        if marked.startswith("#"):
            marked = "\\" + marked

        if row.bullet_at is not None:
            if previous in ("text", "code"):
                _separate(out)
            out.append(f"{'  ' * _level_of(row, levels)}- {marked}")
            previous = "bullet"
            bullet_x = row.bullet_at
            last_y = row.y
            i += 1
            continue

        # Plain text. After a heading it starts a paragraph. After a bullet it
        # depends on where the page put it, and getting that wrong is expensive:
        # an unindented line under a list item is a *continuation* to Markdown,
        # so a new section written directly beneath a bullet was swallowed by it.
        # A whole run of headings — "2. Checklists", "3. Assumptions analysis",
        # "4. Diagramming techniques" — ended up inside the bullet above them,
        # and the reader saw one unbroken paragraph where the document had four.
        #
        # The page distinguishes them plainly, in two ways. A line that wraps
        # the one above is set at the body's own leading; a line that begins
        # something new is pushed down by the space between paragraphs. And a
        # line that wraps a bullet is indented under that bullet's *text*, while
        # one that leaves the list returns to the margin, left of its marker.
        #
        # In the risk notes those are 17pt against 25pt, and 144pt against 72pt:
        # not close calls. Either signal alone is enough to end the block.
        starts_block = last_y is not None and row.y - last_y > leading * _NEW_BLOCK_LEADING
        leaves_list = (
            previous == "bullet" and bullet_x is not None and row.x0 < bullet_x - _WRAP_SLACK
        )
        if (starts_block or leaves_list) and previous in ("bullet", "text", "code"):
            _separate(out)
            previous = "heading"   # so the branch below leaves it alone
            bullet_x = None

        if previous == "heading":
            _separate(out)
        if previous == "bullet" and out:
            out[-1] = f"{out[-1]} {marked}"
        else:
            out.append(marked)
            previous = "text"
        last_y = row.y
        i += 1

    return merge_adjacent_code_blocks("\n".join(out).strip())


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
