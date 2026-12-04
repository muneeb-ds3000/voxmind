"""Tests for deciding which section labels a listener does not need.

Counting builds a shortlist of headings that are stacked under another and
repeated; the language model says which of those are template labels rather than
names. The interesting cases are the disagreements, and what happens when the
model cannot be reached at all — which is most machines, and must never cost
anyone their audio.
"""

from __future__ import annotations

import pytest

from app.core.tiers.tier import Tier
from app.services.audio import heading_labels
from app.services.models import ollama_client
from app.services.models.errors import ModelUnavailableError

# conftest replaces `labels_to_skip` for the whole suite so no test reaches a
# live model by accident. These tests are about that function, so they hold the
# real one — captured at import, before any fixture patches the module.
JUDGE = heading_labels.labels_to_skip

# Two labels the author templates, and one heading that repeats by coincidence.
NOTES = (
    "## 1. Risk Event\n"
    "## Definition\n"
    "A risk event may affect the project.\n\n"
    "## 2. Risk Management\n"
    "## Definition\n"
    "It is a systematic process.\n\n"
    "## 3. Types of Risk\n"
    "## Definition\n"
    "Risks fall into two camps.\n\n"
    "## Estimating Effort\n"
    "## Step 1\n"
    "Count the inputs.\n\n"
    "## Estimating Cost\n"
    "## Step 1\n"
    "Count them again.\n"
)


@pytest.fixture
def model_available(monkeypatch):
    """Let the judged path run, with a scripted reply instead of a real model."""
    monkeypatch.setattr(ollama_client, "require_ready", lambda model, host=None: None)

    def _reply(text: str):
        monkeypatch.setattr(
            ollama_client,
            "generate_text",
            lambda model, prompt, host=None, temperature=None: text,
        )

    return _reply


# --------------------------------------------------------------------------- #
# The shortlist
# --------------------------------------------------------------------------- #
def test_only_stacked_repeated_headings_are_candidates():
    keys = {c.key for c in heading_labels.candidates(NOTES)}
    assert keys == {"definition", "step 1"}


def test_a_heading_that_stands_above_content_is_not_a_candidate():
    """"Key Points" follows prose — it is announcing the list, not repeating a title."""
    text = (
        "## Section One\nSome prose here.\n## Key Points\n- a\n\n"
        "## Section Two\nMore prose.\n## Key Points\n- b\n"
    )
    assert heading_labels.candidates(text) == []


def test_a_unique_heading_is_not_a_candidate():
    text = "## Chapter 3\n## The Journey Begins\nHe set out at dawn.\n"
    assert heading_labels.candidates(text) == []


def test_one_of_a_numbered_series_is_never_a_candidate():
    """The failure a real document exposed.

    Only "Step 1" sits directly under the "Steps" parent; steps two onward
    follow content, so they are not candidates. Dropping the one that is leaves
    a listener hearing step two, three and four with no step one.
    """
    text = (
        "## Steps\n"
        "## Step 1\n"
        "Count the inputs.\n"
        "## Step 2\n"
        "Weight them.\n"
        "## Step 3\n"
        "Add them up.\n\n"
        "## Steps\n"
        "## Step 1\n"
        "Count again.\n"
    )
    assert [c.key for c in heading_labels.candidates(text)] == []


def test_a_repeated_label_is_not_mistaken_for_a_series():
    """"Definition" ten times over is one heading repeated, not a numbered run."""
    keys = {c.key for c in heading_labels.candidates(NOTES)}
    assert "definition" in keys


def test_a_candidate_carries_the_context_the_model_needs():
    candidate = next(c for c in heading_labels.candidates(NOTES) if c.key == "step 1")
    assert candidate.parent == "Estimating Effort"
    assert candidate.lead == "Count the inputs."
    assert candidate.count == 2


def test_candidates_of_empty_text():
    assert heading_labels.candidates("") == []


