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
from collections import Counter

from app.services.text_reflow import unwrap_wrapped_lines

# --- structural markers (line-level) --------------------------------------- #
# "## Wind Power" -> "Wind Power." so the voice pauses instead of running the
# heading into the next sentence.
_HEADING = re.compile(r"^[ \t]{0,3}#{1,6}[ \t]+(?P<text>.+?)[ \t]*#*[ \t]*$", re.MULTILINE)
# "- item" / "* item" / "+ item" -> "item"
_BULLET = re.compile(r"^[ \t]*[-*+][ \t]+", re.MULTILINE)
# The glyphs a PDF or Word file uses for a bullet, which Markdown does not.
# Extracted text is full of them, and unlike `-` they were surviving all the way
# into the TTS input — `document_export` has stripped these for its own output
# since tables landed, so speech was the odd one out.
# The private-use characters are Word's Symbol/Wingdings bullets, which have no
# pronunciation at all — they must not survive into anything a voice reads.
_GLYPH_BULLET = re.compile("^[ \t]*[•●▪‣◦·–—-][ \t]*", re.MULTILINE)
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
# Web links & emails that leak into extracted PDF/DOCX text; leave short bare
# brand domains without paths (e.g. "go to infobooks.org") readable aloud.
_TTS_WEB_TLDS = (
    r"com|org|net|edu|gov|io|co|ai|dev|app|info|biz|me|tv|gg|xyz|"
    r"pk|uk|de|fr|es|pt|br|ca|au|in|nl|se|ch|it|jp|kr|cn|eu|ac|mil"
)
_UNSPEAKABLE_PROTOCOL_URL = re.compile(
    r"(?i)\b(?:https?|ftp)://[^\s<>\"')\]]+|(?:mailto|tel):[^\s<>\"')\]]+"
)
_UNSPEAKABLE_WWW_URL = re.compile(
    r"(?i)\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:/[^\s<>\"')\]]*)?"
)
_UNSPEAKABLE_PATH_URL = re.compile(
    rf"(?i)\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:{_TTS_WEB_TLDS})(?::\d{{2,5}})?/[^\s<>\"')\]]*"
)
_UNSPEAKABLE_EMAIL = re.compile(
    r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"
)
# ***x*** / **x** / *x* / ___x___ / __x__ / _x_  -> x
# Longest runs first so "**bold**" isn't left with a stray asterisk.
_EMPHASIS = re.compile(r"(\*{1,3}|_{1,3})(?P<text>.+?)\1", re.DOTALL)
# `code` -> code
_CODE = re.compile(r"`+([^`]*)`+")
# Leftover markers that survived (unbalanced emphasis is common in LLM output).
_STRAY = re.compile(r"[*_`]{1,3}")
# A heading marker that only reaches the start of a line after its list bullet
# is removed — see where this is applied.
_STRAY_HEADING = re.compile(r"^#{1,6}[ \t]+", re.MULTILINE)
# Table pipes: "| a | b |" -> "a   b"
_TABLE_ROW = re.compile(r"^[ \t]*\|(?P<row>.+)\|[ \t]*$", re.MULTILINE)
# A table's separator row ("|---|:--:|") is pure formatting.
_TABLE_SEP = re.compile(r"^[ \t]*\|[ \t:|-]+\|[ \t]*$", re.MULTILINE)

# A backslash before punctuation is Markdown's way of saying "this character is
# itself, not a marker" — `\*` is an asterisk, not the start of emphasis. The
# backslash is notation and was never meant to be heard, but nothing here removed
# it, so a document that says `\*` was read aloud as "backslash asterisk".
#
# Extracted text rarely contains these. Text that has been through the rich
# editor is full of them: the editor stores what Markdown requires, so a lesson
# about HTML comes back with `\<div>` on 595 lines across the test documents. The
# escape is resolved before the inline rules run, so `\*` is an asterisk by the
# time emphasis is stripped and cannot be mistaken for a marker.
_ESCAPE = re.compile(r"\\([!-/:-@\[-`{-~])")

