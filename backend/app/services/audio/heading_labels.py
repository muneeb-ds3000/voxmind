"""Decide which section labels a listener does not need to hear.

Academic notes template every section — "1. Risk Event", then "Definition /
Concept", then the definition. On the page that label is a signpost the eye
skips; read aloud it is dead air between a section's name and its content,
sixteen times over in one of these documents.

Two stages, and the split is the point.

**Counting builds the shortlist.** A label worth removing is *stacked* (the
heading directly above it already said where we are) and *repeated* (the author
reuses the words rather than naming a thing). That reduces a document's 87–126
headings to at most four questions, cheaply and deterministically.

**The model answers the ones counting cannot.** A heading stacked under another
and repeated ten or sixteen times is a template label; that is not a judgement
call, and asking is only an opportunity to get it wrong. Run against five real
documents, the model did exactly that — it voted to keep a "Definition" that
appeared **ten** times, having skipped the same heading on an earlier run, which
would have made narration worse than counting alone.

So the model is asked only about the genuinely ambiguous band: headings that
repeat *twice*, where counting has no way to tell "Definition / Concept" from
"Step 1" because the difference is meaning rather than frequency. There it is
reliably right, and it is answering two or three one-line questions rather than
reading the document. Most documents have no ambiguous headings at all and never
load a model.

Counting is still the answer whenever the model cannot be asked — Tier C runs no
instruction-following model at all, the weights may be absent, the server may be
down, the reply may be unparseable. In every one of those the shortlist is
resolved by repeat count and narration is a little less clean, which is the
behaviour that shipped before this existed. Nothing here ever blocks audio, and
nothing here ever downloads: ``require_ready`` is the no-download check, because
beginning an 8 GB pull to tidy up four headings would be absurd.
"""

from __future__ import annotations

import logging
import re
from collections import Counter
from dataclasses import dataclass

from app.core.tiers.tier import Tier
from app.services.models import ollama_client, registry
from app.services.models.registry import Engine, Task

logger = logging.getLogger(__name__)

# A heading line, matched one line at a time.
_HEADING = re.compile(r"^[ \t]{0,3}#{1,6}[ \t]+(?P<text>.+?)[ \t]*#*[ \t]*$")

# Below this many repeats a heading is not even a candidate: a heading that
# occurs once is the name of something, whatever it sits under.
_MIN_REPEATS = 2

# At or above this, counting is certain and decides alone — a label the author
# applies to this many sections is a template, and asking could only introduce
# an error. Below it, counting cannot tell a label from a name and the model is
# asked. Three is where that line falls: a content heading that repeats does so
# twice, by coincidence ("Step 1", "Technical Capability").
_CERTAIN_REPEATS = 3

# Enough of the following line to show what the heading introduces, without
# spending context on it.
_LEAD_CHARS = 90

# This is a classification, and the answer is persisted — the same document must
# give the same verdicts every time it is asked.
_TEMPERATURE = 0.0


@dataclass(frozen=True)
class Candidate:
    """A heading that might be a label — stacked under another and repeated."""

    text: str      # as written in the document
    key: str       # whitespace- and case-normalised, for matching
    parent: str    # the heading directly above it
    lead: str      # the start of what it introduces
    count: int     # how many times `key` occurs in the document


def normalise(text: str) -> str:
    """Compare heading texts by their words, ignoring case and spacing."""
    return " ".join(text.split()).casefold()


_DIGITS = re.compile(r"\d+")


def _series_form(key: str) -> str:
    """The heading with its numbers masked, so members of a series collide."""
    return _DIGITS.sub("#", key)


def _in_a_series(key: str, all_keys: set[str]) -> bool:
    """Whether this heading is one of a numbered run — "Step 1" beside "Step 2".

    Such a heading is never a label, and dropping it is worse than pointless:
    only the *first* member tends to sit directly under the parent ("Steps"),
    so it alone becomes a candidate, and removing it leaves a listener hearing
    step two, three and four with no step one. Incoherent in a way that neither
    counting nor a model judging one heading at a time can see, because the
    evidence is in a sibling further down the page.
    """
    form = _series_form(key)
    return any(other != key and _series_form(other) == form for other in all_keys)


