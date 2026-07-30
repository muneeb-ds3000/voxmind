"""Mathematical-notation detect-and-warn (Impl. Ref. §12.7).

Equation OCR is **out of scope** for VoxMind v1. Neither Tesseract (Tier C) nor
PaddleOCR (Tiers A/B) reliably transcribes two-dimensional math — both are
line-oriented prose recognizers that flatten superscripts, fractions and
matrices — and the Gemma VLM, while better at *reading* equations, is generative
and can silently substitute a plausible-but-wrong term, which is worse than
garbling because it looks correct. Beyond extraction there is a second, separate
problem: this system's output is **speech**, and even flawless LaTeX would be
read aloud symbol-by-symbol without a math-to-speech layer.

So rather than fail silently, content that looks equation-dense is **flagged**.
The warning surfaces on the file/history detail responses; the UI shows it as a
banner. This is the same posture as the Tier C image sentinel and the
Explain-unavailable rejection: the system declares what it cannot do.

The check is a pure function over already-extracted text, so it applies to every
path — direct document extraction (academic PDFs, the common case) as well as
OCR — and needs no new column: it is recomputed wherever the text is served.

Two independent gates (either one flags):

* **strong symbols** — characters/sequences that are rare in ordinary prose
  (``∫ ∑ √ ≤ ± ²``, Greek letters, LaTeX commands). A handful is decisive.
* **density** — the share of math-ish characters overall, which catches
  equation-heavy text written only with ASCII operators (``x^2 + y^2 = r^2``).
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.core.config import settings

# The user-facing warning. Deliberately honest and specific about BOTH failure
# modes (extraction and narration) without being alarming.
MATH_NOTATION_WARNING = (
    "This document appears to contain mathematical notation. VoxMind extracts "
    "and reads text, so equations may be incomplete, reordered, or read "
    "inaccurately in the audio."
)

# Characters that essentially only appear in mathematical/scientific content.
_STRONG_CHARS = frozenset(
    "∫∬∮∑∏√∞∂∇≤≥≠≈≡≢∝∈∉∋⊂⊆⊃⊇∪∩∅∀∃∧∨¬⊕⊗⇒⇔→←↔±∓×÷·⋅°‰"
    "½¼¾⅓⅔⅛"                      # vulgar fractions
    "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿ"            # superscripts
    "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎"              # subscripts
    "αβγδεζηθικλμνξπρστυφχψω"      # lowercase Greek
    "ΓΔΘΛΞΠΣΦΨΩ"                   # uppercase Greek (Σ/Π/Δ carry real weight)
)

# LaTeX-style commands and inline-math delimiters — a strong signal on their own.
_LATEX_RE = re.compile(
    r"\\(?:frac|sqrt|int|sum|prod|lim|infty|alpha|beta|gamma|theta|lambda|sigma"
    r"|partial|nabla|cdot|times|div|leq|geq|neq|approx|equiv|pm|mp|begin\{(?:equation|align|matrix)"
    r"|end\{(?:equation|align|matrix))"
)

# An ASCII "equation-like" run: a variable/number, an operator, then more of the
# same — e.g. "x^2 +", "3 <= n", "a_i =". Counted as a strong indicator because
# prose rarely chains these.
#
# ``**`` (Python-style exponent) requires word characters on BOTH sides: Summarize
# and Explain now emit Markdown, and ``**bold**`` would otherwise read as four
# exponent operators and flag every structured summary as mathematical.
_ASCII_EQUATION_RE = re.compile(
    r"(?:[A-Za-z]\s*[\^_]\s*[\dA-Za-z])"        # x^2, a_i
    r"|(?:[<>]=|!=|==|\+\-)"                     # <=, >=, !=, ==
    r"|(?:\w\*\*\w)"                             # 2**8, but not **bold**
    r"|(?:\b\d+\s*/\s*\d+\s*[=+\-])"             # 3/4 = ...
)

# Characters counted for the density gate: the strong set plus ASCII operators and
# grouping that cluster in formulae.
#
# ``*``, ``_`` and ``#`` are deliberately EXCLUDED. In this corpus they are
# Markdown emphasis and headings far more often than multiplication or subscripts,
# and counting them let heavily formatted output drift over the density threshold.
# The genuine math uses of those characters (``x^2``, ``a_i``) are already caught
# as strong indicators above, so no signal is lost.
_DENSITY_EXTRA = frozenset("=+-/^<>()[]{}|")


@dataclass(frozen=True)
class MathNotationResult:
    """Outcome of the scan — ``found`` drives the warning, the rest explains it."""

    found: bool
    reason: str
    strong_count: int
    density: float


def detect_math_notation(text: str | None) -> MathNotationResult:
    """Scan already-extracted text for likely mathematical notation.

    Never raises and never inspects the source file — it is a cheap read-time
    heuristic over text that has already been produced.
    """
    content = (text or "").strip()
    if len(content) < settings.MATH_MIN_CHARS:
        return MathNotationResult(False, "text too short to assess", 0, 0.0)

    strong = sum(1 for ch in content if ch in _STRONG_CHARS)
    strong += len(_LATEX_RE.findall(content))
    strong += len(_ASCII_EQUATION_RE.findall(content))

    non_ws = [ch for ch in content if not ch.isspace()]
    math_chars = sum(
        1 for ch in non_ws if ch in _STRONG_CHARS or ch in _DENSITY_EXTRA
    )
    density = math_chars / len(non_ws) if non_ws else 0.0

    if strong >= settings.MATH_MIN_STRONG_SYMBOLS:
        return MathNotationResult(
            True, f"{strong} mathematical symbols detected", strong, density
        )
    if density >= settings.MATH_MIN_DENSITY:
        return MathNotationResult(
            True, f"high operator density ({density:.2f})", strong, density
        )
    return MathNotationResult(False, "no significant mathematical notation", strong, density)


def math_notation_warning(text: str | None) -> str | None:
    """The warning string when ``text`` looks equation-dense, else ``None``.

    Presence is the signal (the same contract as ``error_message``): the response
    field is null for ordinary prose and carries the message when math is found.
    """
    return MATH_NOTATION_WARNING if detect_math_notation(text).found else None
