"""PaddleOCR engine — Tier B, and the Tier A pre-pass (Impl. Ref. §8.2).

Most accurate free OCR; handles layout well and runs on 8 GB sequentially. The
model files auto-download on first use. The engine object is heavy (it loads
detection + recognition models), so it holds them on the instance and frees them
in ``close()`` — the sequential runtime (§6.4) drives that lifecycle.

PaddleOCR's constructor kwargs vary across versions, so construction is tolerant.
Per-line confidences are reported on a 0–1 scale and scaled to 0–100 to match the
shared ``OCR_MIN_CONFIDENCE`` threshold. All imports are lazy.

The recognition language comes from ``OCR_LANG``, translated from Tesseract's
ISO 639-2 code to Paddle's own short code (``eng`` -> ``en``). v1 ships
English-only (§12.7); the language is configuration, not a hardcoded literal.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from app.core.config import settings
from app.services.ocr.engines import OCREngine, OCRResult

# Tesseract ISO 639-2 -> PaddleOCR short code. Only the languages VoxMind could
# plausibly be pointed at are mapped; anything unknown falls back to English
# rather than handing Paddle a code it would reject at construction time.
_PADDLE_LANG = {
    "eng": "en",
    "fra": "fr",
    "deu": "german",
    "spa": "es",
    "ara": "ar",
    "chi_sim": "ch",
    "chi_tra": "chinese_cht",
    "jpn": "japan",
    "kor": "korean",
    "rus": "ru",
}


def _paddle_lang(ocr_lang: str) -> str:
    """Map the configured OCR language to a PaddleOCR code (default ``en``).

    ``OCR_LANG`` may name several languages Tesseract-style (``eng+fra``); Paddle
    takes exactly one, so the first is used.
    """
    primary = (ocr_lang or "").split("+")[0].strip().lower()
    return _PADDLE_LANG.get(primary, "en")


# Artifact name shared with the manifest/provisioner (one source of truth for
# where these weights live), mirroring the Piper voice arrangement.
WEIGHTS_SUBDIR = "paddleocr-models"


def model_dirs(lang: str | None = None) -> dict[str, Path]:
    """Local directories for PaddleOCR's detection/recognition/classification models.

    Left to itself PaddleOCR downloads these (~16 MB) into ``~/.paddleocr`` **on
    first use** — which would mean a Tier A/B machine still needs the network
    after setup claims to be finished, breaking the offline principle (§2.2).
    Pointing them under ``MODELS_DIR`` instead lets the setup flow pre-fetch them
    like every other weight, and keeps the engine loading from the same place the
    download manager writes to.

    The recognition model is language-specific, so it is namespaced by language;
    the angle classifier is shared.
    """
    code = lang or _paddle_lang(settings.OCR_LANG)
    root = Path(settings.MODELS_DIR) / "weights" / WEIGHTS_SUBDIR
    return {
        "det": root / "det" / code,
        "rec": root / "rec" / code,
        "cls": root / "cls",
    }


def models_present(lang: str | None = None) -> bool:
    """True when all three model dirs exist and are non-empty (setup readiness)."""
    return all(d.is_dir() and any(d.iterdir()) for d in model_dirs(lang).values())


class PaddleEngine(OCREngine):
    name = "paddleocr"

    def __init__(self, lang: str | None = None) -> None:
        from paddleocr import PaddleOCR

        code = lang or _paddle_lang(settings.OCR_LANG)
        dirs = model_dirs(code)
        # Explicit dirs keep the weights under MODELS_DIR (see `model_dirs`).
        # PaddleOCR downloads into them if they are empty, so a machine that
        # skipped setup still works — it just fetches on first use as before.
        kwargs = {
            "lang": code,
            "det_model_dir": str(dirs["det"]),
            "rec_model_dir": str(dirs["rec"]),
            "cls_model_dir": str(dirs["cls"]),
        }
        try:
            self._ocr = PaddleOCR(use_angle_cls=True, show_log=False, **kwargs)
        except TypeError:  # newer versions dropped some kwargs
            self._ocr = PaddleOCR(**kwargs)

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
