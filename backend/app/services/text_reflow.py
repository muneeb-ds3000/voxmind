"""Rejoin lines that a document wrapped mid-sentence.

Extracted text carries the *page's* line breaks, not the prose's. A PDF column
ends where the column ends, so a single sentence arrives split across three
lines. Every consumer then inherits the page's geometry as if it were meaning:
a TTS engine pauses at each newline, a Word export writes three paragraphs, and
the model sees text that looks like a list of fragments.

Shared rather than duplicated because the rule is a property of extracted text
itself, not of speech or of exporting — and two copies of a heuristic drift.

Conservative by construction: a break is only closed when the previous line does
not end a sentence AND the next line reads as a continuation AND neither is
structural. Blank lines are always preserved; those pauses are real.
"""

from __future__ import annotations

import re

# A continuation starts lowercase, with a digit, or with an opening
# bracket/quote — as opposed to a new sentence, a heading, or a list item.
#
# Digits belong here because a wrap lands mid-number as readily as mid-word:
# "…explained in this file at page" / "8" was read aloud as a sentence followed
# by a bare "8", and "…processes, numbered 11.1 to" / "11.6. Each one feeds into
# the next." made the voice stop dead in the middle of a range.
#
# The obvious worry is a page-number footer being glued onto the prose above it.
# In practice `_joins` already refuses when the previous line ends a sentence,
# which is where a page break almost always falls — and across five real
# documents (95 pages) this changed exactly the two lines above and nothing
# else.
_CONTINUES = re.compile(r"^[a-z0-9(\[\"'‘“]")
# Hyphen split across a line break: "require-\nments" -> "requirements".
_HYPHEN_BREAK = re.compile(r"(\w)-\n(\w)")
# Lines that own their own line. Merging one into a neighbour would run a
# heading into the prose beneath it, or fuse two list items into one sentence.
_STRUCTURAL = re.compile(
    r"^[ \t]*(?:#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t]|>|\||[•●▪‣◦·–—][ \t])"
)


def unwrap_wrapped_lines(text: str) -> str:
    """Close line breaks that split a sentence; keep the ones that mean something."""
    if not text:
        return ""

    text = _HYPHEN_BREAK.sub(r"\1\2", text)

    blocks: list[str] = []
    for block in text.split("\n\n"):
        merged: list[str] = []
        for raw in block.split("\n"):
            line = raw.rstrip()
            # Leading whitespace is kept: it carries list nesting, and stripping
            # it flattened nested bullets into a single level.
            if merged and _joins(merged[-1], line.strip()):
                merged[-1] = f"{merged[-1]} {line.strip()}"
            else:
                merged.append(line)
        blocks.append("\n".join(merged))
    return "\n\n".join(blocks)


def _joins(previous: str, line: str) -> bool:
    """Whether ``line`` continues ``previous`` rather than starting something."""
    previous = previous.rstrip()
    if not previous or not line:
        return False
    if previous[-1] in ".!?:;":
        return False
    if not _CONTINUES.match(line):
        return False
    # A continuation may follow a list item (a wrapped bullet), but must not
    # itself be one, and must not be swallowed into a heading or table row.
    if _STRUCTURAL.match(line):
        return False
    return not re.match(r"^[ \t]*(?:#{1,6}[ \t]|>|\|)", previous)
