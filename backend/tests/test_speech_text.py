"""Tests for the Markdown-to-speech sanitizer (``audio/speech_text.py``).

The bug this prevents: the model is asked for Markdown structure so the screen can
show headings and bullets, and the TTS engine then read the punctuation out loud
("asterisk asterisk Renewable Energy"). Display keeps the Markdown; speech does
not.
"""

from __future__ import annotations

import pytest

from app.services.audio.speech_text import strip_markdown_for_speech as strip


# --------------------------------------------------------------------------- #
# The reported bug
# --------------------------------------------------------------------------- #
def test_no_markdown_symbols_survive():
    """Not one formatting character may reach the voice."""
    out = strip(
        "## **Renewable** Energy\n\n"
        "- *Consistent* winds\n"
        "- Tidal movement is `predictable`\n\n"
        "1. First point\n"
        "2. Second point\n\n"
        "See [the appendix](https://example.com/a) for __more__.\n\n"
        "---\n"
        "> A quoted remark.\n"
    )
    for symbol in ("*", "_", "#", "`", "](", ">"):
        assert symbol not in out, f"{symbol!r} would be read aloud: {out!r}"


def test_emphasis_keeps_its_words():
    assert strip("This is **very** important") == "This is very important"
    assert strip("This is *very* important") == "This is very important"
    assert strip("This is ***very*** important") == "This is very important"
    assert strip("This is __very__ important") == "This is very important"


def test_unbalanced_emphasis_is_still_cleaned():
    """LLM output frequently leaves a stray marker; it must not be spoken."""
    assert "*" not in strip("A **bold start that never closes")


# --------------------------------------------------------------------------- #
# Structure becomes pauses, not symbols
# --------------------------------------------------------------------------- #
def test_heading_gains_sentence_punctuation_so_the_voice_pauses():
    assert strip("## Wind Power\nTurbines spin.") == "Wind Power.\nTurbines spin."


def test_heading_that_already_ends_in_punctuation_is_left_alone():
    assert strip("## Why bother?") == "Why bother?"


def test_bullets_and_numbers_lose_their_markers_but_keep_the_text():
    assert strip("- alpha\n- beta") == "alpha\nbeta"
    assert strip("1. alpha\n2. beta") == "alpha\nbeta"


def test_paragraph_breaks_are_preserved():
    """Blank lines are the only pause a voice actually hears."""
    assert strip("One.\n\nTwo.") == "One.\n\nTwo."


def test_link_keeps_the_label_and_drops_the_url():
    assert strip("Read [the report](http://x.test/a.pdf) now") == "Read the report now"


def test_table_becomes_speakable_text():
    out = strip("| Tier | RAM |\n|------|-----|\n| A | 16 GB |")
    assert "|" not in out and "---" not in out
    assert "16 GB" in out


# --------------------------------------------------------------------------- #
# Redundant section labels
#
# Academic notes template every section: "1. Risk Event" then "Definition /
# Concept" then the definition. Read aloud, the middle line is dead air between
# the section's name and its content — thirteen times over in one document.
# --------------------------------------------------------------------------- #
NOTES = (
    "## 1. Risk Event\n"
    "## Definition / Concept\n"
    "A risk event is a discrete occurrence that may affect the project.\n\n"
    "## Key Points\n"
    "- It can swing either way.\n\n"
    "## 2. Project Risk Management\n"
    "## Definition / Concept\n"
    "Project Risk Management is a systematic process.\n\n"
    "## 3. Types of Risk\n"
    "## Definition / Concept\n"
    "Risks fall into two broad camps.\n"
)


def test_a_repeated_label_under_a_heading_is_not_spoken():
    assert "Definition" not in strip(NOTES)


def test_the_heading_above_it_still_is():
    """The section's own name is the thing the listener actually needs."""
    out = strip(NOTES)
    assert "Risk Event." in out
    assert "Project Risk Management." in out


def test_a_repeated_label_that_follows_content_is_kept():
    """"Key Points" sits after prose — it is the only cue the list has begun."""
    assert "Key Points." in strip(NOTES)


def test_a_unique_heading_under_a_heading_is_kept():
    """Stacking alone is not enough, or a chapter title under a number vanishes."""
    out = strip("## Chapter 3\n## The Journey Begins\nHe set out at dawn.\n")
    assert "Chapter 3." in out
    assert "The Journey Begins." in out


