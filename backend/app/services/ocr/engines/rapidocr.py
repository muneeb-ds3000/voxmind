"""RapidOCR engine — unified local OCR across all hardware tiers (Tiers A/B/C).

Uses ``rapidocr_onnxruntime`` with bundled PP-OCRv4 ONNX weights for fast,
dependency-light local document OCR on CPU without needing system Tesseract or
PaddlePaddle binaries. Confidences (0–1) are scaled to 0–100. Lazy imports.
"""

from __future__ import annotations

import os
import threading
from collections.abc import Callable, Sequence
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
        self._thread_local = threading.local()
        self._worker_instances: list[object] = []
        self._worker_lock = threading.Lock()

    def _get_worker_ocr(self, per_worker_threads: int = 2):
        """Return a thread-local RapidOCR ONNX session for parallel multi-page OCR."""
        inst = getattr(self._thread_local, "ocr", None)
        if inst is not None:
            return inst
        from rapidocr_onnxruntime import RapidOCR

        try:
            inst = RapidOCR(
                det_box_thresh=0.35,
                det_unclip_ratio=1.8,
                intra_op_num_threads=per_worker_threads,
                inter_op_num_threads=1,
            )
        except TypeError:
            inst = RapidOCR(det_box_thresh=0.35, det_unclip_ratio=1.8)
        self._thread_local.ocr = inst
        with self._worker_lock:
            self._worker_instances.append(inst)
        return inst

    def _run_ocr_with_instance(self, ocr_inst, ocr_input) -> OCRResult:
        lines: list[str] = []
        confidences: list[float] = []
        result, _elapse = ocr_inst(ocr_input)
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

    def preprocess_page(self, path: Path):
        """Prepare one page image in advance (thread-safe PIL -> padded BGR numpy)."""
        try:
            return _prepare_padded_bgr(path)
        except OSError:
            return str(path)

    def recognize_prepared(self, ocr_input) -> OCRResult:
        """Run RapidOCR ONNX inference on one already-preprocessed page input."""
        return self._run_ocr_with_instance(self._ocr, ocr_input)

    def recognize_batch(
        self,
        image_paths: Sequence[Path],
        *,
        on_page_done: Callable[[], None] | None = None,
        cancel_check: Callable[[], None] | None = None,
    ) -> OCRResult:
        """Run multi-session parallel RapidOCR across scanned pages in deterministic order."""
        paths = list(image_paths)
        if not paths:
            return OCRResult(text="", avg_confidence=None, engine=self.name)

        cpu_count = os.cpu_count() or 2
        workers = min(3, max(1, cpu_count // 2), len(paths))
        if workers <= 1 or len(paths) < 3:
            texts: list[str] = []
            confs: list[float] = []
            for p in paths:
                if cancel_check is not None:
                    cancel_check()
                res = self.recognize_prepared(self.preprocess_page(p))
                if res.text:
                    texts.append(res.text)
                if res.avg_confidence is not None:
                    confs.append(res.avg_confidence)
                if on_page_done is not None:
                    on_page_done()
            return OCRResult(
                text="\n".join(texts).strip(),
                avg_confidence=(sum(confs) / len(confs)) if confs else None,
                engine=self.name,
            )

        per_worker_threads = max(1, cpu_count // workers)

        def _process_one(path: Path) -> OCRResult:
            if cancel_check is not None:
                cancel_check()
            prepared = self.preprocess_page(path)
            inst = self._get_worker_ocr(per_worker_threads=per_worker_threads)
            res = self._run_ocr_with_instance(inst, prepared)
            if on_page_done is not None:
                on_page_done()
            return res

        from concurrent.futures import ThreadPoolExecutor

        with ThreadPoolExecutor(max_workers=workers) as pool:
            page_results = list(pool.map(_process_one, paths))

        lines = [r.text for r in page_results if r.text]
        confs = [r.avg_confidence for r in page_results if r.avg_confidence is not None]
        return OCRResult(
            text="\n".join(lines).strip(),
            avg_confidence=(sum(confs) / len(confs)) if confs else None,
            engine=self.name,
        )

    def recognize(self, image_paths: Sequence[Path]) -> OCRResult:
        paths = list(image_paths)
        if len(paths) >= 3:
            return self.recognize_batch(paths)

        lines: list[str] = []
        confidences: list[float] = []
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
        with self._worker_lock:
            self._worker_instances.clear()
        if hasattr(self._thread_local, "ocr"):
            self._thread_local.ocr = None
