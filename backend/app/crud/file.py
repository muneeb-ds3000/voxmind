"""Data-access layer for uploaded files and their processed content.

The only place that talks to the ORM for these tables (layering rule:
routes/services -> crud -> models). Every user-facing lookup is scoped to a
``user_id`` so a caller can never read another user's rows (SRS 2.4.7).
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.models.enums import FileCategory, ProcessingStatus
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


def get_user_files(db: Session, user_id: int) -> list[UploadedFile]:
    """All of one user's files, newest first, with processed_content loaded."""
    stmt = (
        select(UploadedFile)
        .where(UploadedFile.user_id == user_id)
        .options(selectinload(UploadedFile.processed_content))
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
) -> ProcessedContent:
    """Store extracted text + embedded-image count and mark EXTRACTED."""
    pc.extracted_text = text
    pc.embedded_image_count = embedded_image_count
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


def delete_file(db: Session, uf: UploadedFile) -> None:
    """Delete the file row; the ORM cascade removes its ProcessedContent too."""
    db.delete(uf)
    db.commit()
