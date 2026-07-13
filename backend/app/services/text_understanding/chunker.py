"""Text chunking for the LLM path (``chunker.py``, FR-11).

Long documents can exceed a model's context window, so ``chunk_text`` splits
text into pieces no larger than ``TEXT_MAX_CHUNK_CHARS``, preferring natural
boundaries (paragraph → sentence → whitespace) and carrying a small
``TEXT_CHUNK_OVERLAP_CHARS`` overlap between consecutive chunks so context is not
lost at the seams (brief §8.7).

Chunking applies to the **LLM path only** — Gemma's large context window means
most documents are a single chunk. The Tier-C ``sumy`` path runs on the full
text and does not use this module.
"""

from __future__ import annotations

import re

from app.core.config import settings

# Sentence-ending punctuation followed by whitespace — a good place to cut.
_SENTENCE_END = re.compile(r"[.!?][\"')\]]?\s")


def chunk_text(text: str) -> list[str]:
    """Split ``text`` into chunks ``<= TEXT_MAX_CHUNK_CHARS`` with overlap.

    Returns ``[text]`` unchanged when it already fits (the common case). Each
    returned chunk is guaranteed to be no longer than the configured maximum.
    """
    max_chars = settings.TEXT_MAX_CHUNK_CHARS
    if len(text) <= max_chars:
        return [text]

    # Keep overlap sane relative to the window so we always make progress.
    overlap = max(0, min(settings.TEXT_CHUNK_OVERLAP_CHARS, max_chars // 2))

    chunks: list[str] = []
    start = 0
    n = len(text)
    while start < n:
        end = min(start + max_chars, n)
        cut = end if end >= n else _best_cut(text, start, end)

        chunk = text[start:cut].strip()
        if chunk:
            chunks.append(chunk)

        if cut >= n:
            break
        # Step back by the overlap so the next chunk repeats a little context,
        # but never fail to advance (guards tiny/last cuts).
        start = max(cut - overlap, start + 1)

    return chunks


def _best_cut(text: str, start: int, end: int) -> int:
    """Return the best boundary index in ``(start, end]`` to cut at.

    Preference order: paragraph break → sentence end → whitespace → hard cut at
    ``end``. Always returns a value ``> start`` so progress is guaranteed.
    """
    window = text[start:end]

    para = window.rfind("\n\n")
    if para > 0:
        return start + para + 2

    last_sentence = None
    for match in _SENTENCE_END.finditer(window):
        last_sentence = match.end()
    if last_sentence and last_sentence > 0:
        return start + last_sentence

    space = window.rfind(" ")
    if space > 0:
        return start + space + 1

    newline = window.rfind("\n")
    if newline > 0:
        return start + newline + 1

    return end
