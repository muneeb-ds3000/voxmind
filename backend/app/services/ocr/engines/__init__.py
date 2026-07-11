"""OCR engines behind one small interface (OCRProcessor in the class diagram).

Each engine implements ``recognize(image_paths) -> OCRResult`` and an optional
``close()`` (so the sequential runtime can free heavy engines — §6.4). Engines
lazy-import their heavy library *inside* ``__init__``/``recognize`` so importing
this package never requires Tesseract/PaddleOCR/RapidOCR to be installed — unit
tests inject a fake engine and run without the model stack.

Confidence is normalised to a **0–100** scale across engines (Tesseract already
reports 0–100; PaddleOCR/RapidOCR report 0–1 and are scaled) so the single
``OCR_MIN_CONFIDENCE`` threshold applies uniformly. ``avg_confidence`` is ``None``
when an engine reports no confidence — the quality check then skips that gate.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:  # pragma: no cover - typing only
    from app.services.models.registry import Engine


@dataclass
class OCRResult:
    """Outcome of running OCR over one or more images (§3.2)."""

    text: str = ""
    avg_confidence: float | None = None   # 0–100, or None if not reported
    engine: str = ""


class OCREngine:
    """Common interface. Concrete engines subclass and override ``recognize``."""

    name: str = "base"

    def recognize(self, image_paths: Sequence[Path]) -> OCRResult:
        raise NotImplementedError  # pragma: no cover - abstract

    def close(self) -> None:
        """Release any loaded model. Default no-op (Tesseract holds nothing)."""
        return None


def get_engine(engine: "Engine") -> OCREngine:
    """Construct the concrete engine for a resolved ``Engine`` (lazy imports)."""
    from app.services.models.errors import ModelUnavailableError
    from app.services.models.registry import Engine

    if engine is Engine.TESSERACT:
        from app.services.ocr.engines.tesseract import TesseractEngine

        return TesseractEngine()
    if engine is Engine.PADDLEOCR:
        from app.services.ocr.engines.paddle import PaddleEngine

        return PaddleEngine()
    if engine is Engine.RAPIDOCR:
        from app.services.ocr.engines.rapidocr import RapidOCREngine

        return RapidOCREngine()
    raise ModelUnavailableError(
        f"No OCR engine is configured for {getattr(engine, 'value', engine)!r}."
    )