_MULTI_BLANK = re.compile(r"\n{3,}")
_TRAILING_WS = re.compile(r"[ \t]+$", re.MULTILINE)
# Four or more dot-leader dots (never three-dot ellipses `...`).
_DOT_LEADER = re.compile(r"(?:\s*\.\s*){4,}|[ \t]*[\u2024\u2025·…]{2,}[ \t]*")


def strip_markdown_for_speech(
    text: str | None,
    *,
    skip_redundant_headings: bool = True,
    skip_labels: set[str] | None = None,
    skip_lines: set[str] | None = None,
    skip_phrases: set[str] | None = None,
    custom_lexicon: dict[str, str] | None = None,
    apply_lexicon: bool = False,
) -> str:
    """Return ``text`` with Markdown formatting removed, shaped for a TTS engine.

    Structure is preserved as *pauses* (blank lines and sentence-ending
    punctuation) rather than as symbols, because that is all a voice can convey.

    ``skip_redundant_headings`` drops section labels the listener does not need
    — see ``_drop_redundant_headings``. It is the caller's choice because the
    rule is a judgement about listening, not a fact about the text.

    ``skip_labels`` names exactly which of them to drop (normalised heading
    text). A caller with a database and a tier — ``OutputModeController`` — can
    have those judged by the language model, which distinguishes a template
    label from a heading that names something. Passing nothing keeps this
    function pure: it decides by repeat count alone, needing no model, no
    network and no session, which is what every test and every fallback wants.
    """
    if not text:
        return ""

    out = text.replace("\r\n", "\n").replace("\r", "\n")
    out = re.sub(r"(\w)\u00ad[ \t]*\n[ \t]*(\w)", r"\1\2", out)
    out = out.replace("\u00a0", " ")
    for ch in ("\u00ad", "\u2060", "\u200b", "\ufeff"):
        if ch in out:
            out = out.replace(ch, "")

    # Rejoin PDF line-wraps BEFORE markers are stripped, while `- ` and `##`
    # still mark which lines own their own line. Stripping first made two
    # separate bullets look like one wrapped sentence, and they were merged.
    out = unwrap_wrapped_lines(out)
    out = _DOT_LEADER.sub(", ", out)

    # Before every rule below, because all of them read markers. A tag arriving
    # as `\<div>` is not recognised as a tag, so the block it opens is read out
    # character by character instead of being announced as code — and that is
    # the common case, not the rare one: 595 lines across the test documents come
    # back this way once they have been through the rich editor.
    out = _ESCAPE.sub(r"\1", out)

    # While `##` still marks which lines are headings, and before tables are
    # narrated into prose that would hide the line structure this reads.
    if skip_redundant_headings:
        out = _drop_redundant_headings(out, skip_labels)
    # Outside that branch on purpose. `skip_lines` carries passages the reader
    # muted by hand as well as the automatic judgements, and switching off the
    # tidying is not a request to be read the paragraphs you asked to skip.
    out = _drop_reader_only_lines(out, skip_lines)
    out = _drop_muted_phrases(out, skip_phrases)

    # Block structure first, so inline rules see clean line starts.
    out = _FENCE.sub("", out)
    out = _RULE.sub("", out)
    out = _narrate_tables(out)
    # After tables, so a pipe row is already prose and cannot look like markup.
    out = _narrate_code(out)
    out = _HEADING.sub(lambda m: _as_sentence(m.group("text")), out)
    out = _QUOTE.sub("", out)
    out = _BULLET.sub("", out)
    out = _GLYPH_BULLET.sub("", out)
    out = _ORDERED.sub("", out)
    # A hash left at the start of a line once its bullet is gone. Headings are
    # handled above, before the markers that hide them: "- # column1 {" is a
    # list item, not a heading, so the heading rule rightly skips it — and then
    # removing the "- " strands the "#" for the voice to read out.
    out = _STRAY_HEADING.sub("", out)

    # Inline markers.
    out = _LINK.sub(lambda m: m.group("label"), out)
    out = _strip_unspeakable_links(out)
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

    if apply_lexicon:
        out = apply_phonetic_lexicon(out, custom_lexicon=custom_lexicon)

    return out.strip()


