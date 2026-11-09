"""Tests for phonetic lexicon & spoken normalization (speech_text.py)."""

from __future__ import annotations

from app.services.audio.speech_text import (
    DEFAULT_PHONETIC_LEXICON,
    apply_phonetic_lexicon,
    strip_markdown_for_speech,
)


def test_technical_acronym_substitutions():
    sample = "The SQL database stores OAuth tokens, JSON payloads, and UUID identifiers for the REST API."
    spoken = apply_phonetic_lexicon(sample)
    assert "sequel" in spoken
    assert "O-Auth" in spoken
    assert "jay-son" in spoken
    assert "U U I D" in spoken
    assert "A P I" in spoken


def test_latex_and_gui_substitutions():
    sample = "Documents written in LaTeX can be viewed in the desktop GUI."
    spoken = apply_phonetic_lexicon(sample)
    assert "lay-tech" in spoken
    assert "gooey" in spoken


def test_mathematical_complexity_notations():
    cases = [
        ("Complexity is O(1) in the best case.", "big O of 1"),
        ("Worst case time is O(N^2).", "big O of N squared"),
        ("Merge sort runs in O(N log N) time.", "big O of N log N"),
        ("Binary search runs in O(log N) steps.", "big O of log N"),
        ("Linear scans take O(N) operations.", "big O of N"),
    ]
    for raw, expected in cases:
        result = apply_phonetic_lexicon(raw)
        assert expected in result, f"Expected '{expected}' in '{result}'"


def test_reading_abbreviations():
    sample = "We support multiple formats, e.g., PDF and PPTX, i.e., slides, etc."
    spoken = apply_phonetic_lexicon(sample)
    assert "for example" in spoken
    assert "that is" in spoken
    assert "etcetera" in spoken


def test_custom_user_lexicon_overrides():
    custom = {
        "VoxMind": "vox-mynd",
        "NLP": "neuro-linguistic processing",
    }
    sample = "VoxMind accelerates document NLP research."
    spoken = apply_phonetic_lexicon(sample, custom_lexicon=custom)
    assert "vox-mynd" in spoken
    assert "neuro-linguistic processing" in spoken


def test_strip_markdown_with_lexicon_flag():
    md = "## Database\n- Use **PostgreSQL** with *JSON* support for O(1) lookups."
    spoken = strip_markdown_for_speech(md, apply_lexicon=True)
    assert "postgres Q L" in spoken
    assert "jay-son" in spoken
    assert "big O of 1" in spoken
    # Verify markdown symbols are stripped
    assert "**" not in spoken
    assert "##" not in spoken
