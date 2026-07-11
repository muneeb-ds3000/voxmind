"""OCR subsystem for the Image Understanding module (§8.2, §2.3.7-2.3.8).

* ``engines/``     — Tesseract / PaddleOCR / RapidOCR behind one interface.
* ``ocr_service``  — ``run_ocr(image_paths, tier)`` with the Tier A pre-pass +
                     Gemma fallback routing.
* ``quality``      — ``is_useful_text(result)`` (FR-08 quality check).

Heavy engine libraries are imported lazily inside the engines, so importing this
package never requires the OCR stack to be installed.
"""

from __future__ import annotations

from app.services.ocr.engines import OCRResult
from app.services.ocr.ocr_service import run_ocr
from app.services.ocr.quality import is_useful_text

__all__ = ["OCRResult", "run_ocr", "is_useful_text"]
