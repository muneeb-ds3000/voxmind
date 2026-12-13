"""OCR orchestration: ``run_ocr(image_paths, tier) -> OCRResult`` (§8.2).

Routes to the tier's engine via the registry and runs it through the sequential
runtime (load → recognize → free). Tier A is special: RapidOCR is a fast
**pre-pass**, and Gemma 4 12B is invoked as the OCR fallback **only** when the
pre-pass fails the quality check (a genuinely image-like page). The VLM is never
run when RapidOCR already produced useful text — that is the whole point of
keeping OCR separate from the VLM on Tier A.

Engines and the Ollama client sit behind seams (``engines.get_engine`` and the
``ollama_client`` module) so tests inject fakes and this runs without models.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from pathlib import Path

from app.core.tiers.tier import Tier
from app.services import job_progress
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


def run_ocr(
    image_paths: Sequence[str | Path],
    tier: Tier,
    progress_id: int | None = None,
) -> OCRResult:
    """Extract text from one or more images using the tier's OCR engine.

    ``progress_id`` is the ``ProcessedContent`` id to report page progress
    under. A scanned PDF is OCR'd at roughly three seconds a page, so a forty
    page scan spent two minutes behind an indeterminate bar — indistinguishable
    from a job that has hung. Pages are the one thing here that is genuinely
    countable, so they are counted.

    Pages are fed to the engine one at a time when progress is being reported.
    That is not extra work: both engines already loop over the paths internally,
    so this moves the loop out rather than adding one.
    """
    paths = [Path(p) for p in image_paths]
    spec = registry.resolve(tier, Task.OCR)

    with runtime.load_model(spec, lambda: engines.get_engine(spec.engine)) as engine:
        if progress_id is None or len(paths) < 2:
            result = engine.recognize(paths)
        else:
            result = _recognize_with_progress(engine, paths, progress_id)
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


def _recognize_with_progress(engine, paths: list[Path], progress_id: int) -> OCRResult:
    """Recognize page by page, reporting each one, then merge into one result.

    When the engine supports ``preprocess_page`` + ``recognize_prepared`` (e.g.
    RapidOCREngine), image decoding and border-padding for upcoming pages run
    concurrently in a small worker pool while ONNX runs sequentially in order.
    """
    job_progress.start(progress_id, "Reading pages", total=len(paths))

    if len(paths) >= 3 and callable(getattr(engine, "recognize_batch", None)):
        return engine.recognize_batch(
            paths,
            on_page_done=lambda: job_progress.advance(progress_id),
            cancel_check=lambda: job_progress.raise_if_cancelled(progress_id),
        )

    texts: list[str] = []
    confidences: list[float] = []
    engine_name = getattr(engine, "name", "ocr")

    can_prefetch = (
        len(paths) > 1
        and callable(getattr(engine, "preprocess_page", None))
        and callable(getattr(engine, "recognize_prepared", None))
    )
    if can_prefetch:
        from concurrent.futures import ThreadPoolExecutor

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(engine.preprocess_page, p) for p in paths]
            for fut in futures:
                prepared = fut.result()
                page = engine.recognize_prepared(prepared)
                if page.text.strip():
                    texts.append(page.text.strip())
                if page.avg_confidence is not None:
                    confidences.append(page.avg_confidence)
                engine_name = page.engine or engine_name
                job_progress.advance(progress_id)
    else:
        for path in paths:
            page = engine.recognize([path])
            if page.text.strip():
                texts.append(page.text.strip())
            if page.avg_confidence is not None:
                confidences.append(page.avg_confidence)
            engine_name = page.engine or engine_name
            job_progress.advance(progress_id)

    return OCRResult(
        text="\n".join(texts).strip(),
        avg_confidence=(sum(confidences) / len(confidences)) if confidences else None,
        engine=engine_name,
    )


def _gemma_ocr_fallback(spec: ModelSpec, paths: Sequence[Path]) -> str:
    """Transcribe each image with Gemma and join the results."""
    assert spec.model is not None  # Tier A fallback always carries a model tag
    ollama_client.require_ready(spec.model)
    parts: list[str] = []
    for path in paths:
        try:
            out = ollama_client.generate_with_image(
                spec.model, _OCR_FALLBACK_PROMPT, path, temperature=0.2
            )
        except TypeError:
            out = ollama_client.generate_with_image(spec.model, _OCR_FALLBACK_PROMPT, path)
        if out:
            parts.append(out)
    return "\n".join(parts).strip()
