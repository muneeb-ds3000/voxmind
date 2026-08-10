"""OCR orchestration: ``run_ocr(image_paths, tier) -> OCRResult`` (§8.2).

Routes to the tier's engine via the registry and runs it through the sequential
runtime (load → recognize → free). Tier A is special: PaddleOCR is a fast
**pre-pass**, and Gemma 12B is invoked as the OCR fallback **only** when the
pre-pass fails the quality check (a genuinely image-like page). The VLM is never
run when PaddleOCR already produced useful text — that is the whole point of
keeping OCR separate from the VLM on Tier A.

Engines and the Ollama client sit behind seams (``engines.get_engine`` and the
``ollama_client`` module) so tests inject fakes and this runs without models.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from pathlib import Path

from app.core.tiers.tier import Tier
from app.services.models import ollama_client, registry, runtime
from app.services.models.registry import ModelSpec, Task
from app.services.ocr import engines, quality
from app.services.ocr.engines import OCRResult

logger = logging.getLogger(__name__)

# Prompt for the Tier A OCR fallback (VLM transcribes rather than describes).
_OCR_FALLBACK_PROMPT = (
    "Read and transcribe all text visible in this image exactly as it appears. "
    "Output only the transcribed text, with no commentary or description. "
    "If there is no readable text, output nothing."
)


def run_ocr(image_paths: Sequence[str | Path], tier: Tier) -> OCRResult:
    """Extract text from one or more images using the tier's OCR engine."""
    paths = [Path(p) for p in image_paths]
    spec = registry.resolve(tier, Task.OCR)

    with runtime.load_model(spec, lambda: engines.get_engine(spec.engine)) as engine:
        result = engine.recognize(paths)
    logger.info(
        "OCR via %s: %d chars, avg_confidence=%s",
        result.engine,
        len(result.text),
        result.avg_confidence,
    )

    # Tier A only: fall back to the VLM if the fast pre-pass wasn't useful.
    fallback = registry.ocr_fallback_spec(tier)
    if fallback is not None:
        useful, reason = quality.is_useful_text(result)
        if not useful:
            logger.info("Tier A OCR pre-pass weak (%s); using Gemma OCR fallback.", reason)
            text = _gemma_ocr_fallback(fallback, paths)
            if text:
                result = OCRResult(
                    text=text, avg_confidence=None, engine="gemma-ocr-fallback"
                )

    return result


def _gemma_ocr_fallback(spec: ModelSpec, paths: Sequence[Path]) -> str:
    """Transcribe each image with Gemma and join the results."""
    assert spec.model is not None  # Tier A fallback always carries a model tag
    ollama_client.require_ready(spec.model)
    parts: list[str] = []
    for path in paths:
        out = ollama_client.generate_with_image(spec.model, _OCR_FALLBACK_PROMPT, path)
        if out:
            parts.append(out)
    return "\n".join(parts).strip()
