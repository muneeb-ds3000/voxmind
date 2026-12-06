"""Data-access layer for uploaded files and their processed content.

The only place that talks to the ORM for these tables (layering rule:
routes/services -> crud -> models). Every user-facing lookup is scoped to a
``user_id`` so a caller can never read another user's rows (SRS 2.4.7).
"""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session, load_only, selectinload

from app.crud import audio as audio_crud
from app.models.enums import ExtractionMethod, FileCategory, ProcessingStatus
from app.models.processed_content import ProcessedContent
from app.models.uploaded_file import UploadedFile


def create_file_record(
    db: Session,
    *,
    user_id: int,
    original_filename: str,
    file_type,
    category: FileCategory,
    mime_type: str,
    size_bytes: int,
    stored_path: str = "",
    content_sha256: str | None = None,
) -> UploadedFile:
    """Create the ``UploadedFile`` + its ``ProcessedContent`` (status UPLOADED).

    Flushes (so ``id`` is assigned and the storage path can be built) but does
    NOT commit — the caller saves the bytes, sets ``stored_path``, and commits
    once, so a disk-write failure rolls the whole thing back (nothing orphaned).
    """
    uf = UploadedFile(
        user_id=user_id,
        original_filename=original_filename,
        stored_path=stored_path,
        file_type=file_type,
        category=category,
        mime_type=mime_type,
        size_bytes=size_bytes,
        content_sha256=content_sha256,
    )
    db.add(uf)
    db.flush()  # assigns uf.id

    pc = ProcessedContent(
        uploaded_file_id=uf.id,
        status=ProcessingStatus.UPLOADED,
    )
    db.add(pc)
    db.flush()
    return uf


def find_duplicate_by_sha256(
    db: Session, user_id: int, content_sha256: str
) -> UploadedFile | None:
    """Return the user's most recent uploaded file matching ``content_sha256``, if any."""
    if not content_sha256:
        return None
    stmt = (
        select(UploadedFile)
        .where(
            UploadedFile.user_id == user_id,
            UploadedFile.content_sha256 == content_sha256,
        )
        .options(selectinload(UploadedFile.processed_content))
        .order_by(UploadedFile.id.desc())
        .limit(1)
    )
    return db.scalar(stmt)


def get_user_files(
    db: Session, user_id: int, *, include_text: bool = False
) -> list[UploadedFile]:
    """All of one user's files, newest first, with processed_content loaded."""
    if include_text:
        pc_opt = selectinload(UploadedFile.processed_content)
    else:
        pc_opt = selectinload(UploadedFile.processed_content).load_only(
            ProcessedContent.id,
            ProcessedContent.uploaded_file_id,
            ProcessedContent.status,
            ProcessedContent.page_count,
            ProcessedContent.embedded_image_count,
            ProcessedContent.error_message,
            ProcessedContent.updated_at,
        )
    stmt = (
        select(UploadedFile)
        .where(UploadedFile.user_id == user_id)
        .options(pc_opt)
        .order_by(UploadedFile.created_at.desc(), UploadedFile.id.desc())
    )
    return list(db.scalars(stmt).all())


def get_file_for_user(
    db: Session, user_id: int, file_id: int
) -> UploadedFile | None:
    """One file scoped to its owner. Returns ``None`` if not owned (-> 404)."""
    stmt = (
        select(UploadedFile)
        .where(UploadedFile.id == file_id, UploadedFile.user_id == user_id)
        .options(selectinload(UploadedFile.processed_content))
    )
    return db.scalar(stmt)


def get_processed_content(
    db: Session, processed_content_id: int
) -> ProcessedContent | None:
    """Load a ProcessedContent row by id (used by the extraction pipeline)."""
    return db.get(ProcessedContent, processed_content_id)


def update_status(
    db: Session, pc: ProcessedContent, status: ProcessingStatus
) -> ProcessedContent:
    """Set the processing status (and bump updated_at via the model onupdate)."""
    pc.status = status
    db.add(pc)
    db.commit()
    db.refresh(pc)
    return pc


def set_extracted_text(
    db: Session,
    pc: ProcessedContent,
    text: str,
    embedded_image_count: int = 0,
    page_count: int | None = None,
) -> ProcessedContent:
    """Store extracted text + embedded-image count and mark EXTRACTED.

    ``page_count`` stays NULL for formats with no page model (DOCX, TXT, EPUB,
    Markdown), so the UI can omit a page figure rather than invent one.
    """
    pc.extracted_text = text
    pc.embedded_image_count = embedded_image_count
    if page_count:
        pc.page_count = page_count
    pc.status = ProcessingStatus.EXTRACTED
    pc.error_message = None
    db.add(pc)
    db.commit()
    db.refresh(pc)
    return pc


def set_category(
    db: Session, uf: UploadedFile, category: FileCategory
) -> UploadedFile:
    """Reclassify a file (e.g. PDF -> SCANNED_PDF when text yield is too low)."""
    uf.category = category
    db.add(uf)
    db.commit()
    db.refresh(uf)
    return uf


def mark_failed(
    db: Session, pc: ProcessedContent, error_message: str
) -> ProcessedContent:
    """Mark FAILED with a sanitized, user-facing message (FR-21)."""
    pc.status = ProcessingStatus.FAILED
    pc.error_message = error_message
    db.add(pc)
    db.commit()
    db.refresh(pc)
    return pc


