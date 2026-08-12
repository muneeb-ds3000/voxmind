"""Decide which lines exist for a reader looking at the page, not for a listener.

Study notes carry apparatus aimed at the eye: a subtitle under the title, an
editorial aside like "(Diagram is IMPORTANT here)", a pointer to a figure the
listener cannot see. On the page these are useful — that is why the author wrote
them. Read aloud they are instructions to look at something that is not there.

The obvious approach is a rule, and measuring one killed it. Across the test
corpus, twenty-eight lines are *entirely* a parenthetical; only two of those are
apparatus. The rest are content: "(amount, timing, etc.)", "(high/medium/low)",
"(123.125.33.101)". Ninety-two lines mention something visual; many are teaching
material — "a diagram showing a decision under consideration" is the explanation
of what a decision tree is. Any pattern sharp enough to catch the apparatus
deletes the content sitting next to it.

The distinction is not in the shape of the line, it is in what the line is *for*.
So the same split that works for headings works here: a generous structural
filter proposes candidates and decides nothing, and the model answers the one
question a rule cannot — would a listener lose anything if this went unsaid?

Two properties make that safe, and both are structural rather than a matter of
prompting. The model returns verdicts, never text, so the document cannot be
reworded, truncated or hallucinated by passing through it — asking a 12B model to
reproduce nine thousand tokens instead dropped five real lines, spliced three
others together and invented two, in sixty-seven seconds. And every failure path
— no model, wrong tier, unparseable reply — resolves to keeping everything,
because silence is a smaller harm than a missing sentence.
"""

from __future__ import annotations

import logging
import re

from app.core.tiers.tier import Tier
from app.services.audio.heading_labels import Candidate, model_for, parse_verdicts
from app.services.extraction.typography import normalise
from app.services.models import ollama_client
from app.services.text_reflow import unwrap_wrapped_lines

logger = logging.getLogger(__name__)

# A line long enough to carry an argument is content, whatever it mentions.
_MAX_CANDIDATE_CHARS = 150
# Enough context for a judgement without spending the whole document on it.
_MAX_CANDIDATES = 25

# --- the three shapes worth asking about ----------------------------------- #
# A line that is nothing but a parenthetical: a subtitle, or an aside.
_WHOLE_PARENTHETICAL = re.compile(r"^[(\[][^)\]]{3,120}[)\]][.!]?$")
# Deixis to the page. A listener has no page, so a line whose job is to point at
# one has no job — but only the *pointing* lines, which is what the model sorts
# out from the lines that merely mention a diagram while explaining it.
_VISUAL_REFERENCE = re.compile(
    r"\b(diagram|figure|fig\.|picture|illustration|screenshot|"
    r"see (the )?(above|below|next|previous|following|figure|diagram|table)|"
    r"shown (above|below|here)|as shown|refer to|"
    r"(above|below|left|right) side|on the (left|right))\b",
    re.I,
)
# An emoji the author uses to flag a remark — "📌 Diagram important", "⚠ these
# are not part of the hierarchy".
#
# A named few, not a range. Sweeping the whole emoji and dingbat block caught
# "❑", "❖" and "✔", which these documents use as *bullets*: "❑Release resource"
# became a candidate and was judged reader-only, losing a step of a procedure.
# A bullet glyph introduces content by definition, so it must never be read as
# an editorial mark.
_FLAGGED = re.compile("^[📌👉⚠❗❕📝🔔ℹ✅🚩🔴]\\s*\\S")


