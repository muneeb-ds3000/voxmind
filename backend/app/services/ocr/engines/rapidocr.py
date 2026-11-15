"""RapidOCR engine — unified local OCR across all hardware tiers (Tiers A/B/C).

Uses ``rapidocr_onnxruntime`` with bundled PP-OCRv4 ONNX weights for fast,
dependency-light local document OCR on CPU without needing system Tesseract or
PaddlePaddle binaries. Confidences (0–1) are scaled to 0–100. Lazy imports.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from app.services.ocr.engines import OCREngine, OCRResult


def _prepare_padded_bgr(path: Path):
    """Return a BGR numpy array with a 40px white quiet zone around the page/card."""
    import numpy as np
    from PIL import Image, ImageOps

    with Image.open(path) as img:
        if img.mode in ("RGBA", "LA") or (
            img.mode == "P" and "transparency" in img.info
        ):
            rgba = img.convert("RGBA")
            canvas = Image.new("RGB", rgba.size, "white")
            canvas.paste(rgba, mask=rgba.getchannel("A"))
            rgb = canvas
        else:
            rgb = img.convert("RGB")
        padded = ImageOps.expand(rgb, border=40, fill="white")
        # RapidOCR expects OpenCV-native BGR channel order when given an ndarray.
        return np.asarray(padded)[:, :, ::-1]


class RapidOCREngine(OCREngine):
    name = "rapidocr"

    def __init__(self) -> None:
        from rapidocr_onnxruntime import RapidOCR

        # Slightly lower box threshold and wider unclip catch tight headers and dark-on-light edges.
        self._ocr = RapidOCR(det_box_thresh=0.35, det_unclip_ratio=1.8)

    def preprocess_page(self, path: Path):
        """Prepare one page image in advance (thread-safe PIL -> padded BGR numpy)."""
        try:
            return _prepare_padded_bgr(path)
        except OSError:
            return str(path)

    def recognize_prepared(self, ocr_input) -> OCRResult:
        """Run RapidOCR ONNX inference on one already-preprocessed page input."""
        lines: list[str] = []
        confidences: list[float] = []
        result, _elapse = self._ocr(ocr_input)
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

    def recognize(self, image_paths: Sequence[Path]) -> OCRResult:
        lines: list[str] = []
        confidences: list[float] = []
        paths = list(image_paths)
        if len(paths) > 1:
            from concurrent.futures import ThreadPoolExecutor

            with ThreadPoolExecutor(max_workers=2) as pool:
                prepared_items = list(pool.map(self.preprocess_page, paths))
        else:
            prepared_items = [self.preprocess_page(p) for p in paths]

        for ocr_input in prepared_items:
            page_res = self.recognize_prepared(ocr_input)
            if page_res.text:
                lines.append(page_res.text)
            if page_res.avg_confidence is not None:
                confidences.append(page_res.avg_confidence)

        avg = sum(confidences) / len(confidences) if confidences else None
        return OCRResult(
            text="\n".join(lines).strip(), avg_confidence=avg, engine=self.name
        )

    def close(self) -> None:
        self._ocr = None
