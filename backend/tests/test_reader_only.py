"""Tests for dropping lines that serve a reader rather than a listener.

The hard part is not finding the apparatus, it is not taking content with it.
Measured on the test corpus, a rule sharp enough to catch "(Diagram is IMPORTANT
here)" also catches "(Each EMV = Probability x Impact)" and "(Selects all <p>
inside <div>)" — so most of what follows pins down what must NOT be removed.
"""

from __future__ import annotations

import pytest

from app.core.tiers.tier import Tier
from app.services.audio import reader_only
from app.services.models import ollama_client
from app.services.models.errors import ModelUnavailableError

# conftest neutralises `lines_to_skip` for the whole suite so nothing reaches a
# live model by accident. These tests are about that function, so they hold the
# real one, captured at import before any fixture patches the module.
JUDGE = reader_only.lines_to_skip


@pytest.fixture
def model_says(monkeypatch):
    """Run the judged path with a scripted reply instead of a real model."""
    monkeypatch.setattr(ollama_client, "require_ready", lambda model, host=None: None)

    def _reply(text: str):
        monkeypatch.setattr(
            ollama_client,
            "generate_text",
            lambda model, prompt, host=None, temperature=None: text,
        )

    return _reply


# --------------------------------------------------------------------------- #
# The deterministic floor — no model involved, and it cannot lose content
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize(
    "line",
    [
        "(Diagram is IMPORTANT here)",
        "DIAGRAM IMPORTANT HERE",
        "Diagram Important",
        "Diagram important:",          # the model gave these two opposite
        "Diagram Important",           # verdicts; a rule cannot
        "DIAGRAM IS VERY IMPORTANT HERE",
        "(Diagram IMPORTANT)",
    ],
)
def test_a_line_of_nothing_but_pointing_words_is_dropped_without_asking(line, monkeypatch):
    def _never(model, host=None):  # pragma: no cover - the point is it is not called
        raise AssertionError("a pure pointer needs no model")

    monkeypatch.setattr(ollama_client, "require_ready", _never)
    assert JUDGE(f"{line}\nMemory is a resource of the system.\n", Tier.A)


@pytest.mark.parametrize(
    "line",
    [
        "(Each EMV = Probability x Impact; sum them up)",
        "(Selects all <p> inside <div>)",
        "Diagram Important: Testing strategy flow",
        "a diagram showing a decision under consideration",
    ],
)
def test_the_floor_never_touches_a_line_that_says_something(line):
    assert not reader_only._is_pure_pointer(line)


# --------------------------------------------------------------------------- #
# Subtitles — settled by position, which is not a matter of opinion
# --------------------------------------------------------------------------- #
TITLED = (
    "# MEMORY MANAGEMENT - SIMPLIFIED THEORY NOTES\n"
    "(Operating System - Finals Preparation)\n\n"
    "## 1. Introduction\n"
    "Memory is one of the most important resources.\n"
    "The scale used is (high/medium/low) throughout.\n"
)


def test_a_parenthetical_under_the_title_is_dropped_without_asking(monkeypatch):
    def _never(model, host=None):  # pragma: no cover
        raise AssertionError("position decides this, not a model")

    monkeypatch.setattr(ollama_client, "require_ready", _never)
    assert reader_only.normalise("(Operating System - Finals Preparation)") in JUDGE(
        TITLED, Tier.A
    )


def test_a_parenthetical_in_the_body_is_never_a_subtitle():
    """"(high/medium/low)" is a scale, and it lives where the content is."""
    keys = reader_only.subtitle_keys(TITLED)
    assert not any("high/medium/low" in k for k in keys)


def test_a_parenthetical_not_under_a_heading_is_not_a_subtitle():
    text = "Some opening prose about memory.\n(amount, timing, etc.)\nMore prose.\n"
    assert reader_only.subtitle_keys(text) == set()


# --------------------------------------------------------------------------- #
# What is even asked about
# --------------------------------------------------------------------------- #
def test_a_statement_with_a_trailing_aside_is_left_alone():
    """"Similar to paging with swapping (diagram on right)" is a statement.

    Dropping the whole line to be rid of the gesture lost the sentence with it.
    """
    text = "Similar to a paging system with swapping (diagram on right)\nMore prose.\n"
    assert reader_only.candidates(text) == []


@pytest.mark.parametrize("bullet", ["❑", "❖", "✔"])
def test_a_bullet_glyph_is_not_an_editorial_flag(bullet):
    """"❑Release resource" is a step in a procedure, and it was being dropped."""
    assert reader_only.candidates(f"{bullet}Release resource\n") == []


@pytest.mark.parametrize("flag", ["\U0001F4CC", "⚠", "✅"])
def test_an_editorial_emoji_is_asked_about(flag):
    assert reader_only.candidates(f"{flag} Diagram important for exams\n")


def test_a_long_line_is_content_whatever_it_mentions():
    long_line = "The diagram " + "explains this behaviour in detail " * 6
    assert reader_only.candidates(long_line + "\n") == []


def test_table_rows_are_never_candidates():
    assert reader_only.candidates("| Type | Covers a diagram |\n") == []


# --------------------------------------------------------------------------- #
# The model only ever adds to the floor
# --------------------------------------------------------------------------- #
NOTES = "(Simplified & Exam-Friendly Notes)\nMemory is a resource of the system.\n"


def test_the_model_can_drop_a_line_the_floor_cannot(model_says):
    model_says("1. SKIP")
    assert JUDGE(NOTES, Tier.A)


def test_a_kept_verdict_leaves_the_line_in(model_says):
    model_says("1. KEEP")
    assert JUDGE(NOTES, Tier.A) == set()


@pytest.mark.parametrize("reply", ["", "I am not sure", "maybe?"])
def test_an_unusable_reply_keeps_every_line(model_says, reply):
    model_says(reply)
    assert JUDGE(NOTES, Tier.A) == set()


def test_a_missing_model_keeps_every_line(monkeypatch):
    def _missing(model, host=None):
        raise ModelUnavailableError("not installed")

    monkeypatch.setattr(ollama_client, "require_ready", _missing)
    assert JUDGE(NOTES, Tier.A) == set()


def test_the_floor_still_stands_without_a_model(monkeypatch):
    """A failure costs the judged lines, never the certain ones."""
    def _missing(model, host=None):
        raise ModelUnavailableError("not installed")

    monkeypatch.setattr(ollama_client, "require_ready", _missing)
    assert JUDGE("DIAGRAM IMPORTANT HERE\nMemory is a resource.\n", Tier.A)


def test_tier_c_never_asks_but_keeps_the_floor(monkeypatch):
    def _never(model, host=None):  # pragma: no cover
        raise AssertionError("Tier C runs no instruction-following model")

    monkeypatch.setattr(ollama_client, "require_ready", _never)
    assert JUDGE("DIAGRAM IMPORTANT HERE\nMemory is a resource.\n", Tier.C)
    assert JUDGE(NOTES, Tier.C) == set()


def test_a_document_with_nothing_to_ask_about_never_calls_a_model(monkeypatch):
    def _never(model, host=None):  # pragma: no cover
        raise AssertionError("nothing to ask about")

    monkeypatch.setattr(ollama_client, "require_ready", _never)
    assert JUDGE("Memory is a resource of the computer system.\n", Tier.A) == set()
