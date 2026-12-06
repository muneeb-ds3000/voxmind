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

    # Preserve fenced code blocks from de-hyphenation, noise stripping, and space collapsing.
    lines = _clean_lines_preserving_fences(text.split("\n"))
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


def _fence_delimiter(stripped: str) -> str | None:
    if stripped.startswith("```"):
        return "```"
    if stripped.startswith("~~~"):
        return "~~~"
    return None


def _clean_lines_preserving_fences(lines: list[str]) -> list[str]:
    """De-hyphenate prose, drop header/footer noise, and collapse prose spacing while preserving code fences."""
    fence_flags: list[bool] = []
    open_fence: str | None = None
    for line in lines:
        s = line.strip()
        delim = _fence_delimiter(s)
        if open_fence is None:
            if delim is not None:
                open_fence = delim
                fence_flags.append(True)
            else:
                fence_flags.append(False)
        else:
            fence_flags.append(True)
            if s == open_fence or (delim == open_fence and len(s.strip(open_fence[0])) == 0):
                open_fence = None

    # De-hyphenate adjacent prose lines only (skip fenced code blocks).
    merged_lines: list[str] = []
    merged_fenced: list[bool] = []
    i = 0
    while i < len(lines):
        cur = lines[i]
        cur_fenced = fence_flags[i]
        if (
            not cur_fenced
            and i + 1 < len(lines)
            and not fence_flags[i + 1]
            and re.search(r"\w-$", cur.rstrip())
            and re.match(r"^[ \t]*(\w+)", lines[i + 1])
        ):
            cur = cur.rstrip()[:-1] + lines[i + 1].lstrip()
            i += 2
            # Handle chained hyphenated line breaks across consecutive prose lines.
            while (
                i < len(lines)
                and not fence_flags[i]
                and re.search(r"\w-$", cur)
                and re.match(r"^[ \t]*(\w+)", lines[i])
            ):
                cur = cur[:-1] + lines[i].lstrip()
                i += 1
            merged_lines.append(cur)
            merged_fenced.append(False)
            continue
        merged_lines.append(cur)
        merged_fenced.append(cur_fenced)
        i += 1

    kept = _drop_noise_lines(merged_lines, merged_fenced)
    out: list[str] = []
    for line, is_fenced in kept:
        if is_fenced:
            out.append(line.rstrip())
        else:
            out.append(re.sub(r"\s+", " ", line).strip())
    return out


def _drop_noise_lines(
    lines: list[str], fenced: list[bool] | None = None
) -> list[tuple[str, bool]] | list[str]:
    """Drop bare page numbers and short prose lines repeated across the document."""
    flags = fenced if fenced is not None else [False] * len(lines)
    stripped = [line.strip() for line in lines]
    counts = Counter(s for s, is_f in zip(stripped, flags) if s and not is_f)

    kept_pairs: list[tuple[str, bool]] = []
    for original, s, is_f in zip(lines, stripped, flags):
        if is_f:
            kept_pairs.append((original, True))
            continue
        if s and _is_page_number(s):
            continue
        if (
            s
            and counts[s] >= _NOISE_REPEAT_THRESHOLD
            and len(s.split()) <= _NOISE_MAX_WORDS
        ):
            continue
        kept_pairs.append((original, False))

    if fenced is None:
        return [line for line, _ in kept_pairs]
    return kept_pairs


def _is_page_number(stripped_line: str) -> bool:
    return any(pattern.match(stripped_line) for pattern in _PAGE_NUMBER_PATTERNS)
