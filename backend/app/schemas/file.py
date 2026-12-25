"""Pydantic schemas for the Document Input module.

Request/response shapes only — never the ORM models. The ``status`` lives on the
one-to-one ``ProcessedContent`` row, so these views flatten it onto the file
representation. Builder classmethods (``from_orm``) keep the route layer thin.

These responses never include ``stored_path`` or any on-disk location: raw bytes
are reachable only through authenticated endpoints, never a path or public URL
(SRS 2.4.6 / 2.4.7).
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Iterable, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models.enums import (
    ExtractionMethod,
    FileCategory,
    FileType,
    OutputMode,
    ProcessingStatus,
)
from app.models.uploaded_file import UploadedFile
from app.services.audio import narration_prefs
from app.services.math_notation import math_notation_warning


def _aware(value: datetime | None) -> datetime | None:
    """Attach UTC to naive timestamps (SQLite returns naive; we store UTC)."""
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


class FileRead(BaseModel):
    """List/upload view: metadata + current processing status."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    original_filename: str
    collection_id: int | None = None
    file_type: FileType
    category: FileCategory
    mime_type: str
    size_bytes: int
    status: ProcessingStatus
    # Cheap scalars the library list needs for its cards (page/image chips), so
    # the list view doesn't have to fetch every file's detail to render them.
    page_count: int | None
    embedded_image_count: int
    created_at: datetime

    @field_validator("created_at")
    @classmethod
    def _ensure_aware(cls, v: datetime) -> datetime:
        return _aware(v)

    @classmethod
    def from_orm_file(cls, uf: UploadedFile) -> "FileRead":
        pc = uf.processed_content
        return cls(
            id=uf.id,
            original_filename=uf.original_filename,
            collection_id=uf.collection_id,
            file_type=uf.file_type,
            category=uf.category,
            mime_type=uf.mime_type,
            size_bytes=uf.size_bytes,
            status=pc.status if pc is not None else ProcessingStatus.UPLOADED,
            page_count=pc.page_count if pc is not None else None,
            embedded_image_count=pc.embedded_image_count if pc is not None else 0,
            created_at=uf.created_at,
        )


class FileDetail(FileRead):
    """Detail view: adds the extracted text and processing outcome fields."""

    extracted_text: str | None
    raw_extracted_text: str | None = None
    # Text Understanding outputs — two DISTINCT features, each in its own column.
    # NULL until the user requests that operation (§12.3): Summarize (all tiers),
    # Explain (Tiers A/B only). This is a response-shape addition, not a DB change.
    summary: str | None
    explanation: str | None
    # How the text was produced (Image Understanding). NULL until OCR/description
    # runs (or a Document Input follow-up sets DOCUMENT_PARSE).
    extraction_method: ExtractionMethod | None
    embedded_images_described: bool
    # Freshness stamps. The image pass rewrites ``extracted_text``, so an output
    # whose stamp predates ``image_analysis_completed_at`` was derived from text
    # the user is no longer looking at — that comparison is what lets the Result
    # page warn instead of quietly serving a stale summary.
    image_analysis_completed_at: datetime | None
    summary_generated_at: datetime | None
    explanation_generated_at: datetime | None
    full_text_edited_at: datetime | None = None
    audio_stale_modes: list[OutputMode] = Field(default_factory=list)
    study_pack_stale: bool = False
    error_message: str | None
    updated_at: datetime | None
    # Honest disclosure that equation content may not survive extraction or read
    # correctly as audio (§12.7). Computed from the text at read time — not a
    # column — so it stays correct after any pass that rewrites ``extracted_text``.
    # Null for ordinary prose; presence is the signal, as with ``error_message``.
    math_notation_warning: str | None

    @field_validator(
        "updated_at",
        "image_analysis_completed_at",
        "summary_generated_at",
        "explanation_generated_at",
        "full_text_edited_at",
    )
    @classmethod
    def _ensure_aware_optional(cls, v: datetime | None) -> datetime | None:
        return _aware(v)

    @classmethod
    def from_orm_file(
        cls,
        uf: UploadedFile,
        *,
        audio_rows: Iterable[object] | None = None,
    ) -> "FileDetail":
        pc = uf.processed_content
        from app.services import storage

        raw_sidecar = (
            storage.read_raw_extracted_text(uf.user_id, uf.id)
            if pc is not None and pc.extracted_text
            else None
        )
        return cls(
            id=uf.id,
            original_filename=uf.original_filename,
            collection_id=uf.collection_id,
            file_type=uf.file_type,
            category=uf.category,
            mime_type=uf.mime_type,
            size_bytes=uf.size_bytes,
            status=pc.status if pc is not None else ProcessingStatus.UPLOADED,
            page_count=pc.page_count if pc is not None else None,
            embedded_image_count=pc.embedded_image_count if pc is not None else 0,
            created_at=uf.created_at,
            extracted_text=pc.extracted_text if pc is not None else None,
            raw_extracted_text=raw_sidecar,
            summary=pc.summary if pc is not None else None,
            explanation=pc.explanation if pc is not None else None,
            extraction_method=pc.extraction_method if pc is not None else None,
            embedded_images_described=(
                pc.embedded_images_described if pc is not None else False
            ),
            image_analysis_completed_at=(
                pc.image_analysis_completed_at if pc is not None else None
            ),
            summary_generated_at=(
                pc.summary_generated_at if pc is not None else None
            ),
            explanation_generated_at=(
                pc.explanation_generated_at if pc is not None else None
            ),
            full_text_edited_at=narration_prefs.full_text_edited_at(pc),
            audio_stale_modes=narration_prefs.audio_stale_modes(pc, audio_rows),
            study_pack_stale=narration_prefs.is_study_pack_stale(pc),
            error_message=pc.error_message if pc is not None else None,
            updated_at=pc.updated_at if pc is not None else None,
            math_notation_warning=math_notation_warning(
                pc.extracted_text if pc is not None else None
            ),
        )


