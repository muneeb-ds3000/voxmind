"""Turn display text into text a voice should read (``speech_text.py``).

The language model is asked for **structured Markdown** so the screen can show
headings and bullet points (a wall of prose is hard to scan). A TTS engine has no
idea what Markdown is, so it reads the punctuation out loud — "asterisk asterisk
Renewable Energy" — which ruins the audio.

So display and speech need different strings from the same source: the Markdown
is persisted and rendered, and this module produces the spoken form. Nothing here
changes what is stored.

It is deliberately a *narrow* Markdown stripper rather than a full parser: the
input is LLM prose, not arbitrary documents, and the goal is intelligible speech
rather than a faithful AST. Where a marker carries meaning a listener needs, it
becomes a spoken cue instead of being deleted — a heading ends with a period so
the voice pauses, and list items keep their sentence boundary.
"""

from __future__ import annotations

import re

# --- structural markers (line-level) --------------------------------------- #
# "## Wind Power" -> "Wind Power." so the voice pauses instead of running the
# heading into the next sentence.
_HEADING = re.compile(r"^[ \t]{0,3}#{1,6}[ \t]+(?P<text>.+?)[ \t]*#*[ \t]*$", re.MULTILINE)
# "- item" / "* item" / "+ item" -> "item"
_BULLET = re.compile(r"^[ \t]*[-*+][ \t]+", re.MULTILINE)
# "1. item" -> "item" (the number is noise when heard in sequence)
_ORDERED = re.compile(r"^[ \t]*\d+[.)][ \t]+", re.MULTILINE)
# "> quoted" -> "quoted"
_QUOTE = re.compile(r"^[ \t]*>[ \t]?", re.MULTILINE)
# "---" / "***" / "___" horizontal rules -> nothing
_RULE = re.compile(r"^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$", re.MULTILINE)
# Fenced code fences (keep the contents, drop the fence line).
_FENCE = re.compile(r"^[ \t]*(?:```|~~~).*$", re.MULTILINE)

# --- inline markers -------------------------------------------------------- #
# [label](url) -> label. The URL is unspeakable; the label carries the meaning.
_LINK = re.compile(r"!?\[(?P<label>[^\]]*)\]\([^)]*\)")
# ***x*** / **x** / *x* / ___x___ / __x__ / _x_  -> x
# Longest runs first so "**bold**" isn't left with a stray asterisk.
_EMPHASIS = re.compile(r"(\*{1,3}|_{1,3})(?P<text>.+?)\1", re.DOTALL)
# `code` -> code
_CODE = re.compile(r"`+([^`]*)`+")
# Leftover markers that survived (unbalanced emphasis is common in LLM output).
_STRAY = re.compile(r"[*_`]{1,3}")
# Table pipes: "| a | b |" -> "a   b"
_TABLE_ROW = re.compile(r"^[ \t]*\|(?P<row>.+)\|[ \t]*$", re.MULTILINE)
# A table's separator row ("|---|:--:|") is pure formatting.
_TABLE_SEP = re.compile(r"^[ \t]*\|[ \t:|-]+\|[ \t]*$", re.MULTILINE)

_MULTI_BLANK = re.compile(r"\n{3,}")
_TRAILING_WS = re.compile(r"[ \t]+$", re.MULTILINE)


def strip_markdown_for_speech(text: str | None) -> str:
    """Return ``text`` with Markdown formatting removed, shaped for a TTS engine.

    Structure is preserved as *pauses* (blank lines and sentence-ending
    punctuation) rather than as symbols, because that is all a voice can convey.
    """
    if not text:
        return ""

    out = text.replace("\r\n", "\n").replace("\r", "\n")

    # Block structure first, so inline rules see clean line starts.
    out = _FENCE.sub("", out)
    out = _RULE.sub("", out)
    out = _TABLE_SEP.sub("", out)
    out = _TABLE_ROW.sub(lambda m: m.group("row").replace("|", ".  ").strip(), out)
    out = _HEADING.sub(lambda m: _as_sentence(m.group("text")), out)
    out = _QUOTE.sub("", out)
    out = _BULLET.sub("", out)
    out = _ORDERED.sub("", out)

    # Inline markers.
    out = _LINK.sub(lambda m: m.group("label"), out)
    out = _CODE.sub(r"\1", out)
    for _ in range(3):  # nested emphasis (***x***) needs a few passes
        new = _EMPHASIS.sub(lambda m: m.group("text"), out)
        if new == out:
            break
        out = new
    out = _STRAY.sub("", out)

    # Tidy whitespace: keep paragraph breaks (the voice pauses on them), drop the rest.
    out = _TRAILING_WS.sub("", out)
    out = _MULTI_BLANK.sub("\n\n", out)
    return out.strip()


def _as_sentence(heading: str) -> str:
    """End a heading with punctuation so the voice pauses after it."""
    text = heading.strip()
    return text if not text or text[-1] in ".!?:," else f"{text}."
