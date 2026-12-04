"""Reading a PDF's text spans the way the page reads them.

Shared by ``headings`` and ``layout`` because both turn spans back into text, and
they must produce the *same* string: one builds the keys, the other looks them
up, and a heading whose two spellings differ by a single space is a heading that
silently stops being detected.

The subtlety is that a PDF does not always store the spaces you can see. Words
are positioned, so a gap is often expressed as distance rather than as a space
character — ``["2.", "Internal"]`` drawn a few points apart reads as "2.
Internal" and joins as "2.Internal". PyMuPDF's own ``get_text("text")`` inserts
those spaces from the geometry; anything reading spans directly has to do the
same or it produces text no dictionary, no reader and no heading lookup will
recognise.
"""

from __future__ import annotations

import re
import unicodedata

# A gap wider than this fraction of the font size was a space on the page.
# Generous enough to catch a narrow inter-word gap, tight enough that ordinary
# letter spacing inside a word does not invent one.
_GAP_RATIO = 0.18

_SPACE_VARIANTS = ("\u00a0", "\u2007", "\u202f", "\u2002", "\u2003", "\u2004", "\u2005", "\u2006", "\u2008", "\u2009", "\u200a")
_ZERO_WIDTH_CHARS = ("\u2060", "\u200b", "\ufeff")

_COMPOUND_PREFIXES = frozenset(
    {
        "self", "non", "anti", "all", "co", "ex", "half", "mid", "no", "pre",
        "re", "sub", "well", "high", "low", "full", "long", "short", "old",
        "open", "one", "two", "three", "four", "five", "six", "seven", "eight",
        "nine", "ten", "first", "second", "third", "cross", "up", "over",
        "under", "out", "off", "by", "armour", "grey", "blue", "red", "black",
        "white", "dark", "light", "wide", "deep", "near", "far", "ill", "thick",
        "thin", "sweet", "much", "ever", "sixteen", "dry", "tip",
    }
)


# Symbol and Wingdings characters have no Unicode identity: a PDF stores them as
# private-use codepoints that only make sense with the original font loaded. A
# reader sees a blank box and a voice has nothing to say.
#
# Deleting them is wrong when they carry meaning — "Page is needed <arrow>
# reference to it" loses its verb — so the ones whose meaning is unambiguous are
# translated, and only those. Written as escapes because the characters
# themselves are invisible in an editor and do not survive every tool.
_SYMBOL_TEXT = {
    "\uf0de": "\u2192",
    "\uf0e0": "\u2192",
    "\uf0df": "\u2190",
    "\uf0e1": "\u2191",
    "\uf0e2": "\u2193",
    "\uf0fc": "\u2713",
    "\uf0fb": "\u2717",
    "\uf0b3": "\u2265",
    "\uf0a3": "\u2264",
    "\uf0b9": "\u2260",
}

# Anything left in the private use area after translation is decoration — a
# bullet, a rule, a dingbat — and reads as nothing at all.
_PRIVATE_USE_RANGE = re.compile("[\uf000-\uf0ff]")


def translate_known_symbols(text: str) -> str:
    """Replace private-use glyphs whose meaning is unambiguous (arrows, checks, math)."""
    if not text:
        return text
    for glyph, replacement in _SYMBOL_TEXT.items():
        if glyph in text:
            text = text.replace(glyph, replacement)
    return text


def strip_private_use(text: str) -> str:
    """Drop any remaining private-use glyphs (Wingdings/Symbol bullets and dingbats)."""
    if not text:
        return text
    return _PRIVATE_USE_RANGE.sub("", text)


def translate_symbols(text: str) -> str:
    """Replace private-use glyphs with real characters, dropping the meaningless."""
    return strip_private_use(translate_known_symbols(text))


def clean_unicode(text: str, *, strip_soft_hyphen: bool = False) -> str:
    """Normalize space variants and strip invisible format/zero-width joiners."""
    if not text:
        return text
    for ch in _SPACE_VARIANTS:
        if ch in text:
            text = text.replace(ch, " ")
    for ch in _ZERO_WIDTH_CHARS:
        if ch in text:
            text = text.replace(ch, "")
    if strip_soft_hyphen and "\u00ad" in text:
        text = text.replace("\u00ad", "")
    return text