# --- redundant section labels ---------------------------------------------- #
# How often a heading's text must appear before it reads as a template label
# rather than as the name of something.
#
# Three, not two, and the difference is not academic. A template is applied to
# most of a document's sections, so it appears many times — "Definition" turns
# up 16 times in one of these files. A content heading that repeats does so
# twice, by coincidence: "Step 1", "1. Hygiene Factors", "Technical Capability",
# "Cost / Price". At a threshold of two, those were dropped in the one place
# they happened to sit under another heading and kept in the other — the same
# heading treated two ways inside one document, which is precisely the
# inconsistency this work exists to remove.
#
# Measured across five documents: three gives no false positives at all, and
# costs only a label spoken twice in a document that used it twice.
_MIN_LABEL_REPEATS = 3


def _strip_unspeakable_links(text: str) -> str:
    """Remove protocols, www URLs, path URLs, and emails while keeping bare brand domains."""
    cleaned_lines: list[str] = []
    for raw_line in text.split("\n"):
        stripped = _UNSPEAKABLE_PROTOCOL_URL.sub("", raw_line)
        stripped = _UNSPEAKABLE_WWW_URL.sub("", stripped)
        stripped = _UNSPEAKABLE_PATH_URL.sub("", stripped)
        stripped = _UNSPEAKABLE_EMAIL.sub("", stripped)
        removed_link = stripped != raw_line

        line = stripped
        if removed_link:
            line = re.sub(r"\(\s*\)|\[\s*\]", "", line)
            line = re.sub(r"[ \t]{2,}", " ", line).strip()
            # Clean dangling intro colons left behind when a trailing URL was removed.
            line = re.sub(r":(?=\s*(?:[.;,]|$))", ".", line)
            line = re.sub(r"\s+([.,;!?])", r"\1", line)

        if not line.strip() or (removed_link and not re.search(r"[A-Za-z0-9]", line)):
            cleaned_lines.append("")
        else:
            cleaned_lines.append(line)
    return "\n".join(cleaned_lines)


def _drop_redundant_headings(text: str, skip_labels: set[str] | None = None) -> str:
    """Remove headings whose parent heading already told the listener where they are.

    Academic notes apply a template to every section: "1. Risk Event" is
    immediately followed by "Definition / Concept", then the definition. On the
    page the label is a useful signpost you skip over with your eyes. Read aloud
    it is dead air, thirteen times over, between the section name and its
    content.

    A heading is dropped only when BOTH hold:

    * it is **stacked** — the previous non-blank line is itself a heading, so
      the scene is already set and this line adds no location; and
    * its text **repeats** in the document, marking it as a label the author
      reuses rather than the name of a particular thing.

    Both, because either alone removes content the listener wants. Stacking
    alone deletes "1. Risk Event" (it sits under the document title) and "Rule
    1: The basic logic of probability". Repetition alone deletes "Key Points",
    which stands above a bullet list after a paragraph of prose and is the only
    cue that the prose has ended.

    The test is per *occurrence*, not per heading text — the same words can be
    redundant in one place and load-bearing in another, and that distinction is
    positional. Nothing here touches the stored text; this shapes speech only.

    ``skip_labels`` replaces the repeat-count test with an explicit set, so a
    caller that had the shortlist judged by the model (``heading_labels``) can
    say which ones to drop. The stacking test still applies either way: it is
    positional, and only this function has the positions.
    """
    lines = text.split("\n")

    repeats: Counter[str] = Counter()
    for line in lines:
        heading = _HEADING.match(line)
        if heading:
            repeats[_label_key(heading.group("text"))] += 1

    def is_label(key: str) -> bool:
        if skip_labels is not None:
            return key in skip_labels
        return repeats[key] >= _MIN_LABEL_REPEATS

    out: list[str] = []
    previous_was_heading = False
    for line in lines:
        heading = _HEADING.match(line)
        if heading:
            key = _label_key(heading.group("text"))
            if previous_was_heading and is_label(key):
                continue
            previous_was_heading = True
            out.append(line)
            continue
        # Blank lines do not break the stack: `## A` and `## B` are adjacent
        # headings whether or not the document put a blank line between them.
        if line.strip():
            previous_was_heading = False
        out.append(line)

    return "\n".join(out)