class JobProgressRead(BaseModel):
    """Step progress for a running job (§5.14).

    Present ONLY while a job with genuinely countable units is running — a long
    document summarized chunk by chunk, or audio synthesized segment by segment.
    A short document is one model call, so it reports nothing and the UI shows an
    indeterminate bar rather than a percentage nobody could stand behind.
    """

    stage: str
    current: int
    total: int
    # False when there is only one unit; the client must not render a percentage.
    determinate: bool
    # While running: time so far. Once done: the final duration, frozen.
    elapsed_seconds: float
    # Estimated remaining seconds via moving average on multi-unit jobs.
    eta_seconds: float | None = None
    # True once the job has finished, which is what lets the UI switch from
    # "2:14 elapsed" to "Generated in 2m 14s" instead of dropping the number.
    done: bool = False
    # Global AI queue wait state when waiting behind another running heavy task.
    queued: bool = False
    queue_position: int = 0
    waiting_for: str | None = None


class FileStatus(BaseModel):
    """Lightweight polling view for ``GET /{id}/status``."""

    status: ProcessingStatus
    error_message: str | None = None
    # Null whenever nothing is being tracked — which includes every single-step
    # job, not just idle records.
    progress: JobProgressRead | None = None


class ContentEdit(BaseModel):
    """A user's own edit to the text of one output mode.

    Markdown, not rich text: everything downstream reads Markdown — the speech
    layer strips it, the Word export maps `##` to real headings, the viewer
    renders it. An editor emitting HTML would break all three, so the editor
    speaks the format the rest of the app already speaks.
    """

    mode: OutputMode
    # Generous but bounded. Extracted text of a long PDF is legitimately large;
    # an unbounded field is a way to fill the disk one request at a time.
    text: str = Field(..., min_length=1, max_length=1_000_000)


class EmbeddedImageItem(BaseModel):
    """Pre-analysis preview item for an extracted embedded visual."""

    index: int
    name: str
    url: str
    width: int | None = None
    height: int | None = None
    size_bytes: int
    is_duplicate: bool = False
    is_likely_decorative: bool = False
    filter_reason: str | None = None
    default_selected: bool = True
    page: int | None = None
    y_ratio: float | None = None
    before_text: str | None = None
    after_text: str | None = None
    placement: str | None = None
    page_count: int | None = None


class EmbeddedImagesListResponse(BaseModel):
    """All extracted embedded images for a file plus smart filter counts."""

    file_id: int
    total: int
    suggested_count: int
    images: list[EmbeddedImageItem]


class ProcessFileRequest(BaseModel):
    """Optional subset of 1-based embedded image indices to analyze."""

    selected_images: list[int] | None = None
    reanalyze: bool = False


NoteColor = Literal["sunny", "blue", "mint", "coral"]


class StudyNoteRead(BaseModel):
    """A saved inline highlight and/or study margin note on a document."""

    id: str
    mode: OutputMode
    quote: str = ""
    note: str = ""
    color: NoteColor = "sunny"
    block_line: int | None = None
    created_at: str
    updated_at: str


class StudyNoteCreate(BaseModel):
    """Payload to create a document highlight or study margin note."""

    mode: OutputMode = OutputMode.FULL_TEXT
    quote: str = Field(default="", max_length=2000)
    note: str = Field(default="", max_length=4000)
    color: NoteColor = "sunny"
    block_line: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def _require_quote_or_note(self) -> "StudyNoteCreate":
        if not self.quote.strip() and not self.note.strip():
            raise ValueError("Provide a highlighted passage or a study note.")
        return self


class StudyNoteUpdate(BaseModel):
    """Partial update for a study note's text or highlight color."""

    note: str | None = Field(default=None, max_length=4000)
    color: NoteColor | None = None


class StudyNotesListResponse(BaseModel):
    """All study highlights & notes stored on a document."""

    file_id: int
    notes: list[StudyNoteRead]


class AudioBookmarkExportItem(BaseModel):
    """Client-side audio timestamp bookmark forwarded for unified DOCX export."""

    mode: str = Field(..., min_length=1, max_length=32)
    time_label: str = Field(..., min_length=1, max_length=32)
    label: str = Field(..., min_length=1, max_length=300)


class StudyNotesExportRequest(BaseModel):
    """Options for compiling Study Notes + Highlights + Audio Bookmarks into DOCX."""

    include_bookmarks: bool = True
    include_highlights_only: bool = False
    bookmarks: list[AudioBookmarkExportItem] = Field(default_factory=list, max_length=200)