def collapse_prose_spaces(text: str) -> str:
    """Collapse repeated horizontal spaces/tabs in prose spans to a single space."""
    if not text or ("  " not in text and "\t" not in text):
        return text
    return re.sub(r"[ \t]{2,}", " ", text)


def dehyphenate_join(left: str, right: str) -> tuple[str, bool]:
    """Join two wrapped prose lines, rejoining broken hyphenated words when appropriate.

    Returns ``(joined_text, was_dehyphenated)``.
    """
    r_stripped = right.lstrip()
    if not left:
        return r_stripped, False
    l_stripped = left.rstrip()
    if not r_stripped:
        return l_stripped, False

    # Soft hyphen at line end is always a discretionary break inside one word.
    if l_stripped.endswith("\u00ad") and r_stripped[0].isalpha():
        return l_stripped[:-1] + r_stripped, True

    # ASCII hyphen at line wrap: rejoin unless stem is a common compound prefix.
    m = re.search(r"([a-z]{2,})-$", l_stripped)
    if m and not l_stripped.endswith("--") and r_stripped[0].islower():
        stem = m.group(1)
        if stem in _COMPOUND_PREFIXES:
            return l_stripped + r_stripped, True
        return l_stripped[:-1] + r_stripped, True

    return f"{l_stripped} {r_stripped}", False


def normalise(text: str) -> str:
    """Compare text by its words, ignoring case and spacing."""
    cleaned = clean_unicode(text, strip_soft_hyphen=True)
    return " ".join(cleaned.split()).casefold()


def _is_short_all_caps(text: str) -> bool:
    stripped = text.strip()
    if not stripped or len(stripped) > 80:
        return False
    letters = [c for c in stripped if c.isalpha()]
    return 4 <= len(letters) <= 60 and all(c.isupper() for c in letters)


