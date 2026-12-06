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

from contextlib import contextmanager
from contextvars import ContextVar
import re
from typing import Iterator

from app.core.config import settings
from app.core.tiers import Tier, get_active_profile, get_active_tier

# Sentence-ending punctuation followed by whitespace — a good place to cut.
_SENTENCE_END = re.compile(r"[.!?][\"')\]]?\s")

_DEFAULT_MAX_CHUNK_CHARS = 12000
_TIER_SCOPE: ContextVar[Tier | None] = ContextVar("chunker_tier_scope", default=None)
_TASK_SCOPE: ContextVar[str | None] = ContextVar("chunker_task_scope", default=None)


@contextmanager
def tier_chunk_scope(tier: Tier | None, *, task: str | None = None) -> Iterator[None]:
    """Bind an explicit tier and optional task for ``chunk_text(text)`` calls."""
    tier_token = _TIER_SCOPE.set(tier)
    task_token = _TASK_SCOPE.set(task)
    try:
        yield
    finally:
        _TASK_SCOPE.reset(task_token)
        _TIER_SCOPE.reset(tier_token)


def effective_max_chunk_chars(tier: Tier | None = None) -> int:
    """Return max chunk chars scaled by the adaptive device ``RuntimeProfile``."""
    configured = settings.TEXT_MAX_CHUNK_CHARS
    if configured != _DEFAULT_MAX_CHUNK_CHARS:
        return configured
    resolved_tier = tier or _TIER_SCOPE.get()
    if resolved_tier is None:
        resolved_tier = get_active_tier().tier
    prof = get_active_profile(resolved_tier)
    chosen = prof.summarize_chunk_chars if _TASK_SCOPE.get() == "summarize" else prof.chunk_chars
    return chosen if chosen > 0 else configured


def chunk_text(text: str) -> list[str]:
    """Split ``text`` into chunks ``<= effective_max_chunk_chars()`` with overlap.

    Returns ``[text]`` unchanged when it already fits (the common case). Each
    returned chunk is guaranteed to be no longer than the configured maximum.
    """
    max_chars = effective_max_chunk_chars()
    if len(text) <= max_chars:
        return [text]

    # Keep overlap sane relative to the window so we always make progress.
    overlap = max(0, min(settings.TEXT_CHUNK_OVERLAP_CHARS, max_chars // 2))

    chunks: list[str] = []
    start = 0
    n = len(text)
    while start < n:
        end = min(start + max_chars, n)
        if end >= n:
            cut = n
        else:
            cut = _best_cut(text, start, end)
            # Rebalance if cut leaves a tiny trailing slice (without exceeding max_chars).
            remaining_after_cut = n - cut
            remaining_total = n - start
            if (
                max_chars >= 200
                and 0 < remaining_after_cut < max(1, int(max_chars * 0.15))
                and remaining_total > max_chars
                and remaining_total - overlap > max_chars
            ):
                mid_end = start + max(max_chars // 2, remaining_total // 2 + overlap)
                cut = _best_cut(text, start, min(end, mid_end))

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
    ``end`` (preferring the last 30% of the window, falling back to the last 50%
    so early isolated breaks never emit tiny chunks). Always returns a value
    ``> start`` so progress is guaranteed.
    """
    window = text[start:end]
    wlen = len(window)
    for ratio in (0.70, 0.50, 0.0):
        floor = int(wlen * ratio)
        tail = window[floor:]

        para = tail.rfind("\n\n")
        if para != -1 and (floor + para) > 0:
            return start + floor + para + 2

        last_sentence = None
        for match in _SENTENCE_END.finditer(tail):
            last_sentence = match.end()
        if last_sentence and (floor + last_sentence) > 0:
            return start + floor + last_sentence

        space = tail.rfind(" ")
        if space != -1 and (floor + space) > 0:
            return start + floor + space + 1

        newline = tail.rfind("\n")
        if newline != -1 and (floor + newline) > 0:
            return start + floor + newline + 1

    return end