def _drop_muted_phrases(text: str, skip_phrases: set[str] | None) -> str:
    """Remove sub-sentence phrases the reader asked not to hear."""
    if not skip_phrases:
        return text

    sorted_phrases = sorted(skip_phrases, key=len, reverse=True)
    out = text

    for phrase in sorted_phrases:
        cleaned = phrase.strip()
        if not cleaned:
            continue
        words = cleaned.split()
        if not words:
            continue
        leading_b = r"\b" if re.match(r"^\w", words[0]) else ""
        trailing_b = r"\b" if re.match(r"\w$", words[-1]) else ""
        pattern = leading_b + r"\s+".join(re.escape(w) for w in words) + trailing_b
        out = re.sub(pattern, "", out, flags=re.IGNORECASE)

    # Clean up empty parentheticals, brackets, and orphaned punctuation left by redactions
    out = re.sub(r"\(\s*\)", "", out)
    out = re.sub(r"\[\s*\]", "", out)
    out = re.sub(r"\{\s*\}", "", out)
    out = re.sub(r"[ \t]+([,.;:!?])", r"\1", out)
    out = re.sub(r",\s*,+", ",", out)
    out = re.sub(r"[ \t]{2,}", " ", out)

    return out


def _drop_reader_only_lines(text: str, skip_lines: set[str] | None) -> str:
    """Remove whole lines the caller judged to be for a reader, not a listener.

    A subtitle, an editorial aside, a pointer to a figure. Which lines those are
    is not decidable from their shape — see ``reader_only`` — so the decision
    arrives already made and this only applies it.

    Matching happens here, before the Markdown is stripped, because that is when
    the line still looks like the one that was judged.
    """
    if not skip_lines:
        return text
    kept = [line for line in text.split("\n") if _label_key(line) not in skip_lines]
    return "\n".join(kept)


def _label_key(text: str) -> str:
    """Compare heading texts by their words, ignoring case and spacing."""
    return " ".join(text.split()).casefold()


# --- code --------------------------------------------------------------- #
# A tag, a closing tag, a doctype: "<p>", "</head>", "<!DOCTYPE html>".
_TAG = re.compile(r"<[/!]?[a-zA-Z][^>]*>")
# An HTML comment, which is not spoken text either.
_HTML_COMMENT = re.compile(r"<!--.*?-->")
# A CSS declaration or block: "float: left;", "{", "}".
_CSS = re.compile(r"[{}]|^\s*[-a-zA-Z]+\s*:\s*[^;]+;\s*$")

# Below this share of the line surviving once tags and comments are removed,
# the line is markup rather than a sentence that mentions markup.
_MARKUP_REMAINDER = 0.4
# One line of markup inside prose is a reference; two in a row is an example.
_MIN_CODE_RUN = 2

_CODE_CUE = "Code example."


def _is_markup(line: str) -> bool:
    """Whether the line is markup rather than prose that mentions it."""
    stripped = line.strip()
    if not stripped:
        return False
    if _CSS.search(stripped):
        return True
    if not _TAG.search(stripped):
        return False
    remainder = _HTML_COMMENT.sub("", _TAG.sub("", stripped)).strip()
    return len(remainder) < len(stripped) * _MARKUP_REMAINDER


