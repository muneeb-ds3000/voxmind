"""PaddleOCR engine — Tier B, and the Tier A pre-pass (Impl. Ref. §8.2).

Most accurate free OCR; handles layout well and runs on 8 GB sequentially. The
model files auto-download on first use. The engine object is heavy (it loads
detection + recognition models), so it holds them on the instance and frees them
in ``close()`` — the sequential runtime (§6.4) drives that lifecycle.

PaddleOCR's constructor kwargs vary across versions, so construction is tolerant.
Per-line confidences are reported on a 0–1 scale and scaled to 0–100 to match the
shared ``OCR_MIN_CONFIDENCE`` threshold. All imports are lazy.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from app.services.ocr.engines import OCREngine, OCRResult


class PaddleEngine(OCREngine):
    name = "paddleocr"

    def __init__(self) -> None:
        from paddleocr import PaddleOCR

        try:
            self._ocr = PaddleOCR(use_angle_cls=True, lang="en", show_log=False)
        except TypeError:  # newer versions dropped some kwargs
            self._ocr = PaddleOCR(lang="en")

    def recognize(self, image_paths: Sequence[Path]) -> OCRResult:
        lines: list[str] = []
        confidences: list[float] = []
        for path in image_paths:
            result = self._ocr.ocr(str(path), cls=True)
            for page in result or []:
                for line in page or []:
                    try:
                        text = line[1][0]
                        conf = float(line[1][1])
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
