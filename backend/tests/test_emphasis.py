"""Tests for putting emphasis markers where they will actually emphasise.

Markdown decides whether `**` opens or closes by looking at the characters on
either side of it, and a PDF or a Word file knows nothing of that rule. It marks
a bracket bold because the author did, and the marker lands somewhere it cannot
work — so the asterisks are printed to the reader instead of bolding anything.

Measured across the 46 test documents before this was fixed: 52 markers came out
the other side as literal text, in 5 documents. These pin the two shapes that
produced all of them, and the ordinary cases that must not change.
"""

from __future__ import annotations

import pytest

from app.services.extraction.typography import emphasise

# The frontend, the Word export and the narrator all read this text, and none of
# them will render a marker that Markdown does not consider a marker.
FAILED = "**"


def bold(text: str) -> tuple[str, bool, bool]:
    return (text, True, False)


def plain(text: str) -> tuple[str, bool, bool]:
    return (text, False, False)


def test_a_bracket_before_the_next_word_does_not_strand_the_markers():
    """The shape from the phishing notes, and the commonest of the two.

    A closing `**` preceded by punctuation and followed by a letter cannot
    close, so `**Vishing (Voice Phishing)**Attackers` printed its asterisks.
    """
    out = emphasise([bold("Vishing (Voice Phishing)"), plain("Attackers use phone calls")])

    assert "Vishing (Voice Phishing" in out
    assert ")Attackers use phone calls" in out
    assert out.count(FAILED) == 2  # one opening, one closing, both usable


def test_bold_on_nothing_but_punctuation_drops_the_markers():
    """A CSS lesson with a bold full stop: `selector**.**class`.

    There is no word to embolden, the marker cannot open, and the asterisks
    would be read out. The punctuation stays; the emphasis goes.
    """
    out = emphasise([plain("selector"), bold("."), plain("class")])

    assert out == "selector.class"


def test_a_trailing_dash_moves_outside_the_marker():
    out = emphasise([bold("ACTIVE ATTACKS -"), plain("modification of data")])

    assert out == "**ACTIVE ATTACKS** -modification of data"


@pytest.mark.parametrize(
    ("runs", "expected"),
    [
        # Ordinary bold, nothing to move.
        ([bold("Security Policy"), plain(" - a set of rules")], "**Security Policy** - a set of rules"),
        # Punctuation the emphasis should keep, because a space follows it.
        ([bold("C++"), plain(" is a language")], "**C++** is a language"),
        # A word processor splits one phrase into three runs; they merge first.
        ([bold("step"), bold("-by"), bold("-step")], "**step-by-step**"),
    ],
)
def test_emphasis_that_already_worked_is_left_alone(runs, expected):
    assert emphasise(runs) == expected


def test_no_character_of_the_text_is_lost():
    """Markers may move; the words may not.

    Everything downstream reads this text — the narrator speaks it, the export
    prints it — so a fix for the markup must not spend a character of it.
    """
    runs = [
        plain("selector"),
        bold("."),
        plain("class"),
        bold(":"),
        plain(" pseudo-element and "),
        bold("Vishing (Voice Phishing)"),
        plain("Attackers"),
    ]

    assert emphasise(runs).replace("*", "") == "".join(text for text, _, _ in runs)
