"""Which engine/model to use per (tier, task) — the model matrix (§8.1, §8.5).

This is the single source of truth for the locked model matrix and the place
that turns "an engine isn't installed" into an **actionable** startup error
(``check_available``). It is reusable: Image Understanding uses ``OCR`` and
``IMAGE_DESCRIPTION`` today; Text Understanding and Audio will add their own
tasks against the same registry later.

Matrix implemented here:

    | Task              | Tier A            | Tier B         | Tier C        |
    | OCR               | PaddleOCR(+Gemma) | PaddleOCR      | Tesseract 5   |
    | IMAGE_DESCRIPTION | Gemma 3 12B       | Gemma 3 4B     | None (sentinel)|

On Tier A OCR is kept SEPARATE from the VLM: PaddleOCR is the pre-pass and Gemma
12B is only the *fallback* (``ocr_fallback_spec``). The presence checks are
mockable so unit tests run without the real engines or a live Ollama server.
"""

from __future__ import annotations

import enum
import logging
import shutil
from dataclasses import dataclass

from app.core.config import settings
from app.core.tiers.tier import Tier
from app.services.models import ollama_client
from app.services.models.errors import ModelUnavailableError

logger = logging.getLogger(__name__)


class Task(str, enum.Enum):
    """A model-consuming stage. Image Understanding uses OCR / IMAGE_DESCRIPTION;
    Text Understanding adds SUMMARIZE / EXPLAIN on the same registry (TTS later)."""

    OCR = "OCR"
    IMAGE_DESCRIPTION = "IMAGE_DESCRIPTION"
    # --- Text Understanding module (§8.3/§8.4) — the "text role" per tier ---
    SUMMARIZE = "SUMMARIZE"
    EXPLAIN = "EXPLAIN"


class Engine(str, enum.Enum):
    """The concrete engine backing a task on a given tier."""

    TESSERACT = "TESSERACT"
    PADDLEOCR = "PADDLEOCR"
    RAPIDOCR = "RAPIDOCR"
    OLLAMA = "OLLAMA"          # Gemma over the local Ollama server
    SUMY = "SUMY"             # extractive summarizer (Tier C Summarize — no model)
    NONE = "NONE"             # no model (Tier C image/Explain → sentinel/reject)


@dataclass(frozen=True)
class ModelSpec:
    """Resolved engine + model for a (tier, task)."""

    tier: Tier
    task: Task
    engine: Engine
    model: str | None = None   # Ollama tag for OLLAMA; None for OCR/NONE


# Primary OCR engine per tier (Tier A's Gemma fallback is separate, below).
# BELOW_MIN degrades to the lightest real OCR rather than crashing.
_OCR_ENGINE: dict[Tier, Engine] = {
    Tier.A: Engine.PADDLEOCR,
    Tier.B: Engine.PADDLEOCR,
    Tier.C: Engine.TESSERACT,
    Tier.BELOW_MIN: Engine.TESSERACT,
}

# Image-description engine per tier (Tier C / BELOW_MIN have no image model).
_IMAGE_ENGINE: dict[Tier, Engine] = {
    Tier.A: Engine.OLLAMA,
    Tier.B: Engine.OLLAMA,
    Tier.C: Engine.NONE,
    Tier.BELOW_MIN: Engine.NONE,
}

# Summarize engine per tier (§8.3): A/B = Gemma (same tag as vision, only the
# prompt differs), C/BELOW_MIN = `sumy` extractive — no model weights.
_SUMMARIZE_ENGINE: dict[Tier, Engine] = {
    Tier.A: Engine.OLLAMA,
    Tier.B: Engine.OLLAMA,
    Tier.C: Engine.SUMY,
    Tier.BELOW_MIN: Engine.SUMY,
}

# Explain engine per tier (§8.4): A/B = Gemma; C/BELOW_MIN have NO instruction-
# following model, so Explain is not available there (NONE → the caller rejects).
_EXPLAIN_ENGINE: dict[Tier, Engine] = {
    Tier.A: Engine.OLLAMA,
    Tier.B: Engine.OLLAMA,
    Tier.C: Engine.NONE,
    Tier.BELOW_MIN: Engine.NONE,
}


def _gemma_model_for_tier(tier: Tier) -> str | None:
    if tier is Tier.A:
        return settings.OLLAMA_MODEL_TIER_A
    if tier is Tier.B:
        return settings.OLLAMA_MODEL_TIER_B
    return None


def resolve(tier: Tier, task: Task) -> ModelSpec:
    """Return the engine/model for a (tier, task) per the locked matrix."""
    if task is Task.OCR:
        return ModelSpec(tier=tier, task=task, engine=_OCR_ENGINE[tier], model=None)
    if task is Task.IMAGE_DESCRIPTION:
        engine = _IMAGE_ENGINE[tier]
        model = _gemma_model_for_tier(tier) if engine is Engine.OLLAMA else None
        return ModelSpec(tier=tier, task=task, engine=engine, model=model)
    if task is Task.SUMMARIZE:
        engine = _SUMMARIZE_ENGINE[tier]
        model = _gemma_model_for_tier(tier) if engine is Engine.OLLAMA else None
        return ModelSpec(tier=tier, task=task, engine=engine, model=model)
    if task is Task.EXPLAIN:
        engine = _EXPLAIN_ENGINE[tier]
        model = _gemma_model_for_tier(tier) if engine is Engine.OLLAMA else None
        return ModelSpec(tier=tier, task=task, engine=engine, model=model)
    raise ValueError(f"Unknown task: {task!r}")  # pragma: no cover - enum-guarded