def test_a_blank_line_does_not_break_the_stack():
    """`## A` and `## B` are adjacent whether or not a blank line separates them."""
    text = (
        "## Section One\n\n## Summary\nBody.\n\n"
        "## Section Two\n\n## Summary\nMore.\n\n"
        "## Section Three\n\n## Summary\nMore still.\n"
    )
    assert "Summary" not in strip(text)


def test_a_heading_that_repeats_only_twice_is_left_alone():
    """The regression four real documents exposed.

    A template is applied to most sections and turns up many times; a content
    heading that repeats does so twice, by coincidence — "Step 1", "1. Hygiene
    Factors", "Technical Capability". At a threshold of two those were dropped
    in the one place they happened to be stacked and kept in the other, which
    is the same heading formatted two ways in one document.
    """
    text = (
        "## Estimating Effort\n"
        "## Step 1\n"
        "Count the inputs.\n\n"
        "## Step 1\n"
        "Count them again next quarter.\n"
    )
    assert strip(text).count("Step 1.") == 2


def test_a_label_used_across_most_sections_is_still_dropped():
    """The counterpart — raising the bar must not stop it doing its job."""
    text = "".join(
        f"## Section {n}\n## Definition\nThe body of section {n}.\n\n" for n in range(1, 5)
    )
    assert "Definition" not in strip(text)


def test_the_rule_can_be_turned_off():
    out = strip(NOTES, skip_redundant_headings=False)
    assert "Definition / Concept." in out


def test_nothing_is_dropped_from_a_document_with_no_repeated_labels():
    text = "## Alpha\n## Beta\nBody text here.\n\n## Gamma\nMore body text.\n"
    out = strip(text)
    for heading in ("Alpha.", "Beta.", "Gamma."):
        assert heading in out


def test_the_document_text_itself_is_never_lost():
    """Only headings are ever removed — never a word of content."""
    out = strip(NOTES)
    assert "A risk event is a discrete occurrence" in out
    assert "Project Risk Management is a systematic process" in out


# --------------------------------------------------------------------------- #
# Bullet glyphs — a PDF writes "•", and it was reaching the voice
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize("glyph", ["•", "●", "▪", "‣", "◦"])
def test_pdf_bullet_glyphs_do_not_reach_the_voice(glyph):
    out = strip(f"{glyph}  Wind power is reliable offshore.")
    assert glyph not in out
    assert "Wind power is reliable offshore." in out


# --------------------------------------------------------------------------- #
# Line wraps that land on a number
#
# A PDF wraps where the column ends, which is as likely to be mid-number as
# mid-word. The voice then stops dead and reads the digits as their own thought.
# --------------------------------------------------------------------------- #
def test_a_wrap_before_a_bare_number_is_closed():
    out = strip("It is explained in this file at page\n8")
    assert "at page 8" in out


def test_a_wrap_inside_a_range_is_closed():
    out = strip("PMBOK numbers the processes 11.1 to\n11.6. Each feeds the next.")
    assert "11.1 to 11.6." in out


def test_a_page_number_after_a_finished_sentence_is_not_swallowed():
    """The guard that keeps the rule safe: a full stop ends the line, full stop."""
    out = strip("The team continued through the quarter.\n12\nA new section begins.")
    assert "quarter. 12" not in out


def test_a_numbered_list_item_is_never_merged_into_the_line_above():
    out = strip("These are the steps we follow\n1. Count the inputs\n2. Weight them")
    assert "follow 1." not in out
    assert "Count the inputs" in out and "Weight them" in out


# --------------------------------------------------------------------------- #
# Edge cases — never raise
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize("value", [None, "", "   ", "\n\n"])
def test_empty_input_gives_empty_output(value):
    assert strip(value) == ""


def test_plain_prose_is_unchanged():
    text = "Coastal regions are good places for wind power. Tides are predictable."
    assert strip(text) == text


def test_hyphenated_words_and_minus_signs_survive():
    """The bullet rule is line-anchored, so mid-sentence hyphens are safe."""
    assert strip("A well-known audio-based system") == "A well-known audio-based system"


# --------------------------------------------------------------------------- #
# Code — announced, not spelled out
#
# "</head>" read aloud is "less than slash head greater than": four words of
# punctuation carrying nothing, and a ten-line example is forty of them.
# --------------------------------------------------------------------------- #
HTML_EXAMPLE = (
    "Simple HTML Page:\n"
    "<!DOCTYPE html>\n"
    "<html>\n"
    "<head>\n"
    "<title>My Page</title>\n"
    "</head>\n"
    "<body>\n"
    "<p>This is a paragraph.</p>\n"
    "</body>\n"
    "</html>\n"
    "HTML Elements follow.\n"
)


