"""RapidOCR engine — unified local OCR across all hardware tiers (Tiers A/B/C).

Uses ``rapidocr_onnxruntime`` with bundled PP-OCRv4 ONNX weights for fast,
dependency-light local document OCR on CPU without needing system Tesseract or
PaddlePaddle binaries. Confidences (0–1) are scaled to 0–100. Lazy imports.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from app.services.ocr.engines import OCREngine, OCRResult


class RapidOCREngine(OCREngine):
    name = "rapidocr"

    def __init__(self) -> None:
        from rapidocr_onnxruntime import RapidOCR

        self._ocr = RapidOCR()

    def recognize(self, image_paths: Sequence[Path]) -> OCRResult:
        lines: list[str] = []
        confidences: list[float] = []
        for path in image_paths:
            result, _elapse = self._ocr(str(path))
            for item in result or []:
                try:
                    text = item[1]
                    conf = float(item[2])
                except (IndexError, TypeError, ValueError):
                    continue
                if text:
                    lines.append(text)
                    confidences.append(conf * 100.0)  # 0–1 -> 0–100

        avg = sum(confidences) / len(confidences) if confidences else None
        return OCRResult(
            text="\n".join(lines).strip(), avg_confidence=avg, engine=self.name
        )

    def close(self) -> None:
        self._ocr = None