def candidates(text: str) -> list[Candidate]:
    """The shortlist: stacked, repeated headings, one entry per distinct label."""
    if not text:
        return []

    lines = [line for line in text.split("\n") if line.strip()]

    # Counted across EVERY heading, not just the stacked ones. "How often does
    # the author use these words" is a fact about the document, and speech_text
    # counts it the same way — two different notions of "repeated" between the
    # shortlist and the fallback would disagree about the same heading.
    repeats: Counter[str] = Counter()
    for line in lines:
        heading = _HEADING.match(line)
        if heading:
            repeats[normalise(heading.group("text"))] += 1

    found: list[tuple[str, str, str]] = []
    for index, line in enumerate(lines):
        heading = _HEADING.match(line)
        if not heading:
            continue
        previous = lines[index - 1] if index else None
        if previous is None or not _HEADING.match(previous):
            continue  # not stacked: the scene was not already set
        parent = _HEADING.match(previous).group("text").strip()
        lead = lines[index + 1].strip() if index + 1 < len(lines) else ""
        found.append((heading.group("text").strip(), parent, lead))

    all_keys = set(repeats)
    out: list[Candidate] = []
    seen: set[str] = set()
    for heading_text, parent, lead in found:
        key = normalise(heading_text)
        if repeats[key] < _MIN_REPEATS or key in seen:
            continue
        if _in_a_series(key, all_keys):
            continue
        seen.add(key)
        out.append(
            Candidate(
                text=heading_text,
                key=key,
                parent=parent,
                lead=lead[:_LEAD_CHARS],
                count=repeats[key],
            )
        )
    return out


def labels_to_skip(text: str, tier: Tier) -> set[str]:
    """Normalised keys of the headings narration should leave unspoken."""
    shortlist = candidates(text)
    if not shortlist:
        return set()

    # Counting settles the clear-cut ones, and its answer is final: a label used
    # this often is a template, and putting that to a model can only lose.
    certain = _by_counting(shortlist)
    ambiguous = [c for c in shortlist if c.count < _CERTAIN_REPEATS]
    if not ambiguous:
        return certain   # nothing to ask — no model is loaded at all

    model = model_for(tier)
    if model is None:
        return certain

    try:
        ollama_client.require_ready(model)   # never downloads
        return certain | _judged(ambiguous, model)
    except Exception:  # noqa: BLE001 - narration must never depend on the model
        logger.info(
            "Heading judgement unavailable; keeping the counted answer.",
            exc_info=True,
        )
        return certain


def model_for(tier: Tier) -> str | None:
    """The tier's text model, or None where there isn't one.

    Tier C resolves SUMMARIZE to an extractive engine rather than a language
    model — those machines cannot answer this question and are not asked.
    """
    spec = registry.resolve(tier, Task.SUMMARIZE)
    return spec.model if spec.engine is Engine.OLLAMA else None


def _by_counting(shortlist: list[Candidate]) -> set[str]:
    """The answer with no model involved — what every fallback resolves to."""
    return {c.key for c in shortlist if c.count >= _CERTAIN_REPEATS}


# --------------------------------------------------------------------------- #
# Asking the model
# --------------------------------------------------------------------------- #
PROMPT = """You prepare documents to be read aloud.

Below are headings from one document. Each sits directly beneath a parent \
heading, so the listener has just heard the parent. Decide for each whether the \
heading is worth speaking.

SKIP it if it is a generic structural label the author repeats as a template \
(for example: "Definition", "Overview", "Notes") — the listener has just heard \
the parent heading and the label adds nothing.

KEEP it if it names specific content: a step, a named factor, a criterion, a \
concept, anything a listener would use to follow along.

{items}

Reply with one line per heading, exactly: <number>. KEEP or <number>. SKIP
No other text."""

_VERDICT = re.compile(r"^\s*(?P<number>\d+)\s*[.):]?\s*(?P<verdict>KEEP|SKIP)\b", re.I)


def _judged(ambiguous: list[Candidate], model: str) -> set[str]:
    """Ask the model about the headings counting cannot settle."""
    items = "\n".join(
        f'{index}. "{c.text}"  (under "{c.parent}"; text below begins: "{c.lead}")'
        for index, c in enumerate(ambiguous, start=1)
    )
    reply = ollama_client.generate_text(
        model, PROMPT.format(items=items), temperature=_TEMPERATURE
    )

    verdicts = parse_verdicts(reply, len(ambiguous))
    # A reply that answered nothing is a failed call, not a unanimous "keep" —
    # raising hands it back to the caller's fallback, which is the honest reading.
    if not verdicts:
        raise ValueError("The model returned no usable verdicts.")

    # Anything unanswered is simply not skipped: below the certainty threshold,
    # the counted answer was "keep" anyway. So a partial reply costs at most the
    # headings it did not reach.
    return {
        candidate.key
        for index, candidate in enumerate(ambiguous, start=1)
        if verdicts.get(index) == "SKIP"
    }


def parse_verdicts(reply: str, expected: int) -> dict[int, str]:
    """Pull ``<n>. KEEP|SKIP`` lines out of the reply, ignoring anything else."""
    out: dict[int, str] = {}
    for line in (reply or "").splitlines():
        match = _VERDICT.match(line)
        if not match:
            continue
        number = int(match.group("number"))
        if 1 <= number <= expected:
            out[number] = match.group("verdict").upper()
    return out