def test_a_block_of_markup_becomes_one_spoken_cue():
    out = strip(HTML_EXAMPLE)
    assert "Code example." in out
    assert "head" not in out.replace("Code example.", "")
    assert "Simple HTML Page:" in out and "HTML Elements follow." in out


def test_a_line_inside_the_block_is_not_left_behind():
    """It carries words, so judged alone it escaped and was read as "pHellop"."""
    out = strip(HTML_EXAMPLE)
    assert "This is a paragraph" not in out
    assert out.count("Code example.") == 1, out


@pytest.mark.parametrize(
    ("line", "spoken"),
    [
        ("<div> = Box/container", "div = Box/container"),
        ("<ul>, <ol>, <li> = Lists", "ul, ol, li = Lists"),
        ("<h1> to <h6> = Headings", "h1 to h6 = Headings"),
    ],
)
def test_a_tag_named_in_a_sentence_keeps_its_words(line, spoken):
    """A glossary entry is the lesson; only the brackets are unspeakable."""
    assert strip(line) == spoken


@pytest.mark.parametrize(
    "formula",
    [
        "Score = 0.9 x 0.1 = 0.09.",
        "Effort (E) = a x (KLOC)^b",
        "a = 2.4, b = 1.05",
        "P(Alt 1) + P(Alt 2) = 0.25 + 0.30",
    ],
)
def test_a_formula_is_never_mistaken_for_code(formula):
    """As punctuation-dense as any tag, and the substance of the lecture.

    Detection is by tag and brace, never by density, so the two cannot share a
    rule.
    """
    assert strip(formula) == formula


def test_a_css_block_is_announced_too():
    css = "#column1 {\n  float: left;\n  width: 200px;\n}\n"
    assert strip(css) == "Code example."


@pytest.mark.parametrize(
    ("line", "spoken"),
    [
        # The rich editor stores what Markdown requires, so the same glossary
        # entry comes back escaped. It has to be heard the same either way.
        ("\\<div> = Box/container", "div = Box/container"),
        ("\\<ul>, \\<ol>, \\<li> = Lists", "ul, ol, li = Lists"),
    ],
)
def test_an_escaped_tag_is_heard_the_same_as_a_bare_one(line, spoken):
    """A backslash is Markdown's notation and was being read out loud.

    Worse than the stray word: an escaped tag is not recognised as a tag at all,
    so the block it opens was spelled out instead of announced as code.
    """
    assert strip(line) == spoken


def test_an_escaped_marker_does_not_become_the_word_backslash():
    assert "\\" not in strip("Literally \\*\\*Example:\\*\\* here.")


def test_an_escaped_block_of_markup_is_still_announced():
    assert strip('\\<div class="jumbotron">\n  \\<h1>Welcome!\\</h1>\n\\</div>') == "Code example."


def test_a_comment_to_the_reader_is_not_spoken():
    assert "Normal text" not in strip("<div> = Box  <!-- Normal text -->")


def test_sub_sentence_phrase_muting():
    text = "Python is a high-level, general-purpose (created in 1991) programming language."
    res = strip(text, skip_phrases={"created in 1991"})
    assert "created in 1991" not in res
    assert "()" not in res
    assert res == "Python is a high-level, general-purpose programming language."


def test_sub_sentence_phrase_muting_cleans_commas_and_spacing():
    text = "The system supports multiple formats, including docx, pdf, and pptx, for study."
    res = strip(text, skip_phrases={"including docx, pdf, and pptx"})
    assert "docx" not in res
    assert ",," not in res
    assert res == "The system supports multiple formats, for study."


def test_strip_cleans_soft_hyphens_joiners_and_dot_leaders_but_keeps_ellipsis():
    raw = (
        "expla\u00ad\nnation of\u00a0Mr.\u2060\u2014\u2060Samsa...\n"
        "Chapter 1 . . . . . . . . . . 1\n"
    )
    out = strip(raw)
    assert "explanation" in out
    assert "\u00ad" not in out
    assert "\u2060" not in out
    assert "\u00a0" not in out
    assert "..." in out
    assert ". . . ." not in out

