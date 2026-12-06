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
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass

from app.core.config import settings
from app.core.tiers.tier import Tier
from app.services.models import ollama_client
from app.services.models.errors import ModelUnavailableError

logger = logging.getLogger(__name__)


class Task(str, enum.Enum):
    """A model-consuming stage. Image Understanding uses OCR / IMAGE_DESCRIPTION;
    Text Understanding adds SUMMARIZE / EXPLAIN; Audio Generation adds TTS."""

    OCR = "OCR"
    IMAGE_DESCRIPTION = "IMAGE_DESCRIPTION"
    # --- Text Understanding module (§8.3/§8.4) — the "text role" per tier ---
    SUMMARIZE = "SUMMARIZE"
    EXPLAIN = "EXPLAIN"
    # --- Audio Generation module (§8.6) — the "tts role" per tier -----------
    TTS = "TTS"


class Engine(str, enum.Enum):
    """The concrete engine backing a task on a given tier."""

    TESSERACT = "TESSERACT"
    PADDLEOCR = "PADDLEOCR"
    RAPIDOCR = "RAPIDOCR"
    OLLAMA = "OLLAMA"          # Gemma over the local Ollama server
    SUMY = "SUMY"             # extractive summarizer (Tier C Summarize — no model)
    NONE = "NONE"             # no model (Tier C image/Explain → sentinel/reject)
    # --- TTS engines (§8.6, XTTS excluded for licensing — §8.8) -------------
    PIPER = "PIPER"           # Tier C — pure-CPU ONNX neural voice, tiny
    KOKORO = "KOKORO"         # Tier B, and Tier A CPU-only fallback
    CHATTERBOX = "CHATTERBOX"  # Tier A + usable GPU — premium voice (GPU-bound)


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
    Tier.A: Engine.RAPIDOCR,
    Tier.B: Engine.RAPIDOCR,
    Tier.C: Engine.RAPIDOCR,
    Tier.D: Engine.RAPIDOCR,
    Tier.BELOW_MIN: Engine.RAPIDOCR,
}

# Image-description engine per tier (Tier D / BELOW_MIN have no image model).
_IMAGE_ENGINE: dict[Tier, Engine] = {
    Tier.A: Engine.OLLAMA,
    Tier.B: Engine.OLLAMA,
    Tier.C: Engine.OLLAMA,
    Tier.D: Engine.NONE,
    Tier.BELOW_MIN: Engine.NONE,
}

# Summarize engine per tier: A/B/C = Ollama VLM/LLM, D/BELOW_MIN = `sumy` extractive.
_SUMMARIZE_ENGINE: dict[Tier, Engine] = {
    Tier.A: Engine.OLLAMA,
    Tier.B: Engine.OLLAMA,
    Tier.C: Engine.OLLAMA,
    Tier.D: Engine.SUMY,
    Tier.BELOW_MIN: Engine.SUMY,
}

# Explain engine per tier: A/B/C = Ollama LLM; D/BELOW_MIN have NO instruction-
# following model, so Explain is not available there (NONE -> the caller rejects).
_EXPLAIN_ENGINE: dict[Tier, Engine] = {
    Tier.A: Engine.OLLAMA,
    Tier.B: Engine.OLLAMA,
    Tier.C: Engine.OLLAMA,
    Tier.D: Engine.NONE,
    Tier.BELOW_MIN: Engine.NONE,
}

# TTS voice per tier — Kokoro everywhere. This REPLACES the original per-tier
# matrix (§8.6: Tier A→Chatterbox, B→Kokoro, C→Piper), and the reason is a
# measured defect rather than a preference.
#
# Chatterbox truncates. Its library hardcodes `max_new_tokens=1000` in
# tts.py — with its own "TODO: use the value in config" beside it, and no
# parameter to raise it — which is a hard ceiling of 40.0 seconds of audio per
# call. Measured: 1000 and 2000 characters both return exactly 40.0s. Reading a
# 38-page document, roughly two thirds of every segment was silently discarded
# and the voice degraded as it hit the ceiling. It also runs at ~1.37x
# real-time, so an audiobook takes longer than listening to it.
#
# Kokoro has no such ceiling (a measured, constant 15.2 chars/second of audio
# from 500 to 5000 characters) and runs at ~0.02 real-time on GPU — 50x faster
# than playback, turning a 33-minute document from ~45 minutes of synthesis into
# ~30 seconds. It is also viable without a GPU (~0.59 real-time), which is what
# lets one engine serve every tier.
#
# Piper remains implemented and is still the lightest option, but a single voice
# across all tiers means the product sounds the same on every machine — the
# tier should change how fast it is, not who is reading to you.
_TTS_PRIMARY: dict[Tier, Engine] = {
    Tier.A: Engine.KOKORO,
    Tier.B: Engine.KOKORO,
    Tier.C: Engine.KOKORO,
    Tier.D: Engine.KOKORO,
    Tier.BELOW_MIN: Engine.KOKORO,
}
# No GPU-gated fallback any more: Kokoro is the primary everywhere and runs on
# CPU, so there is no hardware modifier left for this task to branch on.
_TTS_FALLBACK: dict[Tier, Engine] = {}


