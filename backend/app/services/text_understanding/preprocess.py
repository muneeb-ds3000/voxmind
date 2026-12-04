"""Text cleaning / preprocessing (``preprocess.py``, FR-10).

Raw ``extracted_text`` — from a PDF/DOCX parser or from OCR — carries artifacts
that hurt summary/explanation quality: inconsistent Unicode forms, stray control
characters, words split by end-of-line hyphenation, ragged whitespace, and
running headers/footers or bare page numbers repeated across pages.

``clean_text`` returns a tidy version for the generators. It is deliberately
**conservative** (FR-10 / brief): it normalizes and de-noises, but never drops
real content — only lines that are unambiguously a page number or a short line
repeated many times (a running header/footer) are removed.
"""

from __future__ import annotations

import re
import unicodedata
from collections import Counter

# A line (already stripped) that is *only* a page marker → dropped.
_PAGE_NUMBER_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"^\d{1,4}$"),                          # "12"
    re.compile(r"^[-–—]\s*\d{1,4}\s*[-–—]$"),          # "- 12 -"
    re.compile(r"^page\s+\d{1,4}(\s+of\s+\d{1,4})?$", re.IGNORECASE),  # "Page 3 of 9"
)

# A short line repeated at least this many times is treated as a running
# header/footer. Kept high + length-gated so real repeated sentences survive.
_NOISE_REPEAT_THRESHOLD = 3
_NOISE_MAX_WORDS = 10


def clean_text(raw: str) -> str:
    """Clean raw extracted text for summarize/explain (FR-10).

    Steps: NFC-normalize → unify line endings → strip control/format characters
    → de-hyphenate line-break hyphenation → drop page-number / repeated
    header-footer noise lines → collapse whitespace and blank-line runs → trim.
    """
    if not raw:
        return ""

    text = unicodedata.normalize("NFC", raw)

    # Unify line endings; treat form-feed / vertical-tab (page breaks) as newlines.
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = text.replace("\f", "\n").replace("\v", "\n")

    # Rejoin soft-hyphenated words BEFORE stripping Unicode Cf format chars.
    text = re.sub(r"(\w)\u00ad[ \t]*\n[ \t]*(\w)", r"\1\2", text)

    text = _strip_control_chars(text)

    # De-hyphenate words split across a line break: "inter-\nnational" →
    # "international" (allow indentation on the continued line).
    text = re.sub(r"(\w)-\n[ \t]*(\w)", r"\1\2", text)

    lines = _drop_noise_lines(text.split("\n"))

    # Collapse intra-line whitespace runs (incl. non-breaking spaces) and trim.
    lines = [re.sub(r"\s+", " ", line).strip() for line in lines]
    text = "\n".join(lines)

    # Collapse runs of blank lines to a single paragraph break; trim overall.
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _strip_control_chars(text: str) -> str:
    """Remove Unicode control/format/etc. characters, keeping ``\\n`` and ``\\t``."""
    return "".join(
        ch
        for ch in text
        if ch in ("\n", "\t") or unicodedata.category(ch)[0] != "C"
    )


def _drop_noise_lines(lines: list[str]) -> list[str]:
    """Drop bare page numbers and short lines repeated across the document."""
    stripped = [line.strip() for line in lines]
    counts = Counter(s for s in stripped if s)

    kept: list[str] = []
    for original, s in zip(lines, stripped):
        if s and _is_page_number(s):
            continue
        if (
            s
            and counts[s] >= _NOISE_REPEAT_THRESHOLD
            and len(s.split()) <= _NOISE_MAX_WORDS
        ):
            continue
        kept.append(original)
    return kept


def _is_page_number(stripped_line: str) -> bool:
    return any(pattern.match(stripped_line) for pattern in _PAGE_NUMBER_PATTERNS)