def _narrate_code(text: str) -> str:
    """Announce blocks of markup instead of spelling them out.

    "</head>" read aloud is "less than slash head greater than" — four words of
    punctuation carrying nothing. A ten-line HTML example is forty such words,
    and a listener cannot reconstruct the code from them anyway. So a run of
    markup becomes one spoken cue: they learn there was an example and move on.

    Two things are deliberately NOT swept up by this:

    * **Formulas.** "Score = 0.9 x 0.1 = 0.09" and "Effort (E) = a x (KLOC)^b"
      are as punctuation-dense as any tag, and they are the substance of a
      lecture on estimation. Detection is by tag and brace, never by density,
      precisely so the two do not share a rule.
    * **A single tag inside a sentence.** "<div> = Box/container" is a glossary
      entry; a whole page of them is the lesson. Those keep their words and
      lose only the angle brackets, so the voice says "div = Box/container".
    """
    lines = text.split("\n")
    flags = [_is_markup(line) for line in lines]

    # A line penned in by markup on both sides belongs to the block, whatever
    # its own ratio says. "<p>This is a paragraph.</p>" carries enough words to
    # look like prose on its own, and judging it alone split the example in two
    # and left the middle line spoken as "pThis is a paragraph.p".
    for index in range(1, len(flags) - 1):
        if not flags[index] and flags[index - 1] and flags[index + 1]:
            if lines[index].strip() and _TAG.search(lines[index]):
                flags[index] = True

    out: list[str] = []
    index = 0
    while index < len(lines):
        if not flags[index]:
            out.append(_as_prose(lines[index]))
            index += 1
            continue

        run = index
        while run < len(lines) and flags[run]:
            run += 1
        if run - index >= _MIN_CODE_RUN:
            out.append(_CODE_CUE)
        else:
            out.append(_as_prose(lines[index]))
        index = run

    return "\n".join(out)


def _as_prose(line: str) -> str:
    """A line that mentions markup, said the way a person would read it.

    A tag standing on its own becomes its name — "<div> = Box" reads "div =
    Box". A tag wrapping words is removed entirely rather than renamed, because
    "<p>Hello</p>" is not "pHellop". Comments to the reader go: they are notes
    on the code, not part of it.
    """
    out = _HTML_COMMENT.sub("", line)
    out = _STANDALONE_TAG.sub(lambda m: m.group(0).strip("<>/"), out)
    out = _TAG.sub("", out)
    return out.rstrip()


# A tag with whitespace or a line edge on both sides — named, not wrapping.
_STANDALONE_TAG = re.compile(r"(?<![^\s(,])<[/!]?[a-zA-Z][^>]*>(?=$|[\s,.)])")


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


# --------------------------------------------------------------------------- #
# Phonetic Lexicon & Pronunciation Normalization (Impl. Ref. §12.25)
# --------------------------------------------------------------------------- #

