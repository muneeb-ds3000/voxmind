"""Image Understanding orchestrator — the FastAPI BackgroundTask (§3, §8).

``process_file`` is scheduled after ``POST /api/files/{id}/process`` returns
(BackgroundTasks is the locked v1 async mechanism). It consumes the records the
Document Input module parked and drives the terminal status transitions this
module owns:

    PENDING_OCR -> EXTRACTING -> {EXTRACTED | FAILED}

Routing (brief / §3.2-3.3):
  * IMAGE       -> OCR -> quality check -> useful text (OCR) | describe (A/B) |
                   sentinel (Tier C).
  * SCANNED_PDF -> rasterize pages (PyMuPDF @ SCANNED_PDF_DPI) -> OCR -> combine ->
                   quality check -> useful (OCR) | sentinel. OCR-only, never
                   image-described (multi-page rule).
  * DOCUMENT    -> embedded-image description pass (A/B) folded into the existing
                   text once; Tier C just flips the idempotency flag.

Like the Document Input task, it opens its OWN session bound to the same engine
as the request, so it works identically against the real DB and the in-memory
test DB. Any failure is logged in full server-side and surfaced to the user only
as a short, sanitized message (FR-21) — never a stack trace.

The OCR service and the image-description service sit behind seams, so tests
drive the whole pipeline end-to-end without the real model stack.
"""

from __future__ import annotations

import inspect
import logging
import shutil
from pathlib import Path

from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.tiers import Tier, get_active_tier, has_llm
from app.crud import audio as audio_crud
from app.crud import file as file_crud
from app.models.enums import FileCategory, FileType, ProcessingStatus
from app.models.processed_content import ProcessedContent
from app.models.uploaded_file import UploadedFile
from app.services import ai_queue, job_progress, rag, storage
from app.services.image_understanding import description
from app.services.models import registry
from app.services.models.errors import ModelUnavailableError
from app.services.ocr import ocr_service, quality

logger = logging.getLogger(__name__)

# No-text sentinel for a scanned PDF (distinct from the image sentinel: a
# multi-page document is OCR-only, never image-described).
_SCANNED_PDF_SENTINEL = "No readable text could be extracted from this document."

# Fallback message for any unexpected error (never leaks internals — FR-21).
_GENERIC_FAILURE = (
    "We couldn't process this file. It may be corrupt, or the required model "
    "engine may be unavailable."
)


def process_file(
    engine: Engine,
    processed_content_id: int,
    *,
    selected_images: list[int] | None = None,
    reanalyze: bool = False,
) -> None:
    """BackgroundTask entrypoint: process one file and record the outcome."""
    with Session(bind=engine, expire_on_commit=False) as db:
        pc = file_crud.get_processed_content(db, processed_content_id)
        if pc is None:  # pragma: no cover - record vanished (e.g. deleted)
            return
        uf = pc.uploaded_file
        had_audio = bool(audio_crud.list_for_processed_content(db, pc.id))
        fast_mode = registry.fast_mode_for_user(getattr(uf, "user", None))

        job_label = (
            "Analyzing images"
            if uf.category is FileCategory.DOCUMENT
            else "Reading pages"
        )
        file_crud.update_status(db, pc, ProcessingStatus.EXTRACTING)
        job_progress.ensure_started(pc.id, job_label)
        try:
            with (
                job_progress.job_scope(pc.id),
                registry.fast_mode_scope(fast_mode),
                ai_queue.slot("llm", priority=1, label=job_label, progress_id=pc.id),
            ):
                tier = get_active_tier().tier
                _route(
                    db,
                    uf,
                    pc,
                    tier,
                    selected_images=selected_images,
                    reanalyze=reanalyze,
                )
            job_progress.finish(pc.id)
        except job_progress.JobCancelledError:
            logger.info("Processing cancelled for uploaded_file_id=%s", uf.id)
            if pc.extracted_text and pc.extracted_text.strip():
                pc.status = (
                    ProcessingStatus.COMPLETED if had_audio else ProcessingStatus.EXTRACTED
                )
                pc.error_message = None
                db.add(pc)
                db.commit()
            else:
                file_crud.mark_failed(db, pc, "Extraction cancelled.")
            job_progress.discard_if_unfinished(pc.id)
        except ModelUnavailableError as exc:
            # These messages are already short + actionable (what to install/start).
            logger.exception(
                "Model unavailable processing uploaded_file_id=%s (%s)",
                uf.id,
                uf.category,
            )
            file_crud.mark_failed(db, pc, str(exc))
            job_progress.discard_if_unfinished(pc.id)
        except Exception:  # noqa: BLE001 - sanitize everything else, never re-raise
            logger.exception(
                "Processing failed for uploaded_file_id=%s (%s)",
                uf.id,
                uf.category,
            )
            file_crud.mark_failed(db, pc, _GENERIC_FAILURE)
            job_progress.discard_if_unfinished(pc.id)


def _route(
    db: Session,
    uf: UploadedFile,
    pc: ProcessedContent,
    tier: Tier,
    *,
    selected_images: list[int] | None = None,
    reanalyze: bool = False,
) -> None:
    """Dispatch by category and drive the terminal status."""
    if uf.category is FileCategory.IMAGE:
        _process_image(db, uf, pc, tier)
    elif uf.category is FileCategory.SCANNED_PDF:
        _process_scanned_pdf(db, uf, pc, tier)
    elif uf.category is FileCategory.DOCUMENT:
        _process_embedded_images(
            db,
            uf,
            pc,
            tier,
            selected_images=selected_images,
            reanalyze=reanalyze,
        )
    else:  # pragma: no cover - FileCategory is exhaustive
        raise ValueError(f"Unroutable category: {uf.category!r}")