# --------------------------------------------------------------------------- #
# Image Understanding module: OCR / description outcomes.
# All of OCR text, image descriptions, and the sentinel land in the single
# ``extracted_text`` column (convergence design); ``extraction_method`` records
# which path produced it. Each helper marks the record EXTRACTED and clears any
# prior error, mirroring ``set_extracted_text`` above.
# --------------------------------------------------------------------------- #
def set_ocr_result(
    db: Session, pc: ProcessedContent, text: str, page_count: int | None = None
) -> ProcessedContent:
    """Store OCR-read text (extraction_method = OCR).

    ``page_count`` carries the rasterized page total for a scanned PDF, which is
    the only place that number is known — the file never went through a
    document extractor.
    """
    return _set_extraction_outcome(
        db, pc, text, ExtractionMethod.OCR, page_count=page_count
    )


def set_description(
    db: Session, pc: ProcessedContent, text: str
) -> ProcessedContent:
    """Store a VLM image description (extraction_method = IMAGE_DESCRIPTION)."""
    return _set_extraction_outcome(db, pc, text, ExtractionMethod.IMAGE_DESCRIPTION)


def set_no_text(
    db: Session, pc: ProcessedContent, sentinel: str, page_count: int | None = None
) -> ProcessedContent:
    """Store a sentinel message when no text/description was produced (NONE).

    The sentinel is a *status*, not content: ``extraction_method == NONE`` is the
    machine-readable signal the UI keys off to render an empty state rather than
    printing the message as if it were the document's text.
    """
    return _set_extraction_outcome(
        db, pc, sentinel, ExtractionMethod.NONE, page_count=page_count
    )


def _set_extraction_outcome(
    db: Session,
    pc: ProcessedContent,
    text: str,
    method: ExtractionMethod,
    page_count: int | None = None,
) -> ProcessedContent:
    pc.extracted_text = text
    pc.extraction_method = method
    if page_count:
        pc.page_count = page_count
    # This IS the image-analysis pass for a standalone image or scanned PDF —
    # every one of these outcomes replaces the record's text, so any earlier
    # summary is now stale by the same rule as the embedded pass.
    pc.image_analysis_completed_at = datetime.now(timezone.utc)
    pc.status = ProcessingStatus.EXTRACTED
    pc.error_message = None
    db.add(pc)
    db.commit()
    db.refresh(pc)
    return pc


def mark_embedded_done(
    db: Session, pc: ProcessedContent, text: str | None = None
) -> ProcessedContent:
    """Flip the embedded-image idempotency guard (§3.3), optionally updating text.

    On Tiers A/B ``text`` is the document text with the embedded-image
    descriptions folded in; on Tier C (no image model) ``text`` is ``None`` and
    only the flag is set. Either way the record stays EXTRACTED. Setting the flag
    is what stops a re-run from double-appending.
    """
    if text is not None:
        pc.extracted_text = text
    pc.embedded_images_described = True
    pc.image_analysis_completed_at = datetime.now(timezone.utc)
    pc.status = ProcessingStatus.EXTRACTED
    pc.error_message = None
    db.add(pc)
    db.commit()
    db.refresh(pc)
    return pc


# --------------------------------------------------------------------------- #
# Text Understanding module: Summarize / Explain outcomes.
# Both write to their OWN column (summary vs explanation — two distinct
# features) and return the record to EXTRACTED (the content stays available
# throughout). The transient SUMMARIZING state is driven via ``update_status``.
# --------------------------------------------------------------------------- #
def set_summary(
    db: Session, pc: ProcessedContent, summary: str
) -> ProcessedContent:
    """Store the Summarize result and return the record to EXTRACTED."""
    pc.summary = summary
    pc.summary_generated_at = datetime.now(timezone.utc)
    pc.status = ProcessingStatus.EXTRACTED
    pc.error_message = None
    db.add(pc)
    db.commit()
    db.refresh(pc)
    return pc


def set_explanation(
    db: Session, pc: ProcessedContent, explanation: str
) -> ProcessedContent:
    """Store the Explain result and return the record to EXTRACTED."""
    pc.explanation = explanation
    pc.explanation_generated_at = datetime.now(timezone.utc)
    pc.status = ProcessingStatus.EXTRACTED
    pc.error_message = None
    db.add(pc)
    db.commit()
    db.refresh(pc)
    return pc


def set_text_unavailable(
    db: Session, pc: ProcessedContent, message: str
) -> ProcessedContent:
    """Record that a text op isn't available on this tier (e.g. Tier C Explain).

    Leaves the record EXTRACTED with the target column NULL — this is NOT a
    processing failure, so the content stays usable for Summarize / Full Text.
    Defense-in-depth for the endpoint's tier gate (which returns 400 first).
    """
    pc.error_message = message
    pc.status = ProcessingStatus.EXTRACTED
    db.add(pc)
    db.commit()
    db.refresh(pc)
    return pc


def delete_file(db: Session, uf: UploadedFile) -> None:
    """Delete the file and everything hanging off it, in one transaction.

    ``UploadedFile -> ProcessedContent`` is removed by the ORM cascade
    (``delete-orphan`` on that relationship). ``GeneratedAudio``, however, is
    forward-only (no back-reference / ORM cascade from the finalized
    ``ProcessedContent``) and SQLite leaves FK enforcement off, so its row would
    otherwise be orphaned — the History module's integration touch. We therefore
    delete it explicitly **first**, then the file (the on-disk audio bytes are
    removed by the route, mirroring how it removes the upload directory).
    """
    pc = uf.processed_content
    if pc is not None:
        for audio in audio_crud.list_for_processed_content(db, pc.id):
            db.delete(audio)
    db.delete(uf)
    db.commit()