# --------------------------------------------------------------------------- #
# Who decides what
#
# "Definition" appears three times — counting is certain. "Step 1" appears
# twice, where counting cannot tell a label from a name, so only that one is put
# to the model.
# --------------------------------------------------------------------------- #
def _only_ambiguous_is(key: str) -> None:
    ambiguous = [c for c in heading_labels.candidates(NOTES) if c.count < 3]
    assert [c.key for c in ambiguous] == [key], "the fixture no longer covers this"


def test_the_model_settles_a_heading_counting_cannot(model_available):
    _only_ambiguous_is("step 1")
    model_available("1. SKIP")
    assert JUDGE(NOTES, Tier.A) == {"definition", "step 1"}


def test_the_model_can_spare_a_heading_it_judges_meaningful(model_available):
    _only_ambiguous_is("step 1")
    model_available("1. KEEP")
    assert JUDGE(NOTES, Tier.A) == {"definition"}


def test_the_clear_cut_ones_are_never_put_to_the_model(model_available):
    """The failure a real document exposed.

    Asked about a "Definition" appearing ten times, the model voted to keep it —
    having skipped the same heading on an earlier run. Narration came out worse
    than counting alone. So certainty is not put to a vote: whatever the model
    says here, the heading counting is sure about stays skipped.
    """
    model_available("1. KEEP\n2. KEEP\n3. KEEP")
    assert "definition" in JUDGE(NOTES, Tier.A)


def test_a_heading_the_model_did_not_rule_on_is_simply_kept(model_available):
    """Below the certainty threshold the counted answer was "keep" anyway."""
    _only_ambiguous_is("step 1")
    model_available("7. SKIP")   # a verdict for a heading that was not asked about
    assert JUDGE(NOTES, Tier.A) == {"definition"}


@pytest.mark.parametrize("reply", ["", "I'm not sure what you mean.", "yes/no"])
def test_an_unusable_reply_falls_back_to_counting(model_available, reply):
    model_available(reply)
    assert JUDGE(NOTES, Tier.A) == {"definition"}


def test_chatty_formatting_around_the_verdicts_is_tolerated(model_available):
    _only_ambiguous_is("step 1")
    model_available(
        "Sure! Here are my answers:\n\n  1) SKIP \n\nLet me know if you need more."
    )
    assert JUDGE(NOTES, Tier.A) == {"definition", "step 1"}


# --------------------------------------------------------------------------- #
# When the model cannot be asked — the common case, and it must be quiet
# --------------------------------------------------------------------------- #
def test_a_missing_model_falls_back_to_counting(monkeypatch):
    def _missing(model, host=None):
        raise ModelUnavailableError("not installed")

    monkeypatch.setattr(ollama_client, "require_ready", _missing)
    assert JUDGE(NOTES, Tier.A) == {"definition"}


def test_a_model_that_raises_mid_call_falls_back_to_counting(monkeypatch):
    monkeypatch.setattr(ollama_client, "require_ready", lambda model, host=None: None)

    def _boom(model, prompt, host=None, temperature=None):
        raise RuntimeError("the server went away")

    monkeypatch.setattr(ollama_client, "generate_text", _boom)
    assert JUDGE(NOTES, Tier.A) == {"definition"}


def test_tier_d_never_asks_a_model_at_all(monkeypatch):
    """Tier D runs no instruction-following model; it must not try."""

    def _never(model, host=None):  # pragma: no cover - the point is it is not called
        raise AssertionError("Tier D must not reach the model")

    monkeypatch.setattr(ollama_client, "require_ready", _never)
    assert JUDGE(NOTES, Tier.D) == {"definition"}


def test_a_document_with_no_candidates_never_asks(monkeypatch):
    """No shortlist, no call — the common case for model-written summaries."""

    def _never(model, host=None):  # pragma: no cover
        raise AssertionError("nothing to ask about")

    monkeypatch.setattr(ollama_client, "require_ready", _never)
    assert JUDGE("## Alpha\nBody.\n\n## Beta\nMore body.\n", Tier.A) == set()
