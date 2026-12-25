"""Extraction pipeline — the FastAPI BackgroundTask entrypoint.

Runs after the upload response is returned (Impl. Ref. §9 — BackgroundTasks is
the locked v1 async mechanism). It owns the state transitions this module is
responsible for:

    UPLOADED -> EXTRACTING -> {EXTRACTED | PENDING_OCR | FAILED}

and the routing rules (brief / Impl. Ref. §3.2-3.3):
  * DOCUMENT  -> matching extractor; a PDF with too little text reclassifies to
                SCANNED_PDF and routes to OCR.
  * IMAGE     -> no extraction; PENDING_OCR (HEIC/HEIF normalized to PNG first).
  * SCANNED_PDF (already known) -> PENDING_OCR.

The task opens its OWN session bound to the same engine as the request (passed
in), so it works identically against the real DB and the in-memory test DB
without any dependency override. Any failure is logged in full server-side and
surfaced to the user only as a short, sanitized message (FR-21).
"""

from __future__ import annotations

import logging
import time
from pathlib import Path

from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.perf import record_perf
from app.crud import file as file_crud
from app.models.enums import FileCategory, FileType, ProcessingStatus
from app.models.processed_content import ProcessedContent
from app.models.uploaded_file import UploadedFile
from app.services import job_progress, storage
from app.services.extraction import artifact_cache, structure_normalizer
from app.services.extraction.extractors import (
    ExtractionResult,
    docx as docx_extractor,
    epub as epub_extractor,
    markdown as markdown_extractor,
    pdf as pdf_extractor,
    pptx as pptx_extractor,
    rtf as rtf_extractor,
    txt as txt_extractor,
)
from app.services.extraction.ingest import (
    IngestError,
    convert_heic_to_png,
    convert_legacy_office,
)

logger = logging.getLogger(__name__)

_GENERIC_FAILURE = (
    "We couldn't extract text from this file. It may be corrupt or an "
    "unsupported variation of the format."
)

# FileType -> extractor module (each exposes ``extract(path, embedded_dir)``).
_EXTRACTORS = {
    FileType.PDF: pdf_extractor,
    FileType.DOCX: docx_extractor,
    FileType.PPTX: pptx_extractor,
    FileType.EPUB: epub_extractor,
    FileType.TXT: txt_extractor,
    FileType.RTF: rtf_extractor,
    FileType.MARKDOWN: markdown_extractor,
}

# Document types whose embedded images we surface to disk.
_EMBEDS_IMAGES = {FileType.PDF, FileType.DOCX, FileType.PPTX}


def run_extraction(engine: Engine, processed_content_id: int) -> None:
    """BackgroundTask entrypoint: extract one file and record the outcome."""
    job_progress.start(processed_content_id, "Extracting document structure")
    try:
        with job_progress.job_scope(processed_content_id):
            with Session(bind=engine, expire_on_commit=False) as db:
                pc = file_crud.get_processed_content(db, processed_content_id)
                if pc is None:  # pragma: no cover - record vanished (e.g. deleted)
                    return
                uf = pc.uploaded_file

                file_crud.update_status(db, pc, ProcessingStatus.EXTRACTING)
                try:
                    _route(db, uf, pc)
                except job_progress.JobCancelledError:
                    if pc.extracted_text and pc.extracted_text.strip():
                        pc.status = ProcessingStatus.EXTRACTED
                        pc.error_message = None
                        db.add(pc)
                        db.commit()
                    else:
                        file_crud.mark_failed(db, pc, "Extraction cancelled.")
                    return
                except Exception as exc:  # noqa: BLE001 - we sanitize and never re-raise
                    logger.exception(
                        "Extraction failed for uploaded_file_id=%s (%s)",
                        uf.id,
                        uf.file_type,
                    )
                    file_crud.mark_failed(db, pc, _sanitize(exc))
                    return

                needs_ocr = pc.status is ProcessingStatus.PENDING_OCR
    finally:
        job_progress.clear(processed_content_id)

    # An image or scanned PDF has NO text until OCR runs, so the OCR pass is a
    # continuation of extraction rather than a separate opt-in step, and it
    # chains here — outside the session above, since process_file opens its own.
    #
    # This used to be the frontend's job, and it silently never happened: the
    # trigger tested the status on the upload *response*, which is built before
    # this background task runs and is therefore always UPLOADED, never
    # PENDING_OCR. Every scanned PDF and every image sat untouched until someone
    # noticed and pressed the button. Owning it here also means it no longer
    # depends on a browser tab staying open.
    #
    # Only the REQUIRED path chains. Describing the embedded images inside a
    # normal document leaves the row at EXTRACTED, so it stays opt-in.
    if needs_ocr:
        from app.services.image_understanding.pipeline import process_file

        process_file(engine, processed_content_id)


