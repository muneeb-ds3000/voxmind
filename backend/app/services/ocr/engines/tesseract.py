"""Tesseract 5 OCR engine — Tier C (Impl. Ref. §8.2).

The lightest real OCR: tens of MB, pure CPU, fast on clean printed text. Uses
``pytesseract.image_to_string`` for the text and ``image_to_data`` for per-word
confidences (already on a 0–100 scale). Requires the system Tesseract binary
plus the ``pytesseract`` wrapper — both imported lazily so this module loads even
when they are absent (the registry's presence check reports the actionable error).

The recognition language comes from ``OCR_LANG`` (ISO 639-2, e.g. ``eng``; ``+``
joins several). v1 ships English-only (§12.7) — only the ``eng`` pack is
installed — but the language is configuration, not a hardcoded literal.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from app.core.config import settings
from app.services.ocr.engines import OCREngine, OCRResult


class TesseractEngine(OCREngine):
    name = "tesseract"

    def __init__(self, lang: str | None = None) -> None:
        self._lang = lang or settings.OCR_LANG

    def recognize(self, image_paths: Sequence[Path]) -> OCRResult:
        import pytesseract
        from PIL import Image

        texts: list[str] = []
        confidences: list[float] = []
        for path in image_paths:
            with Image.open(path) as img:
                page_text = pytesseract.image_to_string(img, lang=self._lang).strip()
                data = pytesseract.image_to_data(
                    img, lang=self._lang, output_type=pytesseract.Output.DICT
                )
            if page_text:
                texts.append(page_text)
            for raw in data.get("conf", []):
                try:
                    conf = float(raw)
                except (TypeError, ValueError):
                    continue
                if conf >= 0:  # Tesseract uses -1 for non-text boxes
                    confidences.append(conf)

        avg = sum(confidences) / len(confidences) if confidences else None
        return OCRResult(
            text="\n".join(texts).strip(), avg_confidence=avg, engine=self.name
        )