def candidates(text: str) -> list[Candidate]:
    """Lines worth asking about. Proposes generously; decides nothing."""
    if not text:
        return []

    out: list[Candidate] = []
    seen: set[str] = set()
    # Judge the lines narration will actually see. `strip_markdown_for_speech`
    # closes the page's wraps before dropping anything, so keying on the raw
    # stored lines would produce keys that never match what it looks up.
    lines = [line for line in unwrap_wrapped_lines(text).split("\n") if line.strip()]

    for index, raw in enumerate(lines):
        line = raw.strip()
        # Structure that is already handled, or already spoken correctly.
        if line.startswith("|") or _is_table_ish(line):
            continue

        bare = _bare(line)
        if not bare or len(bare) > _MAX_CANDIDATE_CHARS:
            continue

        if not (
            _WHOLE_PARENTHETICAL.match(bare)
            or _points_at_the_page(bare)
            or _FLAGGED.match(line)
        ):
            continue

        key = normalise(line)
        if key in seen:
            continue
        seen.add(key)

        following = lines[index + 1].strip() if index + 1 < len(lines) else ""
        out.append(
            Candidate(
                text=bare,
                key=key,
                parent=_bare(lines[index - 1].strip()) if index else "",
                lead=_bare(following)[:80],
                count=1,
            )
        )
        if len(out) >= _MAX_CANDIDATES:
            break

    return out


# Words that only ever point at the page. A line built entirely from these says
# nothing about the subject — "Diagram is IMPORTANT here" names no fact, defines
# no term and finishes no sentence — so removing it cannot cost the listener
# anything. That makes it decidable without asking, which matters: the model
# gave "Diagram Important" and "Diagram important" opposite verdicts, and a rule
# that cannot see capitals cannot be inconsistent about them.
_POINTING_WORDS = {
    "a", "above", "an", "are", "as", "below", "diagram", "diagrams", "essential",
    "figure", "figures", "for", "helpful", "here", "illustration", "image",
    "important", "in", "is", "note", "of", "on", "picture", "refer", "right",
    "see", "shown", "the", "this", "tip", "to", "useful", "very", "with",
}
_WORD = re.compile(r"[a-z]+")


def _is_pure_pointer(text: str) -> bool:
    """Whether the line is nothing but a direction to look at the page."""
    words = _WORD.findall(text.casefold())
    return bool(words) and all(word in _POINTING_WORDS for word in words)


# How far into a document a subtitle can still be sitting. Past this it is body
# text that happens to be parenthesised.
_TITLE_ZONE = 4


def subtitle_keys(text: str) -> set[str]:
    """Parenthesised lines sitting directly under the document's title.

    "(Operating System – Finals Preparation)", "(Simplified & Exam-Friendly
    Notes)" — a subtitle, told apart by *where it is* rather than by what it
    says. Position settles what the model could not: asked to judge the words
    alone it kept these, reading them as naming the subject, while skipping a
    near-identical "(Simplified & Exam-Friendly Notes)" elsewhere. A line's
    place on the page is not a matter of opinion.

    Deliberately narrow. Only the opening lines qualify, and only immediately
    below a heading, so a parenthetical in the body — where the content lives —
    is never in scope.
    """
    lines = [line for line in unwrap_wrapped_lines(text).split("\n") if line.strip()]
    out: set[str] = set()
    for index, raw in enumerate(lines[:_TITLE_ZONE]):
        if index == 0:
            continue                                  # that line IS the title
        if not _WHOLE_PARENTHETICAL.match(_bare(raw.strip())):
            continue
        if not lines[index - 1].lstrip().startswith("#"):
            continue                                  # not sitting under a title
        out.add(normalise(raw.strip()))
    return out


def lines_to_skip(text: str, tier: Tier) -> set[str]:
    """Normalised text of the lines narration should leave unsaid.

    A floor and a judgement. Lines made only of pointing words are dropped
    outright — deterministic, identical every run, and incapable of losing
    content. Everything else is put to the model, which is right about the clear
    cases and wobbles at the margin, so it is asked in the conservative
    direction: it can only ever *add* to what the floor already found.
    """
    shortlist = candidates(text)
    if not shortlist:
        return set()

    subtitles = subtitle_keys(text)
    certain = {c.key for c in shortlist if _is_pure_pointer(c.text) or c.key in subtitles}
    remaining = [c for c in shortlist if c.key not in certain]
    if not remaining:
        return certain

    model = model_for(tier)
    if model is None:
        return certain   # no model: the floor still stands

    try:
        ollama_client.require_ready(model)   # never downloads
        return certain | _judged(remaining, model)
    except Exception:  # noqa: BLE001 - narration must never depend on the model
        logger.info("Reader-only judgement unavailable; keeping every line.", exc_info=True)
        return certain


