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

    # Rejoin PDF line-wraps BEFORE markers are stripped, while `- ` and `##`
    # still mark which lines own their own line. Stripping first made two
    # separate bullets look like one wrapped sentence, and they were merged.
    out = _unwrap_lines(out)

    # Block structure first, so inline rules see clean line starts.
    out = _FENCE.sub("", out)
    out = _RULE.sub("", out)
    out = _narrate_tables(out)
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


# A line that continues the previous one starts lowercase or with a connective —
# as opposed to a new heading, a list item, or a fresh sentence.
_CONTINUES = re.compile(r"^[a-z(\[\"'‘“]")
# Hyphen split across a line break: "require-\nments" -> "requirements".
_HYPHEN_BREAK = re.compile(r"(\w)-\n(\w)")
# Lines that own their own line: merging one into its neighbour would run a
# heading into the prose beneath it, or fuse two list items into one sentence.
_STRUCTURAL = re.compile(r"^[ \t]*(?:#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t]|>|\|)")


def _unwrap_lines(text: str) -> str:
    """Rejoin lines that a PDF wrapped mid-sentence.

    Extracted text carries the *page's* line breaks, not the prose's. A TTS
    engine pauses at every newline, so a sentence broken across three lines was
    read with two pauses inside it — the "unnatural pauses" a listener notices
    immediately, because they fall where the column ended rather than where the
    thought did.

    Only breaks that clearly continue a sentence are joined: the previous line
    must not end in sentence punctuation, and the next must look like a
    continuation rather than a new heading or list item. Paragraph breaks (blank
    lines) are always kept — those pauses are real.
    """
    text = _HYPHEN_BREAK.sub(r"\1\2", text)

    out: list[str] = []
    for block in text.split("\n\n"):
        lines = [ln.strip() for ln in block.split("\n")]
        merged: list[str] = []
        for line in lines:
            if (
                merged
                and merged[-1]
                and line
                and merged[-1][-1] not in ".!?:;"
                and _CONTINUES.match(line)
                and not _STRUCTURAL.match(line)
                and not _STRUCTURAL.match(merged[-1])
            ):
                merged[-1] = f"{merged[-1]} {line}"
            else:
                merged.append(line)
        out.append("\n".join(merged))
    return "\n\n".join(out)


def _narrate_tables(text: str) -> str:
    """Turn Markdown tables into sentences a listener can follow.

    A table is a two-dimensional thing being delivered through a one-dimensional
    channel. Read left to right, the cells arrive with no indication of which
    column they came from — "Direct Property Risk. Insurance on your own assets"
    is guessable, but four columns in you have lost the thread entirely, and a
    row whose first cell is blank is unrecoverable.

    Each row is spoken with its header as the label, which is how a person would
    read a table aloud: "Type: Direct Property Risk. Covers: insurance on your
    own assets." Rows are numbered so the listener can tell where one ends and
    the next begins.

    Tables with no usable header fall back to reading the cells in order — worse,
    but still better than pipes read as punctuation.
    """
    lines = text.split("\n")
    out: list[str] = []
    i = 0
    while i < len(lines):
        if not _TABLE_ROW.match(lines[i]):
            out.append(lines[i])
            i += 1
            continue

        # Collect the whole table block.
        block: list[str] = []
        while i < len(lines) and (
            _TABLE_ROW.match(lines[i]) or _TABLE_SEP.match(lines[i])
        ):
            block.append(lines[i])
            i += 1

        rows = [
            [cell.strip() for cell in row.strip().strip("|").split("|")]
            for row in block
            if not _TABLE_SEP.match(row)
        ]
        rows = [r for r in rows if any(cell for cell in r)]
        if not rows:
            continue

        header, *body = rows
        has_header = bool(body) and all(cell for cell in header)

        if not has_header:
            for row in rows:
                out.append(". ".join(cell for cell in row if cell) + ".")
            continue

        out.append(f"Table with {len(body)} rows.")
        for number, row in enumerate(body, start=1):
            pairs = [
                f"{label}: {value}"
                for label, value in zip(header, row)
                if value
            ]
            if pairs:
                out.append(f"Row {number}. " + ". ".join(pairs) + ".")
    return "\n".join(out)


def _as_sentence(heading: str) -> str:
    """End a heading with punctuation so the voice pauses after it."""
    text = heading.strip()
    return text if not text or text[-1] in ".!?:," else f"{text}."
