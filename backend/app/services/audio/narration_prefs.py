"""Read and write the narration decisions stored on a document.

One JSON column carries three different things, and the difference between them
is who decided and how long the decision lasts:

* ``skip`` and ``lines`` — what the automatic passes worked out. Tied to a hash
  of the text they were judged against, so editing the document throws them away
  and they are worked out again.
* ``muted`` — passages the reader chose not to hear. **Not** tied to the hash. A
  person who muted a paragraph did not change their mind because a different
  paragraph was edited, and silently un-muting it would be the software
  overruling them.

Kept in one module because that distinction is easy to lose at a call site, and
losing it means either recomputing a person's choices away or caching a stale
machine judgement forever.
"""

from __future__ import annotations

import json
import logging

from app.models.processed_content import ProcessedContent
from app.services.extraction.typography import normalise

logger = logging.getLogger(__name__)


def _load(pc: ProcessedContent) -> dict:
    raw = pc.narration_labels
    if not raw:
        return {}
    try:
        stored = json.loads(raw)
        return stored if isinstance(stored, dict) else {}
    except ValueError:
        logger.info("Unreadable narration decisions; starting from empty.")
        return {}


def _save(pc: ProcessedContent, data: dict) -> None:
    pc.narration_labels = json.dumps(data)


# --------------------------------------------------------------------------- #
# The reader's own choices
# --------------------------------------------------------------------------- #
def muted_lines(pc: ProcessedContent) -> set[str]:
    """Passages the reader asked not to hear, normalised for matching."""
    return {str(line) for line in _load(pc).get("muted", [])}


def prune_muted_lines(pc: ProcessedContent, text: str) -> int:
    """Drop muted entries that no longer match any line of ``text``.

    A mute is keyed on the line it was applied to, so editing that line orphans
    it: the key stops matching and the passage quietly starts being read aloud
    again. Nothing was wrong with the software and nothing told the reader.

    Pruning on edit turns that into something observable — the caller reports
    how many were dropped — and stops the record accumulating keys for text that
    no longer exists. Returns the number removed.
    """
    current = muted_lines(pc)
    if not current:
        return 0

    present = {normalise(line) for line in (text or "").split("\n") if line.strip()}
    surviving = current & present
    if surviving == current:
        return 0

    data = _load(pc)
    data["muted"] = sorted(surviving)

    curr_phrases = muted_phrases(pc)
    if curr_phrases:
        norm_text = normalise(text or "")
        surviving_phrases = {p for p in curr_phrases if p in norm_text}
        data["muted_phrases"] = sorted(surviving_phrases)

    _save(pc, data)
    return len(current) - len(surviving)


def set_muted_lines(pc: ProcessedContent, lines: list[str]) -> set[str]:
    """Replace the muted set. Returns what is stored afterwards.

    A whole-set write rather than add/remove calls: the client always knows the
    complete set it is showing, and replacing it makes the operation idempotent
    — a retry after a dropped connection cannot mute something twice or leave
    the two out of step.
    """
    data = _load(pc)
    normalised = sorted({normalise(line) for line in lines if line and line.strip()})
    data["muted"] = normalised
    _save(pc, data)
    return set(normalised)


def muted_phrases(pc: ProcessedContent) -> set[str]:
    """Sub-sentence phrases the reader asked not to hear, normalised."""
    return {str(phrase) for phrase in _load(pc).get("muted_phrases", [])}


def set_muted_phrases(pc: ProcessedContent, phrases: list[str]) -> set[str]:
    """Replace the muted phrases set."""
    data = _load(pc)
    normalised = sorted({normalise(p) for p in phrases if p and p.strip()})
    data["muted_phrases"] = normalised
    _save(pc, data)
    return set(normalised)


def set_narration_mutes(
    pc: ProcessedContent, lines: list[str], phrases: list[str] | None = None
) -> tuple[set[str], set[str]]:
    """Replace both lines and phrases in a single transaction."""
    data = _load(pc)
    normalised_lines = sorted({normalise(l) for l in lines if l and l.strip()})
    data["muted"] = normalised_lines
    if phrases is not None:
        normalised_phrases = sorted({normalise(p) for p in phrases if p and p.strip()})
        data["muted_phrases"] = normalised_phrases
    else:
        normalised_phrases = sorted(data.get("muted_phrases", []))
    _save(pc, data)
    return set(normalised_lines), set(normalised_phrases)


# --------------------------------------------------------------------------- #
# What the automatic passes worked out
# --------------------------------------------------------------------------- #
def automatic(pc: ProcessedContent, digest: str) -> tuple[set[str], set[str]] | None:
    """Cached ``(section labels, reader-only lines)`` for this exact text.

    ``None`` when absent, stale, or written before line decisions existed — all
    of which mean "work it out again", which costs a model call and never a
    recording.
    """
    data = _load(pc)
    if data.get("hash") != digest or "lines" not in data:
        return None
    return (
        {str(label) for label in data.get("skip", [])},
        {str(line) for line in data.get("lines", [])},
    )


def remember_automatic(
    pc: ProcessedContent, digest: str, labels: set[str], lines: set[str]
) -> None:
    """Store the automatic decisions, leaving the reader's own choices alone."""
    data = _load(pc)
    data.update({"hash": digest, "skip": sorted(labels), "lines": sorted(lines)})
    _save(pc, data)