# --------------------------------------------------------------------------- #
# Asking
# --------------------------------------------------------------------------- #
PROMPT = """This document is about to be read aloud to someone who cannot see \
the page.

Below are lines from it. For each, decide whether the listener would lose \
anything if it were left unsaid.

SKIP it only if its ENTIRE job is to direct a reader's eye, so that a listener \
loses nothing at all. Those lines say nothing about the subject itself:
  "(Finals Preparation)"        - a subtitle
  "(Diagram is IMPORTANT here)" - a note to the reader
  "See the figure above"        - a pointer to something visual
  "These are complete notes, perfect for exams" - about the document, not its topic

KEEP everything that says something about the subject, even in brackets, and \
even while mentioning a diagram. All of these are content:
  "(Each EMV = Probability x Impact)"   - a formula
  "(Selects all <p> inside <div>)"      - explains what something does
  "(high/medium/low)"                   - a scale
  "(amount, timing, etc.)"              - continues the sentence above
  "a diagram showing a decision"        - explains what a thing IS

Decide with one test. After removing the line, has the listener lost a fact, a \
definition, a formula, an example, or half a sentence?
  - Lost something about the subject  -> KEEP
  - Lost only a direction to look at the page, or a remark about the notes \
themselves -> SKIP

Two lines that look alike must get the same answer.

{items}

Reply with one line per item, exactly: <number>. KEEP or <number>. SKIP
No other text."""


def _judged(shortlist: list[Candidate], model: str) -> set[str]:
    items = "\n".join(
        f'{index}. "{c.text}"'
        + (f'   (the line after it reads: "{c.lead}")' if c.lead else "")
        for index, c in enumerate(shortlist, start=1)
    )
    reply = ollama_client.generate_text(model, PROMPT.format(items=items), temperature=0.0)

    verdicts = parse_verdicts(reply, len(shortlist))
    if not verdicts:
        raise ValueError("The model returned no usable verdicts.")

    return {
        candidate.key
        for index, candidate in enumerate(shortlist, start=1)
        if verdicts.get(index) == "SKIP"
    }


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
_MARKUP = re.compile(r"^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)")
_EMPHASIS = re.compile(r"\*{1,3}|_{1,3}|`")


_TRAILING_ASIDE = re.compile(r"\s*[(\[][^)\]]{0,60}[)\]][.!]?$")
# A sentence left over after the aside is removed. Shorter than this and the
# line was mostly the aside.
_STANDS_ALONE_CHARS = 25


def _points_at_the_page(bare: str) -> bool:
    """Whether pointing at the page is this line's *job*, not an aside on it.

    "Similar to paging system with swapping (diagram on right)" tells the
    listener something and then gestures at a picture. Dropping the whole line
    to be rid of the gesture throws away the sentence, which is how a real
    statement was lost. So a line that still says something once its trailing
    bracket is removed is content, and never offered.
    """
    if not _VISUAL_REFERENCE.search(bare):
        return False
    without_aside = _TRAILING_ASIDE.sub("", bare).strip()
    if without_aside == bare:
        return True   # the reference is in the body of the line, not an aside
    return len(without_aside) < _STANDS_ALONE_CHARS


def _bare(line: str) -> str:
    """The line's words, without the Markdown that decorates them."""
    return _EMPHASIS.sub("", _MARKUP.sub("", line)).strip()


def _is_table_ish(line: str) -> bool:
    return line.count("|") >= 2
