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

# A gap wider than this fraction of the font size was a space on the page.
# Generous enough to catch a narrow inter-word gap, tight enough that ordinary
# letter spacing inside a word does not invent one.
_GAP_RATIO = 0.18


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


def translate_symbols(text: str) -> str:
    """Replace private-use glyphs with real characters, dropping the meaningless."""
    if not text:
        return text
    for glyph, replacement in _SYMBOL_TEXT.items():
        if glyph in text:
            text = text.replace(glyph, replacement)
    return _PRIVATE_USE_RANGE.sub("", text)


def normalise(text: str) -> str:
    """Compare text by its words, ignoring case and spacing."""
    return " ".join(text.split()).casefold()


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


def emphasise(runs: list[tuple[str, bool, bool]]) -> str:
    """Render ``(text, bold, italic)`` runs as Markdown.

    Adjacent runs of the same style are merged FIRST, and that is the whole
    point. A word processor splits a run wherever it likes — a change of spell-
    check language, a tracked edit, or simply a hyphen — so one bold phrase
    arrives as three bold runs. Marking each separately produced
    ``**step****-by****-step**``, which renders as literal asterisks rather than
    bold text.

    Markers must also sit tight against the words: ``** bold **`` is not
    emphasis in any Markdown renderer, so surrounding whitespace is moved
    outside the marker.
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

    parts: list[str] = []
    for marker, text in groups:
        if not marker or not text.strip():
            parts.append(text)
            continue
        leading = text[: len(text) - len(text.lstrip())]
        trailing = text[len(text.rstrip()) :]
        parts.append(f"{leading}{marker}{text.strip()}{marker}{trailing}")
    return "".join(parts)
