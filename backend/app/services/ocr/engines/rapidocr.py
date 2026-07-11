"""RapidOCR engine — emergency fallback only (Impl. Ref. §8.2, v1.1).

Not installed by default. Tesseract 5 is the locked Tier C OCR; RapidOCR (ONNX,
still lightweight) is retained only as a drop-in upgrade if Tesseract's accuracy
proves insufficient in testing. Kept behind the same interface so switching is a
one-line registry change. Confidences (0–1) are scaled to 0–100. Lazy imports.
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