def ocr_fallback_spec(tier: Tier) -> ModelSpec | None:
    """The Gemma OCR-fallback spec for Tier A (VLM reads text PaddleOCR missed).

    Only Tier A has an OCR fallback (§8.2). Other tiers return ``None`` — their
    OCR result stands as-is (Tier C) or PaddleOCR is authoritative (Tier B).
    """
    if tier is Tier.A:
        return resolve(tier, Task.IMAGE_DESCRIPTION)
    return None


# --------------------------------------------------------------------------- #
# Presence checks — actionable startup errors (mockable in tests)
# --------------------------------------------------------------------------- #
def check_available(tier: Tier) -> None:
    """Raise ``ModelUnavailableError`` (actionable) if this tier's stack is not
    installed/reachable; return ``None`` when everything needed is present."""
    _require_engine(resolve(tier, Task.OCR).engine)

    image = resolve(tier, Task.IMAGE_DESCRIPTION)
    if image.engine is Engine.OLLAMA and image.model is not None:
        _require_ollama(image.model)

    # Tier A additionally needs Gemma as the OCR fallback — same server/model as
    # its image model, so the check above already covers it.


def check_text_available(tier: Tier) -> None:
    """Raise ``ModelUnavailableError`` if this tier's Text Understanding stack is
    not ready; return ``None`` when everything Summarize/Explain needs is present.

    A/B verify the shared Gemma model over the local Ollama server (idempotent —
    it was already pulled for image description, so this is a no-op in practice);
    C verifies ``sumy`` + its ``punkt`` tokenizer data. Explain-on-C needs nothing
    (it is rejected, not run). Mirrors ``check_available`` and is mockable in tests.
    """
    summarize = resolve(tier, Task.SUMMARIZE)
    if summarize.engine is Engine.OLLAMA and summarize.model is not None:
        _require_ollama(summarize.model)
    elif summarize.engine is Engine.SUMY:
        _require_sumy()

    # Explain on A/B reuses the same Gemma checked above; on C/BELOW_MIN it is
    # NONE (not available) and needs no engine.


def _require_engine(engine: Engine) -> None:
    if engine is Engine.TESSERACT and not _tesseract_present():
        raise ModelUnavailableError(
            "Tier C requires Tesseract 5. Install the system binary (on Windows "
            "the UB-Mannheim installer) and run `pip install pytesseract`."
        )
    if engine is Engine.PADDLEOCR and not _paddleocr_present():
        raise ModelUnavailableError(
            "This tier requires PaddleOCR — run `pip install paddleocr paddlepaddle`."
        )
    if engine is Engine.RAPIDOCR and not _rapidocr_present():
        raise ModelUnavailableError(
            "RapidOCR is not installed — run `pip install rapidocr-onnxruntime`."
        )


def _require_ollama(model: str) -> None:
    if not ollama_client.is_server_reachable():
        raise ModelUnavailableError(
            f"Ollama server is not reachable at {settings.OLLAMA_HOST}. "
            f"Start it with `ollama serve` and run `ollama pull {model}`."
        )


def _require_sumy() -> None:
    """Tier C Summarize needs `sumy` importable and its `punkt` data present."""
    if not _sumy_present():
        raise ModelUnavailableError(
            "Tier C summarization requires `sumy` — run `pip install sumy nltk`."
        )
    if not _punkt_present():
        raise ModelUnavailableError(
            "The NLTK `punkt` tokenizer for `sumy` is missing. Download it once "
            'with: python -c "import nltk; '
            "nltk.download('punkt', download_dir='./models/nltk')\""
        )


def _tesseract_present() -> bool:
    """True if pytesseract is importable AND the Tesseract binary is on the host."""
    try:
        import pytesseract  # noqa: F401
    except ImportError:
        return False
    try:
        import pytesseract

        pytesseract.get_tesseract_version()
        return True
    except Exception:  # noqa: BLE001 - binary missing/unreadable
        return bool(shutil.which("tesseract"))


def _paddleocr_present() -> bool:
    try:
        import paddleocr  # noqa: F401

        return True
    except Exception:  # noqa: BLE001 - import may fail for reasons beyond ImportError
        return False


def _rapidocr_present() -> bool:
    try:
        import rapidocr_onnxruntime  # noqa: F401

        return True
    except Exception:  # noqa: BLE001
        return False


def _sumy_present() -> bool:
    try:
        import sumy  # noqa: F401

        return True
    except Exception:  # noqa: BLE001 - import may fail for reasons beyond ImportError
        return False


def _punkt_present() -> bool:
    """True if NLTK can locate the `punkt` tokenizer (project-local dir first)."""
    try:
        import nltk

        if settings.NLTK_DATA_DIR not in nltk.data.path:
            nltk.data.path.insert(0, settings.NLTK_DATA_DIR)
        nltk.data.find("tokenizers/punkt")
        return True
    except Exception:  # noqa: BLE001 - LookupError, missing package, etc.
        return False