_FAST_MODE: ContextVar[bool] = ContextVar("voxmind_fast_mode", default=False)


def is_fast_mode_active() -> bool:
    """True when Fast Mode (Qwen 3.5 2B Q4_K_M on Tiers A/B) is active in this context."""
    return bool(_FAST_MODE.get())


@contextmanager
def fast_mode_scope(enabled: bool):
    """Enable/disable Fast Mode within the active request or background task."""
    token = _FAST_MODE.set(bool(enabled))
    try:
        yield
    finally:
        _FAST_MODE.reset(token)


def _gemma_model_for_tier(tier: Tier) -> str | None:
    if _FAST_MODE.get() and tier in (Tier.A, Tier.B):
        return settings.OLLAMA_MODEL_TIER_C
    if tier is Tier.A:
        return settings.OLLAMA_MODEL_TIER_A
    if tier is Tier.B:
        return settings.OLLAMA_MODEL_TIER_B
    if tier is Tier.C:
        return settings.OLLAMA_MODEL_TIER_C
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


def resolve_tts(tier: Tier, gpu_usable: bool) -> ModelSpec:
    """Return the TTS engine for a tier — Kokoro on all of them.

    ``model`` stays ``None``: each TTS engine wrapper isolates its own package
    API and voice-model id, exactly as the OCR engines carry no ``model`` here.

    ``gpu_usable`` is now accepted and ignored. The signature is kept because
    the GPU genuinely governs how *fast* synthesis is (~0.02 vs ~0.59
    real-time), so a future engine could branch on it again; the current answer
    simply does not depend on it, since Kokoro is viable either way.
    """
    engine = _TTS_FALLBACK.get(tier, _TTS_PRIMARY[tier]) if not gpu_usable else _TTS_PRIMARY[tier]
    return ModelSpec(tier=tier, task=Task.TTS, engine=engine, model=None)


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


def check_tts_available(tier: Tier, gpu_usable: bool) -> None:
    """Raise ``ModelUnavailableError`` if this machine's TTS voice is not
    installed; return ``None`` when the selected engine is present.

    Checks only the ONE engine the tier + GPU flag selects (§7's "install only
    what this machine needs"): Chatterbox on GPU Tier A, else Kokoro on Tier A/B,
    Piper on Tier C. Mirrors ``check_available`` and is mockable in tests.
    """
    _require_tts_engine(resolve_tts(tier, gpu_usable).engine)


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


# The one-liner that actually works, kept in ONE place so the runtime error, the
# manifest hint and requirements.txt cannot drift apart.
#
# Two non-obvious requirements, both confirmed against the installed NLTK:
#  * the target directory must be ABSOLUTE **and** already present in
#    ``nltk.data.path`` — otherwise the downloader refuses with "Security
#    Violation: Unauthorized path" and silently returns False;
#  * ``punkt_tab`` is needed alongside ``punkt`` from NLTK 3.9 onward.
PUNKT_DOWNLOAD_COMMAND = (
    'python -c "import nltk,pathlib;'
    "d=str(pathlib.Path('{dir}').resolve());"
    "nltk.data.path.insert(0,d);"
    "nltk.download('punkt',download_dir=d);"
    "nltk.download('punkt_tab',download_dir=d)\""
).format(dir=settings.NLTK_DATA_DIR)


def _require_sumy() -> None:
    """Tier C Summarize needs `sumy` importable and its `punkt` data present."""
    if not _sumy_present():
        raise ModelUnavailableError(
            "Tier C summarization requires `sumy` — run `pip install sumy nltk`."
        )
    if not _punkt_present():
        raise ModelUnavailableError(
            "The NLTK `punkt` tokenizer for `sumy` is missing. Download it once "
            f"with: {PUNKT_DOWNLOAD_COMMAND}"
        )


def _require_tts_engine(engine: Engine) -> None:
    """Actionable install hint for a missing TTS voice package (§8.6)."""
    if engine is Engine.PIPER and not _piper_present():
        raise ModelUnavailableError(
            "Tier C text-to-speech requires Piper — run `pip install piper-tts`."
        )
    if engine is Engine.KOKORO and not _kokoro_present():
        raise ModelUnavailableError(
            "This tier's voice requires Kokoro-82M — run `pip install kokoro "
            "soundfile`."
        )
    if engine is Engine.CHATTERBOX and not _chatterbox_present():
        raise ModelUnavailableError(
            "The premium Tier A voice requires Chatterbox (with PyTorch + CUDA) — "
            "run `pip install chatterbox-tts soundfile`."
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


def nltk_punkt_present() -> bool:
    """Public alias — the provisioning/setup layer reuses this readiness check so
    the `punkt` presence logic lives in exactly one place."""
    return _punkt_present()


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


def _piper_present() -> bool:
    try:
        import piper  # noqa: F401

        return True
    except Exception:  # noqa: BLE001 - import may fail for reasons beyond ImportError
        return False


def _kokoro_present() -> bool:
    try:
        import kokoro  # noqa: F401

        return True
    except Exception:  # noqa: BLE001
        return False


def _chatterbox_present() -> bool:
    try:
        import chatterbox  # noqa: F401

        return True
    except Exception:  # noqa: BLE001
        return False