DEFAULT_PHONETIC_LEXICON: dict[str, str] = {
    # Technical acronyms and terms
    "SQL": "sequel",
    "MySQL": "my-sequel",
    "PostgreSQL": "postgres Q L",
    "Postgres": "postgres",
    "NoSQL": "no-sequel",
    "LaTeX": "lay-tech",
    "Latex": "lay-tech",
    "GUI": "gooey",
    "GUIs": "gooeys",
    "CLI": "C L I",
    "CLIs": "C L Is",
    "API": "A P I",
    "APIs": "A P Is",
    "UUID": "U U I D",
    "UUIDs": "U U I Ds",
    "GUID": "goo-id",
    "GUIDs": "goo-ids",
    "OAuth": "O-Auth",
    "OAuth2": "O-Auth 2",
    "JSON": "jay-son",
    "JWT": "jot",
    "JWTs": "jots",
    "URL": "U R L",
    "URLs": "U R Ls",
    "URI": "U R I",
    "URIs": "U R Is",
    "HTTP": "H T T P",
    "HTTPS": "H T T P S",
    "SDK": "S D K",
    "SDKs": "S D Ks",
    "HTML": "H T M L",
    "CSS": "C S S",
    "regex": "reg-ex",
    "regexes": "reg-exes",
    "regexp": "reg-ex",
    "stdout": "standard out",
    "stderr": "standard error",
    "stdin": "standard in",
    "repo": "repository",
    "repos": "repositories",
    "UI": "U I",
    "UX": "U X",
    "VM": "virtual machine",
    "VMs": "virtual machines",
    "OS": "operating system",
    "OSs": "operating systems",
    "CPU": "C P U",
    "CPUs": "C P Us",
    "GPU": "G P U",
    "GPUs": "G P Us",
    "RAM": "ram",
    "VRAM": "V-ram",
    "SSD": "S S D",
    "HDD": "hard drive",
    "LAN": "lan",
    "WAN": "wan",
    "IP": "I P",
    "TCP": "T C P",
    "UDP": "U D P",
    "DNS": "D N S",
    "DHCP": "D H C P",
    "SSH": "S S H",
    "FTP": "F T P",
    "LLM": "L L M",
    "LLMs": "L L Ms",
    "AI": "A I",
    "ML": "M L",
    "NLP": "N L P",
    "TTS": "T T S",
    "ASR": "A S R",
    "OCR": "O C R",
    "FYP": "F Y P",
    # Reading abbreviations
    "e.g.": "for example",
    "i.e.": "that is",
    "etc.": "etcetera",
    "vs.": "versus",
    "approx.": "approximately",
    "w/": "with",
    "w/o": "without",
    "dept.": "department",
    "avg.": "average",
}

DEFAULT_MATH_PATTERNS: list[tuple[re.Pattern, str]] = [
    (re.compile(r"\bO\(\s*1\s*\)", re.IGNORECASE), "big O of 1"),
    (re.compile(r"\bO\(\s*N\s*\^\s*2\s*\)", re.IGNORECASE), "big O of N squared"),
    (re.compile(r"\bO\(\s*N\s*(?:\*|x)?\s*log\s*N\s*\)", re.IGNORECASE), "big O of N log N"),
    (re.compile(r"\bO\(\s*log\s*N\s*\)", re.IGNORECASE), "big O of log N"),
    (re.compile(r"\bO\(\s*N\s*\)", re.IGNORECASE), "big O of N"),
    (re.compile(r"(?<=\s)!=(?=\s)"), "is not equal to"),
    (re.compile(r"(?<=\s)>=(?=\s)"), "is greater than or equal to"),
    (re.compile(r"(?<=\s)<=(?=\s)"), "is less than or equal to"),
    (re.compile(r"\be\.g\.,?", re.IGNORECASE), "for example,"),
    (re.compile(r"\bi\.e\.,?", re.IGNORECASE), "that is,"),
    (re.compile(r"\betc\.", re.IGNORECASE), "etcetera"),
    (re.compile(r"\bvs\.", re.IGNORECASE), "versus"),
]


def apply_phonetic_lexicon(text: str, custom_lexicon: dict[str, str] | None = None) -> str:
    """Substitute abbreviations, technical acronyms, and math notation with natural spoken phonetics."""
    if not text:
        return ""

    out = text

    # Apply mathematical and algorithmic notations first
    for pat, rep in DEFAULT_MATH_PATTERNS:
        out = pat.sub(rep, out)

    # Combine default dictionary with custom overrides (custom takes priority)
    combined: dict[str, str] = dict(DEFAULT_PHONETIC_LEXICON)
    if custom_lexicon:
        combined.update(custom_lexicon)

    # Sort keys by descending length so multi-word or longer terms match first
    sorted_terms = sorted(combined.keys(), key=lambda k: -len(k))
    for term in sorted_terms:
        rep = combined[term]
        # Match as whole word if purely alphanumeric, else literal escaped
        if re.match(r"^\w+$", term):
            pattern = re.compile(r"\b" + re.escape(term) + r"\b")
        else:
            pattern = re.compile(re.escape(term))
        out = pattern.sub(rep, out)

    return out