def _route(db: Session, uf: UploadedFile, pc: ProcessedContent) -> None:
    """Dispatch by category and drive the terminal status."""
    if uf.category is FileCategory.IMAGE:
        # Standalone image: normalize HEIC/HEIF, then hand off to OCR later.
        if uf.file_type is FileType.HEIC:
            convert_heic_to_png(storage.absolute_path(uf.stored_path))
        file_crud.update_status(db, pc, ProcessingStatus.PENDING_OCR)
        return

    if uf.category is FileCategory.SCANNED_PDF:
        file_crud.update_status(db, pc, ProcessingStatus.PENDING_OCR)
        return

    # --- DOCUMENT path ---
    file_path = storage.absolute_path(uf.stored_path)
    file_type = uf.file_type

    # Ingest shim: legacy DOC/PPT -> DOCX/PPTX, then extract the converted file.
    if file_type in (FileType.DOC, FileType.PPT):
        file_path = convert_legacy_office(file_path, file_type)
        file_type = FileType.DOCX if file_type is FileType.DOC else FileType.PPTX

    extractor = _EXTRACTORS.get(file_type)
    if extractor is None:  # pragma: no cover - every document type is mapped
        raise IngestError(f"No extractor available for {file_type.value}.")

    embedded_dir = (
        storage.embedded_dir(uf.user_id, uf.id)
        if file_type in _EMBEDS_IMAGES
        else None
    )
    t0 = time.perf_counter()
    cache_hit = False
    cached = artifact_cache.load_cached_extraction(
        getattr(uf, "content_sha256", None),
        file_type.value,
        embedded_dir,
    )
    if cached is not None:
        result = cached
        cache_hit = True
    else:
        result = extractor.extract(file_path, embedded_dir)
    record_perf(
        "extract",
        file_id=uf.id,
        file_type=file_type.value,
        pages=result.page_count,
        chars=len(result.text),
        images=result.embedded_image_count,
        cache_hit=cache_hit,
        wall_ms=round((time.perf_counter() - t0) * 1000.0, 1),
    )

    # A PDF that yields too little text is a scanned/image PDF -> OCR.
    if uf.file_type is FileType.PDF and _is_scanned(result):
        file_crud.set_category(db, uf, FileCategory.SCANNED_PDF)
        file_crud.update_status(db, pc, ProcessingStatus.PENDING_OCR)
        return

    if not cache_hit and len(result.text.strip()) >= 200:
        artifact_cache.save_cached_extraction(
            getattr(uf, "content_sha256", None),
            file_type.value,
            result,
            embedded_dir,
        )

    if job_progress.is_cancelled(pc.id) or db.get(ProcessedContent, pc.id) is None:
        logger.info("Skipping post-extraction write for cancelled/deleted pc_id=%s", pc.id)
        return

    raw_text = result.text
    unified_text = structure_normalizer.normalize_structure(
        raw_text, file_type=file_type.value
    )
    if raw_text.strip():
        try:
            storage.save_raw_extracted_text(uf.user_id, uf.id, raw_text)
            storage.set_extraction_version(uf.user_id, uf.id)
        except Exception as exc:
            logger.debug("Raw extraction sidecar skipped for file %s: %s", uf.id, exc)

    file_crud.set_extracted_text(
        db,
        pc,
        unified_text,
        embedded_image_count=result.embedded_image_count,
        page_count=result.page_count,
    )
    if job_progress.is_cancelled(pc.id):
        return
    try:
        from app.services import rag

        rag.index_document(
            db,
            file_id=uf.id,
            user_id=uf.user_id,
            text=unified_text,
            page_count=result.page_count,
            commit=True,
        )
    except Exception as exc:
        logger.warning("RAG indexing skipped after extraction for file %s: %s", uf.id, exc)


def _is_scanned(result: ExtractionResult) -> bool:
    """True when avg chars/page is below the configured scanned-PDF threshold."""
    pages = result.page_count or 1
    avg_chars_per_page = len(result.text.strip()) / pages
    return avg_chars_per_page < settings.SCANNED_PDF_MIN_CHARS_PER_PAGE


def _sanitize(exc: Exception) -> str:
    """Map an exception to a short, user-safe message (never a stack trace)."""
    if isinstance(exc, IngestError):
        return str(exc)
    return _GENERIC_FAILURE