def _process_image(
    db: Session, uf: UploadedFile, pc: ProcessedContent, tier: Tier
) -> None:
    """Standalone image: OCR, then quality-gated describe/sentinel fallback."""
    image_path = _image_path_for(uf)
    result = ocr_service.run_ocr([image_path], tier)
    useful, reason = quality.is_useful_text(result)

    if useful:
        file_crud.set_ocr_result(db, pc, result.text)
        _safe_index_rag(db, uf, pc, result.text)
        return

    logger.info("Image OCR not useful (%s); falling back by tier %s.", reason, tier)
    if has_llm(tier):
        desc = description.describe_image(image_path, tier)
        file_crud.set_description(db, pc, desc)
        _safe_index_rag(db, uf, pc, desc)
    else:
        # Tier D has no image model → the honest sentinel (§8.5).
        file_crud.set_no_text(db, pc, description.TIER_D_IMAGE_SENTINEL)


def _process_scanned_pdf(
    db: Session, uf: UploadedFile, pc: ProcessedContent, tier: Tier
) -> None:
    """Scanned/image PDF: rasterize every page, OCR, combine — OCR-only."""
    pdf_path = storage.absolute_path(uf.stored_path)
    pages_dir = storage.file_dir(uf.user_id, uf.id) / "ocr_pages"
    try:
        pages = _rasterize_pdf(pdf_path, settings.SCANNED_PDF_DPI, pages_dir)
        page_count = len(pages)
        # Pages are countable, and a long scan is minutes of work — report
        # them rather than leaving an indeterminate bar that looks hung.
        result = ocr_service.run_ocr(pages, tier, progress_id=pc.id)
    finally:
        shutil.rmtree(pages_dir, ignore_errors=True)

    useful, reason = quality.is_useful_text(result)
    if useful:
        # The rasterized page total is the only page count this path ever sees —
        # a scanned PDF never goes through a document extractor.
        file_crud.set_ocr_result(db, pc, result.text, page_count=page_count)
        _safe_index_rag(db, uf, pc, result.text)
    else:
        logger.info("Scanned-PDF OCR not useful (%s); recording sentinel.", reason)
        file_crud.set_no_text(db, pc, _SCANNED_PDF_SENTINEL, page_count=page_count)


def _process_embedded_images(
    db: Session,
    uf: UploadedFile,
    pc: ProcessedContent,
    tier: Tier,
    *,
    selected_images: list[int] | None = None,
    reanalyze: bool = False,
) -> None:
    """Describe a document's embedded images and fold them into its text once."""
    if description.should_describe_embedded(
        category=uf.category,
        embedded_image_count=pc.embedded_image_count,
        already_described=pc.embedded_images_described,
        tier=tier,
        force=reanalyze,
    ):
        embedded_dir = storage.embedded_dir(uf.user_id, uf.id)
        sig = inspect.signature(description.describe_embedded_images)
        kwargs: dict[str, object] = {}
        if "selected_indices" in sig.parameters:
            kwargs["selected_indices"] = selected_images
        if "progress_id" in sig.parameters:
            kwargs["progress_id"] = pc.id
        descriptions = description.describe_embedded_images(
            embedded_dir,
            tier,
            **kwargs,
        )
        base_text = (
            description.strip_embedded_descriptions(pc.extracted_text)
            if reanalyze
            else pc.extracted_text
        )
        new_text = description.append_embedded_descriptions(base_text, descriptions)
        file_crud.mark_embedded_done(db, pc, new_text)
        _safe_index_rag(db, uf, pc, new_text)
    else:
        # Tier C (no image model) or nothing to describe: flip the guard only.
        file_crud.mark_embedded_done(db, pc)


def _safe_index_rag(db: Session, uf: UploadedFile, pc: ProcessedContent, text: str | None) -> None:
    try:
        rag.index_document(
            db,
            file_id=uf.id,
            user_id=uf.user_id,
            text=text,
            page_count=pc.page_count,
            commit=True,
        )
    except Exception as exc:
        logger.warning("RAG indexing skipped after image pass for file %s: %s", uf.id, exc)


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _image_path_for(uf: UploadedFile) -> Path:
    """Resolve the on-disk image to OCR/describe (HEIC was normalized to PNG)."""
    path = storage.absolute_path(uf.stored_path)
    if uf.file_type is FileType.HEIC:
        normalized = path.with_name("normalized.png")
        if normalized.exists():
            return normalized
    return path


def _rasterize_pdf(pdf_path: Path, dpi: int, out_dir: Path) -> list[Path]:
    """Render each PDF page to a PNG at ``dpi`` for OCR (PyMuPDF)."""
    import fitz  # PyMuPDF (already a project dependency)

    out_dir.mkdir(parents=True, exist_ok=True)
    pages: list[Path] = []
    with fitz.open(pdf_path) as doc:
        for index, page in enumerate(doc, start=1):
            pixmap = page.get_pixmap(dpi=dpi)
            page_path = out_dir / f"page_{index}.png"
            pixmap.save(str(page_path))
            pages.append(page_path)
    return pages
