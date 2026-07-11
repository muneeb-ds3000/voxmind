"""OCR quality check (FR-08, §2.3.8/§3.2) — the key routing differentiator.

The docs require "meaningful text" but give no metric; this is the concrete,
configurable heuristic (an explicit implementation decision). OCR text is
**useful** iff it clears ALL of these gates:

* length      ≥ ``OCR_MIN_CHARS``          (enough characters)
* word count  ≥ ``OCR_MIN_WORDS``          (enough tokens)
* alnum ratio ≥ ``OCR_MIN_ALNUM_RATIO``    (alphanumeric / non-whitespace chars —
                                            filters gibberish/punctuation noise)
* confidence  ≥ ``OCR_MIN_CONFIDENCE``     (only when the engine reports one)

Returns ``(is_useful, reason)`` — the reason is a short human-readable string for
logging and for choosing the fallback path (VLM description on Tiers A/B, sentinel
on Tier C).
"""

from __future__ import annotations

from app.core.config import settings
from app.services.ocr.engines import OCRResult


def is_useful_text(result: OCRResult) -> tuple[bool, str]:
    """Decide whether OCR output is meaningful enough for the text pipeline."""
    text = (result.text or "").strip()

    if len(text) < settings.OCR_MIN_CHARS:
        return False, f"too few characters ({len(text)} < {settings.OCR_MIN_CHARS})"

    words = text.split()
    if len(words) < settings.OCR_MIN_WORDS:
        return False, f"too few words ({len(words)} < {settings.OCR_MIN_WORDS})"

    non_ws = [ch for ch in text if not ch.isspace()]
    alnum = sum(1 for ch in non_ws if ch.isalnum())
    ratio = alnum / len(non_ws) if non_ws else 0.0
    if ratio < settings.OCR_MIN_ALNUM_RATIO:
        return (
            False,
            f"low alphanumeric ratio ({ratio:.2f} < {settings.OCR_MIN_ALNUM_RATIO})",
        )

    if (
        result.avg_confidence is not None
        and result.avg_confidence < settings.OCR_MIN_CONFIDENCE
    ):
        return (
            False,
            f"low confidence ({result.avg_confidence:.1f} < {settings.OCR_MIN_CONFIDENCE})",
        )

    return True, "ok"