def desplit_tracked_caps_chars(chars: list[dict], font_size: float) -> tuple[str, float]:
    """Rebuild a tracked ALL-CAPS line from rawdict chars, dropping synthetic intra-word spaces.

    PyMuPDF inserts zero-padded synthetic spaces inside wide tracked uppercase pairs
    (e.g. ``O`` + ``W`` in ``DO WNLOAD`` or ``HO W``). Real word spaces on tracked lines
    carry the line's letter-spacing padding on both sides and a much wider total gap.
    """
    if not chars:
        return "", 0.0

    # Strip leading/trailing whitespace chars
    start = 0
    end = len(chars)
    while start < end and chars[start].get("c", "").isspace():
        start += 1
    while end > start and chars[end - 1].get("c", "").isspace():
        end -= 1
    trimmed = chars[start:end]
    if not trimmed:
        return "", 0.0

    intra = [
        trimmed[i + 1]["bbox"][0] - trimmed[i]["bbox"][2]
        for i in range(len(trimmed) - 1)
        if trimmed[i].get("c", "").isalpha() and trimmed[i + 1].get("c", "").isalpha()
    ]
    med_intra = sorted(intra)[len(intra) // 2] if len(intra) >= 3 else 0.0
    tracking_em = med_intra / max(font_size, 1.0)

    space_entries: list[tuple[int, float, float, float]] = []
    for i, ch in enumerate(trimmed):
        if ch.get("c") != " " or i == 0 or i + 1 >= len(trimmed):
            continue
        prev_c = trimmed[i - 1]
        next_c = trimmed[i + 1]
        if prev_c.get("c", "").isspace() or next_c.get("c", "").isspace():
            continue
        total = next_c["bbox"][0] - prev_c["bbox"][2]
        pad_l = ch["bbox"][0] - prev_c["bbox"][2]
        pad_r = next_c["bbox"][0] - ch["bbox"][2]
        space_entries.append((i, total, pad_l, pad_r))

    drop_indices: set[int] = set()
    if space_entries:
        max_space = max(t for _, t, _, _ in space_entries)
        min_space = min(t for _, t, _, _ in space_entries)
        if tracking_em >= 0.06:
            for i, total, pad_l, pad_r in space_entries:
                if pad_l <= 0.15 and pad_r <= 0.15 and total <= med_intra * 1.9:
                    if max_space <= med_intra * 2.5 or total < max_space * 0.55:
                        drop_indices.add(i)
        else:
            # Handle extreme single-char letter-spaced lines (few adjacent alpha pairs).
            raw_joined = "".join(c.get("c", "") for c in trimmed)
            tokens = raw_joined.split()
            single_char_tokens = sum(1 for tok in tokens if len(tok) == 1)
            if (
                len(tokens) >= 4
                and single_char_tokens >= 4
                and all(pl <= 0.15 and pr <= 0.15 for _, _, pl, pr in space_entries)
                and min_space > 0
                and max_space >= min_space * 2.0
            ):
                for i, total, _, _ in space_entries:
                    if total < max_space * 0.55:
                        drop_indices.add(i)
                tracking_em = max(tracking_em, (min_space / max(font_size, 1.0)) * 0.5)

    rebuilt = "".join(
        ch.get("c", "") for idx, ch in enumerate(trimmed) if idx not in drop_indices
    )
    return clean_unicode(rebuilt, strip_soft_hyphen=True).strip(), tracking_em


def tracked_caps_info(
    page,
    page_dict: dict | None = None,
) -> dict[tuple[float, float], tuple[str, float]]:
    """Detect tracked ALL-CAPS lines on ``page`` and return fixed text + tracking ratio.

    Fast-paths cleanly without calling ``rawdict`` when the page contains no
    short ALL-CAPS candidate lines outside the extreme top/bottom running margins.
    """
    try:
        d = page_dict if page_dict is not None else page.get_text("dict")
        rect = getattr(page, "rect", None)
        height = float(getattr(rect, "height", 0.0) or 0.0)
    except Exception:  # noqa: BLE001
        return {}

    has_candidate = False
    for block in d.get("blocks", []):
        for line in block.get("lines", []):
            spans = [s for s in line.get("spans", []) if s.get("text", "").strip()]
            if not spans:
                continue
            y0, y1 = line["bbox"][1], line["bbox"][3]
            if height > 0:
                mid = (y0 + y1) / 2
                if mid < height * 0.09 or mid > height * 0.91:
                    continue
            text = clean_unicode("".join(s["text"] for s in line["spans"]), strip_soft_hyphen=True)
            if _is_short_all_caps(text):
                has_candidate = True
                break
        if has_candidate:
            break

    if not has_candidate:
        return {}

    try:
        raw = page.get_text("rawdict")
    except Exception:  # noqa: BLE001
        return {}

    out: dict[tuple[float, float], tuple[str, float]] = {}
    for block in raw.get("blocks", []):
        for line in block.get("lines", []):
            spans = line.get("spans", [])
            chars = [c for s in spans for c in s.get("chars", [])]
            if not chars:
                continue
            raw_text = clean_unicode("".join(c.get("c", "") for c in chars), strip_soft_hyphen=True)
            if not _is_short_all_caps(raw_text):
                continue
            font_size = max((float(s.get("size", 1.0)) for s in spans), default=1.0)
            fixed, tracking_em = desplit_tracked_caps_chars(chars, font_size)
            if fixed:
                key = (round(float(line["bbox"][1]), 1), round(float(line["bbox"][0]), 1))
                out[key] = (fixed, tracking_em)
    return out


def add_gap_spaces(spans: list) -> None:
    """Put back the spaces the page expressed as horizontal distance.

    Mutates the spans in place — they are throwaway dictionaries built for one
    page, and every caller wants the corrected text.
    """
    for previous, span in zip(spans, spans[1:]):
        if previous["text"].endswith((" ", "\t")) or span["text"].startswith((" ", "\t")):
            continue
        gap = span["bbox"][0] - previous["bbox"][2]
        if gap > _GAP_RATIO * max(span["size"], 1.0):
            span["text"] = " " + span["text"]


def join(spans: list) -> str:
    """The spans as one string, with the page's implied spaces restored."""
    add_gap_spaces(spans)
    return "".join(s["text"] for s in spans)


def marker_for(bold: bool, italic: bool) -> str:
    """The Markdown emphasis marker for a run's styling."""
    if bold and italic:
        return "***"
    if bold:
        return "**"
    if italic:
        return "*"
    return ""


_ASCII_PUNCTUATION = set("!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~")


def _is_punctuation(char: str) -> bool:
    return bool(char) and (
        char in _ASCII_PUNCTUATION or unicodedata.category(char).startswith("P")
    )


def _can_open(first: str, before: str) -> bool:
    """Whether a marker placed before ``first`` will actually open emphasis.

    Markdown will not open on a marker that is followed by punctuation unless
    what precedes it is a space or punctuation too — the rule that stops ``2*3 *
    4`` from turning a sum into italics. A PDF that sets one period in bold
    produces exactly that shape: ``selector**.**class``.
    """
    if not first or first.isspace():
        return False
    if not _is_punctuation(first):
        return True
    return before == "" or before.isspace() or _is_punctuation(before)


def _can_close(last: str, after: str) -> bool:
    """Whether a marker placed after ``last`` will actually close emphasis.

    The mirror of ``_can_open``: a marker preceded by punctuation only closes if
    what follows is a space or punctuation. ``**Vishing (Voice Phishing)**A``
    fails on the bracket, and the whole run stays literal.
    """
    if not last or last.isspace():
        return False
    if not _is_punctuation(last):
        return True
    return after == "" or after.isspace() or _is_punctuation(after)


def place_markers(groups: list[tuple[str, str]]) -> str:
    """Write ``(marker, text)`` groups out as Markdown that actually emphasises.

    Markers must sit tight against the words — ``** bold **`` is literal
    asterisks in every renderer — so surrounding whitespace moves outside them.

    Punctuation at the very edge of a run needs the same treatment, for a reason
    that is less obvious and was wrong in 5 of the 46 test documents. Markdown
    decides whether a marker opens or closes by looking at the characters on
    either side of it, so a bold run ending in a bracket, pressed against the
    next word, cannot close and the asterisks are printed instead:

        **Vishing (Voice Phishing)**Attackers use phone calls...

    Moving the bracket outside the marker keeps every character of the text and
    costs only the emphasis on that one bracket. Where nothing but punctuation
    was emphasised — a PDF setting a single period in bold, giving
    ``selector**.**class`` — the markers are dropped entirely, because there is
    no word there to emphasise and the asterisks would only be printed.
    """
    parts: list[str] = []

    for index, (marker, text) in enumerate(groups):
        if not marker or not text.strip():
            parts.append(text)
            continue

        leading = text[: len(text) - len(text.lstrip())]
        trailing = text[len(text.rstrip()) :]
        core = text.strip()

        # What sits immediately outside each marker, once whitespace is out.
        before = leading[-1:] or ("".join(parts)[-1:])
        following = "".join(t for _, t in groups[index + 1 :])

        while core and not _can_close(core[-1], trailing[:1] or following[:1]):
            trailing = core[-1] + trailing
            core = core[:-1]
        while core and not _can_open(core[0], leading[-1:] or before):
            leading = leading + core[0]
            core = core[1:]

        if not core:
            parts.append(text)
            continue
        parts.append(f"{leading}{marker}{core}{marker}{trailing}")

    return "".join(parts)


def emphasise(runs: list[tuple[str, bool, bool]]) -> str:
    """Render ``(text, bold, italic)`` runs as Markdown.

    Adjacent runs of the same style are merged FIRST, and that is the whole
    point. A word processor splits a run wherever it likes — a change of spell-
    check language, a tracked edit, or simply a hyphen — so one bold phrase
    arrives as three bold runs. Marking each separately produced
    ``**step****-by****-step**``, which renders as literal asterisks rather than
    bold text.

    ``place_markers`` then decides where the markers can actually go.
    """
    groups: list[tuple[str, str]] = []
    for text, bold, italic in runs:
        if not text:
            continue
        marker = marker_for(bool(bold), bool(italic))
        if groups and groups[-1][0] == marker:
            groups[-1] = (marker, groups[-1][1] + text)
        else:
            groups.append((marker, text))

    return place_markers(groups)
