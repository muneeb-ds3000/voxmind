"""Tests for the mathematical-notation detect-and-warn heuristic (§12.7).

The contract has two halves: equation-dense content is FLAGGED (so the UI can
disclose that equations may not survive extraction or read correctly as audio),
and ordinary prose is NOT — a warning on every document would be noise and would
train users to ignore it. The false-positive cases below are therefore as
load-bearing as the positive ones.
"""

from __future__ import annotations

import pytest

from app.core.config import settings
from app.services.math_notation import (
    MATH_NOTATION_WARNING,
    detect_math_notation,
    math_notation_warning,
)

# --------------------------------------------------------------------------- #
# Positive cases — real notation must be flagged
# --------------------------------------------------------------------------- #
MATHY = [
    pytest.param(
        "The Gaussian integral ∫₀^∞ e^{-x²} dx = √π/2 is a standard result.",
        id="unicode-integral",
    ),
    pytest.param(
        "Given ε > 0 there exists δ such that |f(x) − f(y)| ≤ ε whenever x ∈ S.",
        id="epsilon-delta",
    ),
    pytest.param(
        r"The energy is given by \frac{1}{2}mv^2 and the sum \sum_{i=1}^{n} x_i.",
        id="latex-commands",
    ),
    pytest.param(
        "For a circle x^2 + y^2 = r^2 and for the roots a_1 <= a_2 <= a_3 hold.",
        id="ascii-equations",
    ),
    pytest.param(
        "Let Σ denote the covariance matrix and λ its largest eigenvalue, "
        "where Δ = λ₁ − λ₂ measures the spectral gap.",
        id="greek-symbols",
    ),
]


@pytest.mark.parametrize("text", MATHY)
def test_equation_dense_text_is_flagged(text):
    assert detect_math_notation(text).found is True
    assert math_notation_warning(text) == MATH_NOTATION_WARNING


# --------------------------------------------------------------------------- #
# Negative cases — ordinary prose must NOT be flagged (no warning fatigue)
# --------------------------------------------------------------------------- #
PROSE = [
    pytest.param(
        "VoxMind is a fully offline application that accepts documents and "
        "images, understands their content, and converts the result into audio.",
        id="plain-prose",
    ),
    pytest.param(
        "The meeting is scheduled for 3:30 p.m. on 12 March 2026; roughly 40% of "
        "the team (about 25 people) confirmed they will attend the session.",
        id="prose-with-numbers",
    ),
    pytest.param(
        "Chapter 4 — Results and Discussion. See pages 12-18 for the full "
        "breakdown of the survey responses collected during the pilot study.",
        id="headings-and-ranges",
    ),
    pytest.param(
        "Costs rose from $1,200 to $1,850 (a 54% increase) while revenue held "
        "steady at approximately $3,000 per quarter across all regions.",
        id="currency-and-percentages",
    ),
]


@pytest.mark.parametrize("text", PROSE)
def test_ordinary_prose_is_not_flagged(text):
    assert detect_math_notation(text).found is False
    assert math_notation_warning(text) is None


# --------------------------------------------------------------------------- #
# Edge cases — never raise, never flag noise
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize("value", [None, "", "   ", "x = 1"])
def test_empty_or_tiny_text_is_never_flagged(value):
    # Below MATH_MIN_CHARS there is not enough signal to judge; stay silent.
    assert detect_math_notation(value).found is False
    assert math_notation_warning(value) is None


def test_result_reports_reason_and_counts():
    result = detect_math_notation("The identity ∑ x² = √n ± δ holds for all n ∈ N.")
    assert result.found is True
    assert result.strong_count > 0
    assert result.reason  # human-readable, for logs/debugging


def test_thresholds_are_configurable(monkeypatch):
    text = "Let the value be x^2 + y^2 = r^2 across the whole domain of interest."
    assert detect_math_notation(text).found is True
    # Raising the bars past what this text can clear silences the flag.
    monkeypatch.setattr(settings, "MATH_MIN_STRONG_SYMBOLS", 99)
    monkeypatch.setattr(settings, "MATH_MIN_DENSITY", 0.99)
    assert detect_math_notation(text).found is False


# --------------------------------------------------------------------------- #
# Regression: Summarize/Explain now emit Markdown (§12.7 structure change), and
# `**bold**` must not read as four exponent operators.
# --------------------------------------------------------------------------- #
def test_structured_markdown_output_is_not_flagged_as_math():
    markdown = (
        "## Renewable Energy\n\n"
        "- **Wind power**: offshore turbines meet stronger winds\n"
        "- **Tidal energy**: predictable, driven by gravity\n"
        "- *Cost*: higher because salt water corrodes equipment\n\n"
        "## Why It Matters\n\n"
        "1. Grid operators can plan supply\n"
        "2. Less visual impact for residents\n"
    )
    assert detect_math_notation(markdown).found is False
    assert math_notation_warning(markdown) is None


def test_genuine_exponent_operator_is_still_flagged():
    """Narrowing the `**` rule must not lose real Python-style exponents."""
    text = "The capacity is 2**8 bytes and the error scales as n**2 across the set."
    assert detect_math_notation(text).found is True
