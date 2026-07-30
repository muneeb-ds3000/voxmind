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
