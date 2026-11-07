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
