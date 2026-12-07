"""Shared helper functions and constants across /files sub-routers."""

from __future__ import annotations

from fastapi import HTTPException, status

from app.api.deps import DbSession
from app.crud import audio as audio_crud
from app.models.enums import ProcessingStatus
from app.models.processed_content import ProcessedContent
from app.models.uploaded_file import UploadedFile
from app.schemas.file import FileDetail

_DOCX_MEDIA_TYPE = (
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
)


def _file_detail(db: DbSession, uf: UploadedFile) -> FileDetail:
    """Serialize ``UploadedFile`` with live audio/study staleness flags."""
    pc = uf.processed_content
    audio_rows = (
        audio_crud.list_for_processed_content(db, pc.id) if pc is not None else []
    )
    return FileDetail.from_orm_file(uf, audio_rows=audio_rows)


def _ensure_text_job_allowed(pc: ProcessedContent | None) -> None:
    """Guard the Summarize/Explain trigger: 409 if a text job is already running,
    or the file is not ready.
    """
    if pc is not None and pc.status is ProcessingStatus.SUMMARIZING:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A processing job is already running for this file.",
        )
    if (
        pc is None
        or pc.status not in (ProcessingStatus.EXTRACTED, ProcessingStatus.COMPLETED)
        or not (pc.extracted_text and pc.extracted_text.strip())
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="File is not ready for text processing.",
        )


def _not_found() -> HTTPException:
    """404 for both missing and not-owned files (never leak existence)."""
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND, detail="File not found."
    )


def _ascii_filename(stem: str, label: str) -> str:
    """A filename safe for the plain ``filename=`` parameter (no quotes/newlines)."""
    safe = "".join(ch for ch in f"{stem} - {label}" if ch.isascii() and ch.isprintable())
    safe = safe.replace('"', "").replace("\\", "").strip() or "document"
    return f"{safe}.docx"
