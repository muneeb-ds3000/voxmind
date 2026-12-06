"""File endpoints for the Document Input module (UploadController, §10.2).

All routes require ``CurrentUser``; every read/delete is scoped to the caller's
``id`` so another user's ``file_id`` returns ``404`` — never ``403`` — so the
API does not leak whether a file exists (SRS 2.4.6 / 2.4.7).

``POST /upload`` does the synchronous validate -> save -> create-record work and
then schedules background extraction; it returns immediately with the record at
status ``UPLOADED``.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
import os
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote

from pydantic import BaseModel
from fastapi import (
    APIRouter,
    BackgroundTasks,
    Body,
    File,
    HTTPException,
    Query,
    Response,
    UploadFile,
    status,
)

from fastapi.responses import FileResponse, StreamingResponse

from app.api.deps import CurrentUser, DbSession, FlexibleUser
from app.core.config import settings
from app.core.tiers import Tier, get_active_tier, has_llm
from app.crud import audio as audio_crud
from app.crud import collection as collection_crud
from app.crud import file as file_crud
from app.crud import refinement as refinement_crud
from app.crud import user as user_crud
from app.models.enums import FileCategory, OutputMode, ProcessingStatus
from app.models.processed_content import ProcessedContent
from app.models.uploaded_file import UploadedFile
from app.schemas.collection import FileCollectionAssign
from app.schemas.file import (
    AudioBookmarkExportItem,
    ContentEdit,
    EmbeddedImageItem,
    EmbeddedImagesListResponse,
    FileDetail,
    FileRead,
    FileStatus,
    JobProgressRead,
    ProcessFileRequest,
    StudyNoteCreate,
    StudyNoteRead,
    StudyNotesExportRequest,
    StudyNotesListResponse,
    StudyNoteUpdate,
)
from app.schemas.study_intelligence import (
    CodeStudyRequest,
    CodeStudyResponse,
    ConceptMapRequest,
    ConceptMapResponse,
    DiagramGenerateRequest,
    DiagramGenerateResponse,
    DiagramSketchRecognizeRequest,
    DiagramSketchRecognizeResponse,
    DiagramStudioState,
    DocumentChatRequest,
    DocumentChatResponse,
    DocumentHeadingsResponse,
    FileSearchResult,
    PodcastRequest,
    PodcastResponse,
    StudyPackProgressUpdate,
    StudyPackRequest,
    StudyPackResponse,
)
from app.services import study_intelligence
from app.schemas.refinement import (
    RefinementThread,
    RefinementTurnRead,
    RefineRequest,
    RewriteSelectionRequest,
    RewriteSelectionResponse,
)
from app.schemas.text_understanding import ExplainRequest, SummarizeRequest
from app.services import (
    content_edit,
    document_export,
    job_progress,
    preview_converter,
    rag,
    storage,
    token_stream,
)
from app.services.audio import audio_file, live_stream, narration_prefs
from app.services.extraction import detector
from app.services.extraction.detector import (
    InvalidFileError,
    UnsupportedFileTypeError,
)
from app.services.extraction.pipeline import run_extraction
from app.services.image_understanding import description as image_description
from app.services.image_understanding.pipeline import process_file
from app.services.models import registry
from app.services.models.errors import ModelUnavailableError
from app.services.text_understanding import range_slice
from app.services.text_understanding import refine as refine_service
from app.services.text_understanding import rewrite as rewrite_service
from app.services.text_understanding.pipeline import (
    run_explain,
    run_refine,
    run_summarize,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/files", tags=["files"])


@router.post(
    "/upload",
    response_model=FileRead,
    status_code=status.HTTP_201_CREATED,
    summary="Upload a file for processing",
)
async def upload_file(
    current_user: CurrentUser,
    db: DbSession,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    allow_duplicate: bool = Query(default=False),
) -> FileRead:
    """Validate, store, create the record, and schedule background extraction."""
    filename = file.filename or ""

    # 1a. Extension must be in the locked supported set (else 415).
    try:
        detector.file_type_for_filename(filename)
    except UnsupportedFileTypeError as exc:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, detail=str(exc)
        ) from exc

    content = await file.read()

    # 1b. Non-empty (else 400).
    if len(content) == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Uploaded file is empty."
        )

    # 1c. Within the size limit (else 413).
    max_bytes = settings.MAX_UPLOAD_SIZE_MB * 1024 * 1024
    if len(content) > max_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"File exceeds the {settings.MAX_UPLOAD_SIZE_MB} MB limit.",
        )

    # 1d. Signature/MIME must agree with the extension (else 400).
    try:
        detection = detector.detect(filename, content)
    except UnsupportedFileTypeError as exc:  # pragma: no cover - caught above
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, detail=str(exc)
        ) from exc
    except InvalidFileError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc

    content_sha256 = hashlib.sha256(content).hexdigest()
    if not allow_duplicate:
        existing = file_crud.find_duplicate_by_sha256(
            db, current_user.id, content_sha256
        )
        if existing is not None:
            existing_status = (
                existing.processed_content.status.value
                if existing.processed_content is not None
                else ProcessingStatus.UPLOADED.value
            )
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "DUPLICATE_FILE",
                    "message": (
                        f"You already uploaded an identical file "
                        f"({existing.original_filename})."
                    ),
                    "existing_file": {
                        "id": existing.id,
                        "original_filename": existing.original_filename,
                        "size_bytes": existing.size_bytes,
                        "created_at": existing.created_at.isoformat(),
                        "status": existing_status,
                    },
                },
            )

    # 2-3. Persist record (flush for id) -> save bytes -> commit atomically.
    uf = file_crud.create_file_record(
        db,
        user_id=current_user.id,
        original_filename=filename,
        file_type=detection.file_type,
        category=detection.category,
        mime_type=detection.mime_type,
        size_bytes=len(content),
        content_sha256=content_sha256,
    )
    ext = os.path.splitext(filename)[1]
    uf.stored_path = storage.save_upload(current_user.id, uf.id, ext, content)
    db.commit()
    db.refresh(uf)

    # 4. Schedule extraction on the SAME engine this request is bound to (so it
    #    works against the real DB and the in-memory test DB alike).
    background_tasks.add_task(run_extraction, db.get_bind(), uf.processed_content.id)

    return FileRead.from_orm_file(uf)


_SAMPLE_SHOWCASE_FILENAME = "VoxMind_Interactive_Guide.md"
_SAMPLE_SHOWCASE_MARKDOWN = """# Welcome to VoxMind — Your Local-First Reading Buddy

VoxMind transforms **documents, slides, and scanned images** into structured text, plain-language explanations, concise summaries, and natural spoken audio — *100% locally on your own computer*.

## 1. The Five-Stage Local Pipeline

Every file you drop into VoxMind flows through five modular stages without ever leaving your machine:

- **Format Normalization:** Accepts PDF, DOCX, PPTX, EPUB, RTF, TXT, Markdown, and 5 image formats up to 50 MB.
- **Structure & Layout Extraction:** Preserves headings, lists, emphasis, and tables while automatically routing scanned pages to local OCR.
- **Optional Image Understanding:** Describes diagrams and embedded figures when running on Tier A or Tier B hardware.
- **AI Text Understanding:** Generates structured **Summaries** (all tiers) or plain-language **Explanations** (Tier A and Tier B).
- **Neural Speech Synthesis:** Converts any output mode into natural spoken audio with per-line mute control.

## 2. Hardware-Adaptive Three-Tier Architecture

| Tier | Target Hardware | Text & Vision Stack | Speech Engine |
| --- | --- | --- | --- |
| Tier A | 16 GB+ RAM & 16 GB+ VRAM | Unified VLM (Gemma 4 12B, 32K ctx) + RapidOCR | Kokoro-82M Neural TTS |
| Tier B | 8 GB+ RAM (Mid-range) | Multimodal VLM (Qwen 3.5 4B, 16K ctx) + RapidOCR | Kokoro-82M Neural TTS |
| Tier C | 4 GB+ RAM (CPU lightweight) | Compact Summarizer (sumy) + RapidOCR | Kokoro-82M Neural TTS |

## 3. Try Interactive Reading & Narration Controls

Diagram Important:

Click the mute icon beside any line in **Full text** view (such as the pointer label above) to exclude it from spoken narration, or click **Edit** in the toolbar to modify headings, lists, and tables directly in the rich editor.
"""


@router.post(
    "/sample",
    response_model=FileRead,
    status_code=status.HTTP_201_CREATED,
    summary="Create a ready-to-explore sample showcase document",
)
def create_sample_file(
    current_user: CurrentUser,
    db: DbSession,
) -> FileRead:
    """Seed a sample Markdown showcase document so users can test reading, editing, and audio."""
    content = _SAMPLE_SHOWCASE_MARKDOWN.strip().encode("utf-8")
    detection = detector.detect(_SAMPLE_SHOWCASE_FILENAME, content)
    uf = file_crud.create_file_record(
        db,
        user_id=current_user.id,
        original_filename=_SAMPLE_SHOWCASE_FILENAME,
        file_type=detection.file_type,
        category=detection.category,
        mime_type=detection.mime_type,
        size_bytes=len(content),
    )
    uf.stored_path = storage.save_upload(current_user.id, uf.id, ".md", content)
    file_crud.set_extracted_text(
        db,
        uf.processed_content,
        _SAMPLE_SHOWCASE_MARKDOWN.strip(),
        embedded_image_count=0,
        page_count=1,
    )
    db.commit()
    db.refresh(uf)
    return FileRead.from_orm_file(uf)


@router.get("", response_model=list[FileRead], summary="List my files")
def list_files(current_user: CurrentUser, db: DbSession) -> list[FileRead]:
    """The current user's files, newest first."""
    files = file_crud.get_user_files(db, current_user.id)
    return [FileRead.from_orm_file(uf) for uf in files]


@router.get(
    "/search",
    response_model=list[FileSearchResult],
    summary="Offline cross-document full-text search across all user files",
)
def search_user_files(
    current_user: CurrentUser,
    db: DbSession,
    q: str = Query(..., min_length=1),
) -> list[FileSearchResult]:
    query_str = q.strip().lower()
    if not query_str:
        return []

    files = file_crud.get_user_files(db, current_user.id, include_text=True)
    results: list[FileSearchResult] = []

    for f in files:
        pc = f.processed_content
        match_field = ""
        snippet = ""

        if query_str in f.original_filename.lower():
            match_field = "Filename"
            snippet = f"File name contains '{q}'"
        elif pc and pc.summary and query_str in pc.summary.lower():
            match_field = "Summary"
            idx = pc.summary.lower().find(query_str)
            start = max(0, idx - 40)
            end = min(len(pc.summary), idx + len(query_str) + 40)
            snippet = f"…{pc.summary[start:end]}…"
        elif pc and pc.explanation and query_str in pc.explanation.lower():
            match_field = "Explanation"
            idx = pc.explanation.lower().find(query_str)
            start = max(0, idx - 40)
            end = min(len(pc.explanation), idx + len(query_str) + 40)
            snippet = f"…{pc.explanation[start:end]}…"
        elif pc and pc.extracted_text and query_str in pc.extracted_text.lower():
            match_field = "Full Text"
            idx = pc.extracted_text.lower().find(query_str)
            start = max(0, idx - 40)
            end = min(len(pc.extracted_text), idx + len(query_str) + 40)
            snippet = f"…{pc.extracted_text[start:end]}…"

        if match_field:
            results.append(
                FileSearchResult(
                    file_id=f.id,
                    filename=f.original_filename,
                    matched_field=match_field,
                    snippet=snippet,
                    created_at=f.created_at.isoformat() if hasattr(f, "created_at") and f.created_at else "",
                )
            )

    return results


def _file_detail(db: DbSession, uf: UploadedFile) -> FileDetail:
    """Serialize ``UploadedFile`` with live audio/study staleness flags."""
    pc = uf.processed_content
    audio_rows = (
        audio_crud.list_for_processed_content(db, pc.id) if pc is not None else []
    )
    return FileDetail.from_orm_file(uf, audio_rows=audio_rows)


@router.get("/{file_id}", response_model=FileDetail, summary="File detail")
def get_file(file_id: int, current_user: CurrentUser, db: DbSession) -> FileDetail:
    """Metadata + status + extracted text. 404 if not owned by the caller."""
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()
    return _file_detail(db, uf)


@router.patch(
    "/{file_id}/content",
    response_model=FileDetail,
    summary="Save the user's own edit to the text for one mode",
)
def edit_file_content(
    file_id: int,
    data: ContentEdit,
    current_user: CurrentUser,
    db: DbSession,
) -> FileDetail:
    """Replace the text for a mode with the user's edited version.

    A companion to refinement rather than a replacement for it: refinement is
    "ask the model to change this", and this is "I will change it myself". For
    Summarize and Explain the edit is recorded as a turn in the same thread, so
    the version history stays complete and the previous wording is restorable.
    """
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()
    pc = uf.processed_content
    if pc is None:
        raise _not_found()

    try:
        content_edit.edit_content(db, pc, data.mode, data.text)
    except content_edit.ContentNotEditableError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc

    db.refresh(uf)
    return _file_detail(db, uf)


@router.patch(
    "/{file_id}/collection",
    response_model=FileRead,
    summary="Assign or unfile a document from a subject folder",
)
def assign_file_collection(
    file_id: int,
    payload: FileCollectionAssign,
    current_user: CurrentUser,
    db: DbSession,
) -> FileRead:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()

    if payload.collection_id is not None:
        col = collection_crud.get_collection_for_user(
            db, current_user.id, payload.collection_id
        )
        if col is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Collection not found.",
            )

    uf.collection_id = payload.collection_id
    db.add(uf)
    db.commit()
    db.refresh(uf)
    return FileRead.from_orm_file(uf)


def _format_content_disposition(disposition: str, filename: str) -> str:
    """Format an RFC 6266 / RFC 5987 compliant Content-Disposition header.

    Provides a clean ASCII fallback for the legacy `filename=` parameter while
    encoding the full Unicode filename in `filename*=UTF-8''...` for modern clients.
    """
    safe_ascii = "".join(ch for ch in filename if ch.isascii() and ch.isprintable())
    safe_ascii = safe_ascii.replace('"', "").replace("\\", "").strip() or "document"
    encoded_name = quote(filename, encoding="utf-8")
    return f'{disposition}; filename="{safe_ascii}"; filename*=UTF-8\'\'{encoded_name}'


@router.get(
    "/{file_id}/raw",
    summary="Serve the original uploaded document for Split View or download",
    response_class=FileResponse,
)
def get_raw_file(
    file_id: int,
    db: DbSession,
    current_user: FlexibleUser,
    download: bool = False,
) -> FileResponse:
    """Stream the raw uploaded file (PDF, PPTX, etc.) inline or as download."""
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or not uf.stored_path:
        raise _not_found()

    abs_path = storage.absolute_path(uf.stored_path)
    if not abs_path.is_file():
        raise _not_found()

    if download:
        media_type = uf.mime_type or "application/octet-stream"
        return FileResponse(
            str(abs_path),
            media_type=media_type,
            headers={
                "Content-Disposition": _format_content_disposition("attachment", uf.original_filename),
            },
        )

    preview_pdf = preview_converter.ensure_pdf_preview(abs_path)
    if preview_pdf is not None and preview_pdf.is_file():
        stem = os.path.splitext(uf.original_filename)[0] or "document"
        return FileResponse(
            str(preview_pdf),
            media_type="application/pdf",
            headers={
                "Content-Disposition": _format_content_disposition("inline", f"{stem}.pdf"),
                "Cache-Control": "private, max-age=3600",
            },
        )

    media_type = uf.mime_type or "application/octet-stream"
    return FileResponse(
        str(abs_path),
        media_type=media_type,
        headers={
            "Content-Disposition": _format_content_disposition("inline", uf.original_filename),
            "Cache-Control": "private, max-age=3600",
        },
    )


@router.get(
    "/{file_id}/embedded",
    summary="List extracted embedded images and decorative/duplicate hints",
    response_model=EmbeddedImagesListResponse,
)
def list_embedded_images(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
) -> EmbeddedImagesListResponse:
    """List extracted visuals stored for ``file_id`` before running OCR/VLM."""
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()

    embed_dir = storage.embedded_dir(current_user.id, file_id)
    raw_items = image_description.inspect_embedded_images(embed_dir)
    items = [
        EmbeddedImageItem(
            url=f"/api/files/{file_id}/embedded/{item['name']}",
            **item,
        )
        for item in raw_items
    ]
    return EmbeddedImagesListResponse(
        file_id=file_id,
        total=len(items),
        suggested_count=sum(1 for it in items if it.default_selected),
        images=items,
    )


@router.get(
    "/{file_id}/embedded/{image_name}",
    summary="Serve an extracted embedded diagram or slide image",
    response_class=FileResponse,
)
def get_embedded_image(
    file_id: int,
    image_name: str,
    db: DbSession,
    current_user: FlexibleUser,
) -> FileResponse:
    """Stream an embedded image by filename (e.g. img_1.png or img_1)."""
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()

    clean_name = os.path.basename(image_name)
    embed_dir = storage.embedded_dir(current_user.id, file_id)

    direct_path = embed_dir / clean_name
    if direct_path.is_file():
        img_path = direct_path
    else:
        stem = os.path.splitext(clean_name)[0]
        matches = list(embed_dir.glob(f"{stem}.*"))
        if matches and matches[0].is_file():
            img_path = matches[0]
        else:
            raise _not_found()

    ext = img_path.suffix.lower()
    media_types = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".gif": "image/gif",
        ".svg": "image/svg+xml",
    }
    media_type = media_types.get(ext, "image/png")
    return FileResponse(
        str(img_path),
        media_type=media_type,
        headers={
            "Content-Disposition": "inline",
            "Cache-Control": "private, max-age=86400",
        },
    )


def _resolve_pdf_path(abs_path: Path) -> Path | None:
    if abs_path.suffix.lower() == ".pdf":
        return abs_path if abs_path.is_file() else None
    preview_pdf = preview_converter.ensure_pdf_preview(abs_path)
    if preview_pdf is not None and preview_pdf.is_file():
        return preview_pdf
    return None


@router.get(
    "/{file_id}/pages/info",
    summary="Get document page count and preview info for Split View",
)
def get_pages_info(
    file_id: int,
    db: DbSession,
    current_user: FlexibleUser,
) -> dict[str, Any]:
    """Return total page count and preview readiness for high-fidelity native viewing."""
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or not uf.stored_path:
        raise _not_found()

    abs_path = storage.absolute_path(uf.stored_path)
    if not abs_path.is_file():
        raise _not_found()

    pdf_path = _resolve_pdf_path(abs_path)
    if pdf_path is None:
        return {"page_count": 0, "has_preview": False, "filename": uf.original_filename}

    try:
        import fitz
        doc = fitz.open(pdf_path)
        count = len(doc)
        doc.close()
        return {"page_count": count, "has_preview": True, "filename": uf.original_filename}
    except Exception as exc:
        logger.warning("Could not read page count for file %s: %s", file_id, exc)
        return {"page_count": 0, "has_preview": False, "filename": uf.original_filename}


class SearchRect(BaseModel):
    x: float
    y: float
    w: float
    h: float


class PageSearchResult(BaseModel):
    match_index: int
    page_index: int
    page_number: int
    snippet: str
    match_count: int
    rect: SearchRect
    page_rects: list[SearchRect] = []


@router.get(
    "/{file_id}/pages/search",
    summary="Search within document pages and return matching pages with snippets and coordinates",
    response_model=list[PageSearchResult],
)
def search_document_pages(
    file_id: int,
    db: DbSession,
    current_user: FlexibleUser,
    q: str = Query(""),
) -> list[PageSearchResult]:
    """Search for a keyword across the pages of the document with highlighted bounding boxes."""
    query = (q or "").strip()
    if not query:
        return []

    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or not uf.stored_path:
        raise _not_found()

    abs_path = storage.absolute_path(uf.stored_path)
    if not abs_path.is_file():
        raise _not_found()

    pdf_path = _resolve_pdf_path(abs_path)
    if pdf_path is None or not pdf_path.is_file():
        return []

    results: list[PageSearchResult] = []
    try:
        import fitz
        doc = fitz.open(pdf_path)
        raw_matches = []
        for i, page in enumerate(doc):
            rects = page.search_for(query)
            if not rects:
                continue

            p_rects = [
                SearchRect(
                    x=round((r.x0 / page.rect.width) * 100, 3),
                    y=round((r.y0 / page.rect.height) * 100, 3),
                    w=round(((r.x1 - r.x0) / page.rect.width) * 100, 3),
                    h=round(((r.y1 - r.y0) / page.rect.height) * 100, 3),
                )
                for r in rects
            ]

            for r, s_rect in zip(rects, p_rects):
                clip_rect = fitz.Rect(0, max(0, r.y0 - 20), page.rect.width, min(page.rect.height, r.y1 + 20))
                try:
                    clip_text = page.get_text("text", clip=clip_rect).replace("\n", " ").strip()
                    snippet = " ".join(clip_text.split())
                except Exception:
                    snippet = query
                raw_matches.append({
                    "page_index": i,
                    "page_number": i + 1,
                    "snippet": f"…{snippet}…",
                    "rect": s_rect,
                    "page_rects": p_rects,
                })
        doc.close()

        total = len(raw_matches)
        for idx, m in enumerate(raw_matches):
            results.append(
                PageSearchResult(
                    match_index=idx,
                    page_index=m["page_index"],
                    page_number=m["page_number"],
                    snippet=m["snippet"],
                    match_count=total,
                    rect=m["rect"],
                    page_rects=m["page_rects"],
                )
            )
    except Exception as exc:
        logger.warning("Error searching pages for file %s: %s", file_id, exc)

    return results


@router.get(
    "/{file_id}/pages/{page_num}",
    summary="Render a crisp document page preview image (100% offline, zero cloud AI)",
    response_class=FileResponse,
)
def get_page_image(
    file_id: int,
    page_num: int,
    db: DbSession,
    current_user: FlexibleUser,
) -> FileResponse:
    """Render and serve a specific page as a crisp PNG image (with disk caching)."""
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or not uf.stored_path:
        raise _not_found()

    abs_path = storage.absolute_path(uf.stored_path)
    if not abs_path.is_file():
        raise _not_found()

    pdf_path = _resolve_pdf_path(abs_path)
    if pdf_path is None:
        raise _not_found()

    # Cache pages under uploads/{user_id}/{file_id}/rendered_pages/page_{page_num}.png
    pages_cache_dir = pdf_path.parent / "rendered_pages"
    pages_cache_dir.mkdir(parents=True, exist_ok=True)
    cached_img = pages_cache_dir / f"page_{page_num}.png"

    if cached_img.is_file() and cached_img.stat().st_size > 0:
        return FileResponse(
            str(cached_img),
            media_type="image/png",
            headers={
                "Content-Disposition": "inline",
                "Cache-Control": "private, max-age=86400",
            },
        )

    try:
        import fitz
        doc = fitz.open(pdf_path)
        if page_num < 0 or page_num >= len(doc):
            doc.close()
            raise HTTPException(status_code=404, detail="Page number out of bounds")

        page = doc.load_page(page_num)
        zoom = 150 / 72
        mat = fitz.Matrix(zoom, zoom)
        pix = page.get_pixmap(matrix=mat, alpha=False)
        pix.save(str(cached_img))
        doc.close()

        return FileResponse(
            str(cached_img),
            media_type="image/png",
            headers={
                "Content-Disposition": "inline",
                "Cache-Control": "private, max-age=86400",
            },
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Failed to render page %s for file %s: %s", page_num, file_id, exc)
        raise HTTPException(status_code=500, detail="Could not render document page")


@router.get(
    "/{file_id}/stream",
    summary="Live text from a running Summarize/Explain job",
    response_class=StreamingResponse,
)
def stream_generation(
    file_id: int, current_user: CurrentUser, db: DbSession
) -> StreamingResponse:
    """Stream the text as the model produces it.

    Newline-delimited JSON rather than Server-Sent Events: the browser cannot
    use EventSource here because it has no way to send the bearer token, so the
    client reads this with fetch anyway — and NDJSON is simpler to parse
    incrementally than SSE framing while still carrying an explicit end and
    error, which a bare text stream cannot.

    Purely an observer. The job writes its result to the database exactly as it
    always did; disconnecting here does not cancel or alter anything. If no
    generation is running the stream ends immediately rather than hanging.

    Everything is local — the producer is this process, the consumer is the
    browser on the same machine.
    """
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()
    pc = uf.processed_content
    if pc is None:
        raise _not_found()

    content_id = pc.id

    def lines():
        for delta, error in token_stream.follow(content_id):
            if error:
                yield json.dumps({"error": error}) + "\n"
            elif delta:
                yield json.dumps({"delta": delta}) + "\n"
        yield json.dumps({"done": True}) + "\n"

    return StreamingResponse(
        lines(),
        media_type="application/x-ndjson",
        # Proxies and browsers will happily sit on a partial response otherwise,
        # which defeats the entire point of streaming it.
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@router.get(
    "/{file_id}/status",
    response_model=FileStatus,
    summary="Lightweight status poll",
)
def get_file_status(
    file_id: int, current_user: CurrentUser, db: DbSession
) -> FileStatus:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()
    pc = uf.processed_content
    progress = job_progress.get(pc.id)
    return FileStatus(
        status=pc.status,
        error_message=pc.error_message,
        progress=(
            None
            if progress is None
            else JobProgressRead(
                stage=progress.stage,
                current=progress.current,
                total=progress.total,
                determinate=progress.determinate,
                elapsed_seconds=round(progress.elapsed_seconds, 1),
                done=progress.done,
            )
        ),
    )


@router.post(
    "/{file_id}/cancel",
    response_model=FileStatus,
    summary="Cancel an active processing, AI, or audio generation job",
)
def cancel_file_job(
    file_id: int, current_user: CurrentUser, db: DbSession
) -> FileStatus:
    """Cooperatively cancel an in-flight background job and restore rest state."""
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()
    pc = uf.processed_content
    active_cancelled = job_progress.request_cancel(pc.id)
    if not active_cancelled and pc.status in (
        ProcessingStatus.SUMMARIZING,
        ProcessingStatus.GENERATING_AUDIO,
        ProcessingStatus.EXTRACTING,
        ProcessingStatus.PENDING_OCR,
    ):
        has_audio = bool(audio_crud.list_for_processed_content(db, pc.id))
        if pc.extracted_text and pc.extracted_text.strip():
            pc.status = (
                ProcessingStatus.COMPLETED if has_audio else ProcessingStatus.EXTRACTED
            )
            pc.error_message = None
            db.add(pc)
            db.commit()
            db.refresh(pc)

    progress = job_progress.get(pc.id)
    return FileStatus(
        status=pc.status,
        error_message=pc.error_message,
        progress=(
            None
            if progress is None
            else JobProgressRead(
                stage=progress.stage,
                current=progress.current,
                total=progress.total,
                determinate=progress.determinate,
                elapsed_seconds=round(progress.elapsed_seconds, 1),
                done=progress.done,
            )
        ),
    )


@router.post(
    "/{file_id}/process",
    response_model=FileDetail,
    summary="Run OCR / image understanding for a file",
)
def process_file_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    background_tasks: BackgroundTasks,
    payload: ProcessFileRequest | None = Body(default=None),
) -> FileDetail:
    """Schedule OCR / image processing for the caller's file (Image Understanding).

    Valid when the record is ``PENDING_OCR`` (a standalone image or scanned PDF),
    or a ``DOCUMENT`` with embedded images not yet described. Optionally accepts
    ``{"selected_images": [1, 4, ...]}`` to describe only user-selected visuals.
    """
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()

    pc = uf.processed_content
    reanalyze = bool(payload.reanalyze) if payload is not None else False
    if pc is None or not _is_processable(uf, pc, reanalyze=reanalyze):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This file is not in a processable state.",
        )

    # The embedded-image pass needs an image model, which Tier C does not have
    # (§8.5) — so reject it here rather than scheduling a no-op. Letting it run
    # would flip ``embedded_images_described`` to True having described nothing:
    # the record would then claim its images were analyzed, AND the guard would
    # permanently block the pass if this machine later moves to Tier A/B.
    # OCR (PENDING_OCR) is unaffected — it runs on every tier.
    if (
        pc.status is not ProcessingStatus.PENDING_OCR
        and not has_llm(get_active_tier().tier)
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Image description is not available on this device tier (Tier D). "
                "The document's text is fully available."
            ),
        )

    selected_images: list[int] | None = None
    if payload is not None and payload.selected_images is not None:
        selected_images = sorted({int(i) for i in payload.selected_images if i > 0})
        if len(selected_images) == 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Select at least one image to analyze.",
            )
        embed_dir = storage.embedded_dir(current_user.id, file_id)
        available = {
            item["index"]
            for item in image_description.inspect_embedded_images(embed_dir)
        }
        valid_selected = [idx for idx in selected_images if idx in available]
        if available and not valid_selected:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="None of the selected images match extracted visuals for this file.",
            )
        selected_images = valid_selected or selected_images

    is_document_pass = pc.status is not ProcessingStatus.PENDING_OCR
    file_crud.update_status(db, pc, ProcessingStatus.EXTRACTING)
    job_progress.start(
        pc.id,
        "Analyzing images" if is_document_pass else "Reading pages",
        total=len(selected_images) if (is_document_pass and selected_images) else 1,
    )
    background_tasks.add_task(
        process_file,
        db.get_bind(),
        pc.id,
        selected_images=selected_images,
        reanalyze=reanalyze,
    )
    return _file_detail(db, uf)


def _is_processable(
    uf: UploadedFile,
    pc: ProcessedContent,
    *,
    reanalyze: bool = False,
) -> bool:
    """A file is processable when it is awaiting OCR, or is a DOCUMENT with
    embedded images not yet described (or explicitly re-analyzing)."""
    if pc.status is ProcessingStatus.PENDING_OCR:
        return True
    if uf.category is FileCategory.DOCUMENT and pc.embedded_image_count > 0:
        if pc.status not in (
            ProcessingStatus.EXTRACTED,
            ProcessingStatus.COMPLETED,
            ProcessingStatus.FAILED,
        ):
            return False
        return (not pc.embedded_images_described) or reanalyze
    return False


# --------------------------------------------------------------------------- #
# Text Understanding: Summarize (all tiers) and Explain (Tiers A/B only).
# Two SEPARATE endpoints for two distinct features — never one mode-parameterized
# endpoint. Full Text has no endpoint (it is the raw extracted_text, selected at
# the Audio stage). Both run as BackgroundTasks and reuse GET /{id}[/status].
# --------------------------------------------------------------------------- #
@router.post(
    "/{file_id}/summarize",
    response_model=FileDetail,
    summary="Summarize a file's text (all tiers)",
)
def summarize_file_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    background_tasks: BackgroundTasks,
    request_body: SummarizeRequest | None = None,
) -> FileDetail:
    """Schedule Summarize for the caller's file. 404 if not owned; 409 if a job
    is already running or the file is not ready. Returns the record (SUMMARIZING).
    """
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()

    pc = uf.processed_content
    _ensure_text_job_allowed(pc)

    options = (
        request_body.model_dump(exclude_unset=True) if request_body is not None else None
    )

    file_crud.update_status(db, pc, ProcessingStatus.SUMMARIZING)
    job_progress.start(pc.id, "Summarizing")
    background_tasks.add_task(run_summarize, db.get_bind(), pc.id, options)
    return _file_detail(db, uf)


@router.post(
    "/{file_id}/explain",
    response_model=FileDetail,
    summary="Explain a file's text in plain language (Tiers A/B only)",
)
def explain_file_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    background_tasks: BackgroundTasks,
    request_body: ExplainRequest | None = None,
) -> FileDetail:
    """Schedule Explain for the caller's file. 404 if not owned; **400 on Tier C**
    (Explain is unavailable there); 409 if a job is already running or not ready.
    """
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()

    # Explain needs an instruction-following LLM, which Tier D cannot run (§8.4).
    if not has_llm(get_active_tier().tier):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Explain is not available on this device tier (Tier D). "
                "Use Summarize instead."
            ),
        )

    pc = uf.processed_content
    _ensure_text_job_allowed(pc)

    options = (
        request_body.model_dump(exclude_unset=True) if request_body is not None else None
    )
    if options and (
        options.get("page_start") is not None
        or options.get("page_end") is not None
        or options.get("section_headings")
    ):
        try:
            stored_path = (
                storage.absolute_path(uf.stored_path) if uf.stored_path else None
            )
            range_slice.slice_for_explain(
                extracted_text=pc.extracted_text or "",
                page_start=options.get("page_start"),
                page_end=options.get("page_end"),
                section_headings=options.get("section_headings"),
                stored_path=stored_path,
                file_type=uf.file_type,
                page_count=pc.page_count,
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
            ) from exc

    file_crud.update_status(db, pc, ProcessingStatus.SUMMARIZING)
    job_progress.start(pc.id, "Explaining")
    background_tasks.add_task(run_explain, db.get_bind(), pc.id, options)
    return _file_detail(db, uf)


def _ensure_text_job_allowed(pc: ProcessedContent | None) -> None:
    """Guard the Summarize/Explain trigger: 409 if a text job is already running,
    or the file is not ready.

    Ready = the record has extracted text and is **at rest** — the same rule the
    audio guard uses. ``COMPLETED`` counts: generating audio leaves the record
    COMPLETED, and requiring EXTRACTED alone meant that listening to a file
    permanently blocked summarizing or explaining it afterwards ("File is not
    ready for text processing"), even though nothing was running and the text was
    right there.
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


@router.delete(
    "/{file_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a file and its stored data",
)
def delete_file(
    file_id: int, current_user: CurrentUser, db: DbSession
) -> Response:
    """Delete the record and all its on-disk data. 404 if not owned.

    Removes the DB rows (file + ProcessedContent + GeneratedAudio, in the crud
    layer) and both on-disk locations: the upload directory and — the History
    module's integration touch — the generated-audio directory (keyed by
    ``processed_content_id``, a separate path from the upload). So a deleted file
    also disappears from history, with nothing left behind on disk.
    """
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()
    user_id = uf.user_id
    # Capture the ProcessedContent id BEFORE deletion — the audio directory is
    # keyed by it, and the row is gone (cascade) once we delete.
    pc_id = uf.processed_content.id if uf.processed_content is not None else None
    try:
        rag.delete_document_index(db, file_id, commit=False)
    except Exception as exc:
        logger.warning("RAG index delete skipped for file %s: %s", file_id, exc)
    file_crud.delete_file(db, uf)
    storage.delete_file_dir(user_id, file_id)
    if pc_id is not None:
        live_stream.cleanup_for_file(user_id, pc_id)
        audio_file.delete_audio_dir(user_id, pc_id)
        token_stream.clear(pc_id)
        job_progress.clear(pc_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _not_found() -> HTTPException:
    """404 for both missing and not-owned files (never leak existence)."""
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND, detail="File not found."
    )


# --------------------------------------------------------------------------- #
# Refinement conversation (§12.9) — Tiers A/B only, like Explain
# --------------------------------------------------------------------------- #
def _refinable_mode(mode: OutputMode) -> OutputMode:
    """Reject FULL_TEXT: it is the raw extracted text, so there is nothing to refine."""
    if mode not in refinement_crud.refinable_modes():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only the summary and the explanation can be refined.",
        )
    return mode


def _build_version_thread(
    db: DbSession, uf: UploadedFile, file_id: int, mode: OutputMode
) -> RefinementThread:
    pc = uf.processed_content
    tier = get_active_tier().tier
    if mode is OutputMode.FULL_TEXT:
        available = False
        reason: str | None = "AI refinement is only available for Summary and Explanation."
    else:
        available = refine_service.refine_available(tier)
        reason = None if available else refine_service.REFINE_UNAVAILABLE_MESSAGE

    turns = refinement_crud.list_turns(db, pc.id, mode) if pc is not None else []
    return RefinementThread(
        file_id=file_id,
        mode=mode,
        available=available,
        reason=reason,
        turns=[RefinementTurnRead.model_validate(t) for t in turns],
        current=refinement_crud.live_output(pc, mode) if pc is not None else None,
    )


def _clear_version_thread(
    db: DbSession, user_id: int, file_id: int, mode: OutputMode
) -> None:
    uf = file_crud.get_file_for_user(db, user_id, file_id)
    if uf is None:
        raise _not_found()
    if uf.processed_content is not None:
        refinement_crud.clear_thread(db, uf.processed_content.id, mode)


def _restore_version_turn(
    db: DbSession, user_id: int, file_id: int, mode: OutputMode, turn_index: int
) -> RefinementThread:
    uf = file_crud.get_file_for_user(db, user_id, file_id)
    if uf is None:
        raise _not_found()

    pc = uf.processed_content
    if pc is None:
        raise _not_found()
    if pc.status in (
        ProcessingStatus.SUMMARIZING,
        ProcessingStatus.EXTRACTING,
        ProcessingStatus.GENERATING_AUDIO,
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A processing job is already running for this file.",
        )

    turn = refinement_crud.get_turn(db, pc.id, mode, turn_index)
    if turn is None:
        raise _not_found()

    refinement_crud.restore_turn(db, pc, mode, turn)
    return _build_version_thread(db, uf, file_id, mode)


@router.get(
    "/{file_id}/refine/{mode}",
    response_model=RefinementThread,
    summary="The refinement conversation for a file's summary or explanation",
)
def get_refinement_thread(
    file_id: int,
    mode: OutputMode,
    current_user: CurrentUser,
    db: DbSession,
) -> RefinementThread:
    """The whole thread, oldest turn first. 404 if the file is not the caller's.

    Returns ``available: false`` with a reason on tiers that cannot refine, so the
    UI can disable the input and say why instead of letting the user hit an error.
    """
    _refinable_mode(mode)
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()
    return _build_version_thread(db, uf, file_id, mode)


@router.post(
    "/{file_id}/refine/{mode}",
    response_model=FileDetail,
    summary="Refine a file's summary or explanation (Tiers A/B only)",
)
def refine_file_endpoint(
    file_id: int,
    mode: OutputMode,
    payload: RefineRequest,
    current_user: CurrentUser,
    db: DbSession,
    background_tasks: BackgroundTasks,
) -> FileDetail:
    """Schedule one refinement instruction.

    404 if not owned; 400 on a tier that cannot refine or when there is no output
    to refine yet; 409 if a text job is already running or the file is not ready.
    """
    _refinable_mode(mode)
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()

    tier = get_active_tier().tier
    if not refine_service.refine_available(tier):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=refine_service.REFINE_UNAVAILABLE_MESSAGE,
        )

    pc = uf.processed_content
    _ensure_text_job_allowed(pc)

    if not (refinement_crud.live_output(pc, mode) or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "There is nothing to refine yet — generate the "
                f"{'summary' if mode is OutputMode.SUMMARIZE else 'explanation'} first."
            ),
        )

    # Record where the conversation started before the first change, so the
    # history shows the original output rather than beginning mid-edit.
    refinement_crud.ensure_baseline(db, pc, mode)

    # Flip synchronously so a concurrent request 409s race-free (as elsewhere).
    file_crud.update_status(db, pc, ProcessingStatus.SUMMARIZING)
    job_progress.start(
        pc.id,
        "Refining summary" if mode is OutputMode.SUMMARIZE else "Refining explanation",
    )
    background_tasks.add_task(
        run_refine, db.get_bind(), pc.id, mode, payload.instruction
    )
    return _file_detail(db, uf)


@router.delete(
    "/{file_id}/refine/{mode}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Discard a refinement conversation (keeps the current text)",
)
def clear_refinement_thread(
    file_id: int,
    mode: OutputMode,
    current_user: CurrentUser,
    db: DbSession,
) -> None:
    """Start the conversation over. The current text is deliberately kept — throwing
    away the history should not throw away the output the user is looking at."""
    _refinable_mode(mode)
    _clear_version_thread(db, current_user.id, file_id, mode)


@router.post(
    "/{file_id}/refine/{mode}/restore/{turn_index}",
    response_model=RefinementThread,
    summary="Restore an earlier version from the refinement history",
)
def restore_refinement_turn(
    file_id: int,
    mode: OutputMode,
    turn_index: int,
    current_user: CurrentUser,
    db: DbSession,
) -> RefinementThread:
    """Re-instate an earlier version as the current summary/explanation."""
    _refinable_mode(mode)
    return _restore_version_turn(db, current_user.id, file_id, mode, turn_index)


# --------------------------------------------------------------------------- #
# Unified edit version history (ALL output modes) & inline AI selection rewrite
# --------------------------------------------------------------------------- #
@router.get(
    "/{file_id}/versions/{mode}",
    response_model=RefinementThread,
    summary="Edit & refinement version history for any output mode",
)
def get_version_thread(
    file_id: int,
    mode: OutputMode,
    current_user: CurrentUser,
    db: DbSession,
) -> RefinementThread:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()
    return _build_version_thread(db, uf, file_id, mode)


@router.post(
    "/{file_id}/versions/{mode}/restore/{turn_index}",
    response_model=RefinementThread,
    summary="Restore an earlier version of any output mode (including Full text)",
)
def restore_version_turn(
    file_id: int,
    mode: OutputMode,
    turn_index: int,
    current_user: CurrentUser,
    db: DbSession,
) -> RefinementThread:
    return _restore_version_turn(db, current_user.id, file_id, mode, turn_index)


@router.delete(
    "/{file_id}/versions/{mode}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Discard version history for a mode (keeps current live text)",
)
def clear_version_thread(
    file_id: int,
    mode: OutputMode,
    current_user: CurrentUser,
    db: DbSession,
) -> None:
    _clear_version_thread(db, current_user.id, file_id, mode)


@router.post(
    "/{file_id}/rewrite-selection",
    response_model=RewriteSelectionResponse,
    summary="AI-rewrite a highlighted passage in place (Tiers A/B only)",
)
def rewrite_selection_endpoint(
    file_id: int,
    payload: RewriteSelectionRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> RewriteSelectionResponse:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    tier = get_active_tier().tier
    if not refine_service.refine_available(tier):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=refine_service.REFINE_UNAVAILABLE_MESSAGE,
        )

    source = pc.extracted_text or refinement_crud.live_output(pc, payload.mode) or ""
    if not source.strip():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This document has no readable text yet.",
        )

    fast_mode = bool(getattr(current_user, "ai_fast_mode", False))
    try:
        with registry.fast_mode_scope(fast_mode):
            rewritten = rewrite_service.rewrite_selection(
                source=source,
                selection=payload.selection,
                instruction=payload.instruction,
                mode=payload.mode,
                tier=tier,
                context_before=payload.context_before,
                context_after=payload.context_after,
            )
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc

    return RewriteSelectionResponse(rewritten=rewritten)


# --------------------------------------------------------------------------- #
# Formatted export (§5.13)
# --------------------------------------------------------------------------- #
_DOCX_MEDIA_TYPE = (
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
)


@router.get(
    "/{file_id}/export/{mode}",
    summary="Download the text as a formatted Word document",
    response_class=Response,
)
def export_file(
    file_id: int,
    mode: OutputMode,
    current_user: CurrentUser,
    db: DbSession,
) -> Response:
    """Render the chosen output as .docx, preserving headings and bullet points.

    Summarize and Explain are produced as Markdown, so a plain-text download
    would hand back a wall of prose with literal `##` and `**` in it. 404 if the
    file is not the caller's; 400 when that output has not been generated yet.
    """
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()

    pc = uf.processed_content
    text = _text_for_mode(pc, mode)
    if not (text or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="There is nothing to export for that view yet.",
        )

    stem = os.path.splitext(uf.original_filename)[0] or "document"
    label = {
        OutputMode.FULL_TEXT: "Full text",
        OutputMode.SUMMARIZE: "Summary",
        OutputMode.EXPLAIN: "Explanation",
    }[mode]

    embed_dir = (
        storage.embedded_dir(current_user.id, file_id)
        if mode is OutputMode.FULL_TEXT
        else None
    )
    content = document_export.markdown_to_docx(
        text, title=f"{stem} — {label}", embedded_images_dir=embed_dir
    )

    return Response(
        content=content,
        media_type=_DOCX_MEDIA_TYPE,
        headers={
            # RFC 5987 filename* so non-ASCII titles survive; the plain filename
            # stays as an ASCII-safe fallback for older clients.
            "Content-Disposition": (
                f'attachment; filename="{_ascii_filename(stem, label)}"; '
                f"filename*=UTF-8''{quote(f'{stem} - {label}.docx')}"
            )
        },
    )


class ClipboardExportPayload(BaseModel):
    html: str
    rtf: str
    text: str


@router.get(
    "/{file_id}/export/{mode}/clipboard",
    response_model=ClipboardExportPayload,
    summary="Build Word-formatted RTF, HTML, and plain-text clipboard payloads",
)
def export_file_clipboard(
    file_id: int,
    mode: OutputMode,
    current_user: CurrentUser,
    db: DbSession,
) -> ClipboardExportPayload:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()

    pc = uf.processed_content
    text = _text_for_mode(pc, mode)
    if not (text or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="There is nothing to copy for that view yet.",
        )

    stem = os.path.splitext(uf.original_filename)[0] or "document"
    label = {
        OutputMode.FULL_TEXT: "Full text",
        OutputMode.SUMMARIZE: "Summary",
        OutputMode.EXPLAIN: "Explanation",
    }[mode]
    embed_dir = (
        storage.embedded_dir(current_user.id, file_id)
        if mode is OutputMode.FULL_TEXT
        else None
    )
    payload = document_export.markdown_to_clipboard_payload(
        text, title=f"{stem} — {label}", embedded_images_dir=embed_dir
    )
    return ClipboardExportPayload(**payload)


def _text_for_mode(pc: ProcessedContent | None, mode: OutputMode) -> str | None:
    if pc is None:
        return None
    if mode is OutputMode.FULL_TEXT:
        return pc.extracted_text
    if mode is OutputMode.SUMMARIZE:
        return pc.summary
    return pc.explanation


def _ascii_filename(stem: str, label: str) -> str:
    """A filename safe for the plain ``filename=`` parameter (no quotes/newlines)."""
    safe = "".join(ch for ch in f"{stem} - {label}" if ch.isascii() and ch.isprintable())
    safe = safe.replace('"', "").replace("\\", "").strip() or "document"
    return f"{safe}.docx"


# --------------------------------------------------------------------------- #
# Cross-Document Search & Study Intelligence Endpoints (Impl. Ref. §12.26)
# --------------------------------------------------------------------------- #




def _ensure_study_ai_available() -> Tier:
    """Reject interactive Study AI requests cleanly with HTTP 400 on Tier C / BELOW_MIN."""
    tier = get_active_tier().tier
    if not study_intelligence.study_ai_available(tier):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=study_intelligence.STUDY_AI_UNAVAILABLE_MESSAGE,
        )
    return tier


def _load_labels_dict(pc: ProcessedContent) -> dict:
    raw = pc.narration_labels or "{}"
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _can_track_study_progress(pc: ProcessedContent) -> bool:
    if pc.status not in (ProcessingStatus.EXTRACTED, ProcessingStatus.COMPLETED):
        return False
    cur = job_progress.get(pc.id)
    # Only skip tracking when another job is *currently* in flight; finished
    # entries from an earlier audio/summary run must be replaced cleanly.
    return cur is None or cur.done


def _compute_sm2_card_state(prev: dict | None, rating: str) -> dict:
    """Minimal deterministic SM-2 spaced-repetition scheduler."""
    prev_state = prev if isinstance(prev, dict) else {}
    ease = float(prev_state.get("ease", 2.5) or 2.5)
    reps = int(prev_state.get("reps", 0) or 0)
    interval = int(prev_state.get("interval_days", 0) or 0)
    r = (rating or "good").strip().lower()

    if r == "again":
        reps = 0
        interval = 0
        ease = max(1.3, round(ease - 0.2, 2))
    elif r == "hard":
        reps = max(1, reps + 1)
        interval = 1 if interval <= 0 else max(1, round(interval * 1.2))
        ease = max(1.3, round(ease - 0.15, 2))
    elif r == "easy":
        reps += 1
        interval = 4 if reps == 1 else (7 if reps == 2 else max(2, round(interval * ease * 1.3)))
        ease = round(ease + 0.15, 2)
    else:  # "good"
        r = "good"
        reps += 1
        interval = 1 if reps == 1 else (6 if reps == 2 else max(2, round(interval * ease)))

    now = datetime.now(timezone.utc)
    next_review = now + timedelta(days=interval)
    return {
        "rating": r,
        "interval_days": interval,
        "ease": ease,
        "reps": reps,
        "next_review_at": next_review.isoformat(),
        "updated_at": now.isoformat(),
    }


@router.post(
    "/{file_id}/chat",
    response_model=DocumentChatResponse,
    summary="Interactive in-document grounded QA with citations",
)
def chat_with_document(
    file_id: int,
    payload: DocumentChatRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> DocumentChatResponse:
    tier = _ensure_study_ai_available()
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    doc_text = pc.extracted_text or pc.summary or ""
    fast_mode = bool(getattr(current_user, "ai_fast_mode", False))
    with registry.fast_mode_scope(fast_mode):
        res = study_intelligence.answer_document_question(
            doc_text,
            payload.message,
            history=payload.history,
            tier=tier,
            db=db,
            file_id=uf.id,
            user_id=current_user.id,
            page_count=pc.page_count,
        )
    return DocumentChatResponse(**res)


@router.post(
    "/{file_id}/study-pack",
    response_model=StudyPackResponse,
    summary="Generate interactive study flashcards and retention quiz",
)
def generate_study_pack_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    payload: StudyPackRequest | None = None,
) -> StudyPackResponse:
    tier = _ensure_study_ai_available()
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    doc_text = pc.summary or pc.extracted_text or ""
    req = payload or StudyPackRequest()
    labels_dict = _load_labels_dict(pc)

    prev_pack = labels_dict.get("study_pack", {})
    prev_avoids = list(req.avoid_items or [])
    if isinstance(prev_pack, dict):
        for c in prev_pack.get("flashcards", []):
            if isinstance(c, dict) and c.get("front"):
                prev_avoids.append(c["front"])
        for q in prev_pack.get("quiz", []):
            if isinstance(q, dict) and q.get("question"):
                prev_avoids.append(q["question"])

    tracking = _can_track_study_progress(pc)
    if tracking:
        job_progress.start(pc.id, "Synthesizing study flashcards & quiz", total=2)
    fast_mode = bool(getattr(current_user, "ai_fast_mode", False))
    try:
        with registry.fast_mode_scope(fast_mode):
            pack = study_intelligence.generate_study_pack(
                doc_text,
                num_cards=req.num_cards,
                num_quiz=req.num_quiz,
                avoid_items=prev_avoids,
                tier=tier,
            )
        if tracking:
            job_progress.advance(pc.id)
            job_progress.set_stage(pc.id, "Saving study pack")

        if not pack.get("is_fallback"):
            labels_dict["study_pack"] = {
                "flashcards": pack["flashcards"],
                "quiz": pack["quiz"],
            }
            labels_dict["study_pack_hash"] = narration_prefs.compute_study_pack_hash(pc)
            labels_dict.pop("study_pack_dirty", None)
            # Fresh card/quiz set invalidates prior answer indices cleanly.
            labels_dict["study_pack_progress"] = {"card_ratings": {}, "quiz_answers": {}}
            pc.narration_labels = json.dumps(labels_dict)
            db.add(pc)
            try:
                db.commit()
            except Exception:
                db.rollback()

        if tracking:
            job_progress.finish(pc.id)
    finally:
        if tracking:
            job_progress.discard_if_unfinished(pc.id)

    return StudyPackResponse(
        flashcards=pack["flashcards"],
        quiz=pack["quiz"],
        is_fallback=bool(pack.get("is_fallback", False)),
        progress=labels_dict.get("study_pack_progress"),
    )


@router.get(
    "/{file_id}/study-pack",
    response_model=StudyPackResponse,
    summary="Retrieve cached or generate study pack for document",
)
def get_study_pack_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
) -> StudyPackResponse:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    labels_dict = _load_labels_dict(pc)
    cached_pack = labels_dict.get("study_pack")
    if isinstance(cached_pack, dict) and cached_pack.get("flashcards") and cached_pack.get("quiz"):
        return StudyPackResponse(
            flashcards=cached_pack["flashcards"],
            quiz=cached_pack["quiz"],
            is_fallback=False,
            progress=labels_dict.get("study_pack_progress"),
        )

    return generate_study_pack_endpoint(file_id, current_user, db)


@router.put(
    "/{file_id}/study-pack/progress",
    summary="Persist SM-2 flashcard mastery ratings and quiz attempts",
)
def update_study_pack_progress(
    file_id: int,
    payload: StudyPackProgressUpdate,
    current_user: CurrentUser,
    db: DbSession,
) -> dict:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    labels_dict = _load_labels_dict(pc)
    if payload.reset_progress:
        progress_state: dict = {"card_ratings": {}, "quiz_answers": {}}
    else:
        raw_prog = labels_dict.get("study_pack_progress")
        progress_state = dict(raw_prog) if isinstance(raw_prog, dict) else {}
        if not isinstance(progress_state.get("card_ratings"), dict):
            progress_state["card_ratings"] = {}
        if not isinstance(progress_state.get("quiz_answers"), dict):
            progress_state["quiz_answers"] = {}

        if payload.card_index is not None and payload.rating:
            key = str(payload.card_index)
            progress_state["card_ratings"][key] = _compute_sm2_card_state(
                progress_state["card_ratings"].get(key), payload.rating
            )

        if payload.quiz_index is not None and payload.selected_index is not None:
            qkey = str(payload.quiz_index)
            progress_state["quiz_answers"][qkey] = {
                "selected_index": int(payload.selected_index),
                "is_correct": bool(payload.is_correct),
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }

    labels_dict["study_pack_progress"] = progress_state
    pc.narration_labels = json.dumps(labels_dict)
    db.add(pc)
    db.commit()
    return progress_state


@router.get(
    "/{file_id}/study-pack/export",
    summary="Download cached study flashcards and quiz as Word (.docx) or Markdown",
    response_class=Response,
)
def export_study_pack(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    format: str = Query("docx", pattern="^(docx|markdown)$"),
) -> Response:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    labels_dict = _load_labels_dict(uf.processed_content)
    pack = labels_dict.get("study_pack")
    if not isinstance(pack, dict) or not (pack.get("flashcards") or pack.get("quiz")):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No generated study pack to export yet.",
        )

    stem = os.path.splitext(uf.original_filename)[0] or "study_pack"
    cards = pack.get("flashcards") or []
    quiz = pack.get("quiz") or []

    lines = [f"# Study Pack — {stem}", ""]
    if cards:
        lines.extend(["## Flashcards", ""])
        for i, c in enumerate(cards, 1):
            tag = c.get("tag") or "Concept"
            lines.append(f"### {i}. [{tag}] {c.get('front', '')}")
            lines.append(f"{c.get('back', '')}")
            lines.append("")
    if quiz:
        lines.extend(["## Self-Test Quiz", ""])
        for i, q in enumerate(quiz, 1):
            lines.append(f"**Q{i}. {q.get('question', '')}**")
            opts = q.get("options") or []
            for idx, opt in enumerate(opts):
                marker = " (Answer)" if idx == q.get("correct_index") else ""
                lines.append(f"- {chr(65 + idx)}. {opt}{marker}")
            if q.get("explanation"):
                lines.append(f"  > Explanation: {q['explanation']}")
            lines.append("")
    raw_markdown = "\n".join(lines).strip()

    if format == "docx":
        docx_bytes = document_export.markdown_to_docx(
            raw_markdown, title=f"{stem} — Study Pack"
        )
        fname = f"{stem} - Study Pack.docx"
        return Response(
            content=docx_bytes,
            media_type=_DOCX_MEDIA_TYPE,
            headers={
                "Content-Disposition": (
                    f'attachment; filename="{_ascii_filename(stem, "Study Pack")}"; '
                    f"filename*=UTF-8''{quote(fname)}"
                )
            },
        )

    fname = f"{stem}_study_pack.md"
    media_type = "text/markdown; charset=utf-8"

    safe_ascii = "".join(ch for ch in fname if ch.isascii() and (ch.isalnum() or ch in "._- ")) or "study_pack.md"
    return Response(
        content=(raw_markdown + "\n").encode("utf-8"),
        media_type=media_type,
        headers={
            "Content-Disposition": (
                f'attachment; filename="{safe_ascii}"; '
                f"filename*=UTF-8''{quote(fname)}"
            )
        },
    )


@router.get(
    "/{file_id}/headings",
    response_model=DocumentHeadingsResponse,
    summary="Get extracted section headings and main topics for selective podcast study",
)
def get_document_headings_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    source: Literal["auto", "extracted", "summary"] = Query(default="auto"),
) -> DocumentHeadingsResponse:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()
    pc = uf.processed_content
    if source == "extracted":
        doc_text = pc.extracted_text or ""
    elif source == "summary":
        doc_text = pc.summary or ""
    else:
        doc_text = pc.summary or pc.extracted_text or ""
    headings = study_intelligence.extract_document_headings(doc_text)
    return DocumentHeadingsResponse(headings=headings)


@router.post(
    "/{file_id}/podcast",
    response_model=PodcastResponse,
    summary="Generate two-host study podcast dialogue script and tier-aware neural audio",
)
def generate_podcast_script_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    payload: PodcastRequest | None = None,
) -> PodcastResponse:
    tier = _ensure_study_ai_available()
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    req = payload or PodcastRequest()
    pc = uf.processed_content
    doc_text = pc.summary or pc.extracted_text or ""

    tracking = _can_track_study_progress(pc)
    if tracking:
        job_progress.start(pc.id, "Writing two-host podcast script", total=2)

    fast_mode = bool(getattr(current_user, "ai_fast_mode", False))
    try:
        # 1. Generate multi-speaker dialogue script with requested depth & topics
        with registry.fast_mode_scope(fast_mode):
            res = study_intelligence.generate_podcast_dialogue(
                doc_text,
                depth=req.depth,
                selected_topics=req.selected_topics,
                duo=req.duo,
                tier=tier,
            )

        # 2. Synthesize tier-resolved TTS audio for the podcast dialogue
        has_audio = False
        audio_url = None
        duration_seconds = 0.0

        try:
            combined_audio, enriched_dialogue, dur = (
                study_intelligence.synthesize_podcast_audio(
                    res["dialogue"],
                    duo=req.duo,
                    progress_id=pc.id if tracking else None,
                    custom_lexicon=user_crud.get_custom_lexicon(current_user),
                )
            )
            res["dialogue"] = enriched_dialogue
            duration_seconds = dur

            p_dir = audio_file.audio_dir(current_user.id, pc.id)
            p_dir.mkdir(parents=True, exist_ok=True)
            podcast_file = p_dir / "podcast.wav"
            audio_file.write_wav(combined_audio, podcast_file)

            has_audio = True
            audio_url = f"/api/files/{file_id}/podcast/audio"
        except Exception as exc:
            logger.warning("Could not synthesize podcast audio: %s", exc)

        res["has_audio"] = has_audio
        res["audio_url"] = audio_url
        res["duration_seconds"] = duration_seconds
        res["duo"] = req.duo
        res["depth"] = req.depth

        labels_dict = _load_labels_dict(pc)
        labels_dict["podcast_script"] = res
        pc.narration_labels = json.dumps(labels_dict)
        db.add(pc)
        try:
            db.commit()
        except Exception:
            db.rollback()

        if tracking:
            job_progress.finish(pc.id)
        return PodcastResponse(**res)
    finally:
        if tracking:
            job_progress.discard_if_unfinished(pc.id)


@router.get(
    "/{file_id}/podcast/audio",
    summary="Stream generated study podcast audio WAV file",
)
def get_podcast_audio_endpoint(
    file_id: int,
    current_user: FlexibleUser,
    db: DbSession,
) -> FileResponse:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    p_dir = audio_file.audio_dir(current_user.id, pc.id)
    podcast_file = p_dir / "podcast.wav"
    if not podcast_file.is_file():
        raise _not_found()

    return FileResponse(
        str(podcast_file),
        media_type="audio/wav",
        headers={
            "Content-Disposition": f'inline; filename="podcast_{file_id}.wav"',
            "Accept-Ranges": "bytes",
        },
    )


@router.get(
    "/{file_id}/concept-map",
    response_model=ConceptMapResponse,
    summary="Retrieve cached Mermaid.js concept diagram for document",
)
def get_concept_map_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
) -> ConceptMapResponse:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    labels_dict = _load_labels_dict(uf.processed_content)
    cached_map = labels_dict.get("concept_map")
    if isinstance(cached_map, dict) and isinstance(cached_map.get("mermaid"), str):
        return ConceptMapResponse(mermaid=cached_map["mermaid"])
    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail="No concept map generated yet.",
    )


@router.post(
    "/{file_id}/concept-map",
    response_model=ConceptMapResponse,
    summary="Generate dynamic Mermaid.js concept diagram from document",
)
def generate_concept_map_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    payload: ConceptMapRequest | None = None,
) -> ConceptMapResponse:
    tier = _ensure_study_ai_available()
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    labels_dict = _load_labels_dict(pc)
    force = bool(payload and payload.force)
    if not force:
        cached_map = labels_dict.get("concept_map")
        if isinstance(cached_map, dict) and isinstance(cached_map.get("mermaid"), str):
            return ConceptMapResponse(mermaid=cached_map["mermaid"])

    doc_text = pc.summary or pc.extracted_text or ""
    tracking = _can_track_study_progress(pc)
    if tracking:
        job_progress.start(pc.id, "Mapping document concepts to Mermaid", total=2)
    fast_mode = bool(getattr(current_user, "ai_fast_mode", False))
    try:
        with registry.fast_mode_scope(fast_mode):
            mermaid_code = study_intelligence.generate_mermaid_concept_map(doc_text, tier=tier)
        if tracking:
            job_progress.advance(pc.id)
            job_progress.set_stage(pc.id, "Saving concept map")
        labels_dict["concept_map"] = {
            "mermaid": mermaid_code,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        pc.narration_labels = json.dumps(labels_dict)
        db.add(pc)
        try:
            db.commit()
        except Exception:
            db.rollback()
        if tracking:
            job_progress.finish(pc.id)
        return ConceptMapResponse(mermaid=mermaid_code)
    finally:
        if tracking:
            job_progress.discard_if_unfinished(pc.id)


MAX_DIAGRAM_STUDIO_BYTES = 6_000_000


@router.get(
    "/{file_id}/diagram",
    response_model=DiagramStudioState,
    summary="Retrieve saved Diagram Studio workspace",
)
def get_diagram_studio_endpoint(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
) -> DiagramStudioState:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    labels_dict = _load_labels_dict(uf.processed_content)
    saved = labels_dict.get("diagram_studio")
    if isinstance(saved, dict):
        try:
            return DiagramStudioState.model_validate(saved)
        except Exception:
            pass
    default_title = Path(uf.original_filename).stem
    return DiagramStudioState(title=default_title)


@router.put(
    "/{file_id}/diagram",
    response_model=DiagramStudioState,
    summary="Save Diagram Studio workspace",
)
def save_diagram_studio_endpoint(
    file_id: int,
    payload: DiagramStudioState,
    current_user: CurrentUser,
    db: DbSession,
) -> DiagramStudioState:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    data = payload.model_dump()
    data["updated_at"] = datetime.now(timezone.utc).isoformat()
    serialized = json.dumps(data)
    if len(serialized.encode("utf-8")) > MAX_DIAGRAM_STUDIO_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="Diagram workspace exceeds the 6 MB limit.",
        )

    labels_dict = _load_labels_dict(pc)
    labels_dict["diagram_studio"] = data
    labels_dict["diagram_studio_migrated"] = True
    pc.narration_labels = json.dumps(labels_dict)
    db.add(pc)

    # Keep the multi-diagram table synchronized with legacy per-file PUT calls
    from sqlalchemy import select as _select
    from app.models.diagram import Diagram as _Diagram

    existing_diag = db.scalar(
        _select(_Diagram)
        .where(_Diagram.user_id == current_user.id, _Diagram.file_id == file_id)
        .order_by(_Diagram.updated_at.desc(), _Diagram.id.desc())
    )
    flow_nodes = (data.get("flow") or {}).get("nodes") or []
    flow_edges = (data.get("flow") or {}).get("edges") or []
    clean_title = (payload.title or Path(uf.original_filename).stem or "Untitled Diagram").strip()[:160]
    if existing_diag is not None:
        existing_diag.title = clean_title
        existing_diag.diagram_type = (payload.diagram_type or "architecture")[:40]
        existing_diag.node_count = len(flow_nodes)
        existing_diag.edge_count = len(flow_edges)
        existing_diag.state_json = serialized
        existing_diag.ai_generated = bool(payload.ai_generated)
        existing_diag.updated_at = datetime.now(timezone.utc)
        db.add(existing_diag)
    elif len(flow_nodes) > 0 or len(((data.get("whiteboard") or {}).get("elements") or [])) > 0:
        db.add(
            _Diagram(
                user_id=current_user.id,
                file_id=file_id,
                title=clean_title,
                diagram_type=(payload.diagram_type or "architecture")[:40],
                node_count=len(flow_nodes),
                edge_count=len(flow_edges),
                state_json=serialized,
                ai_generated=bool(payload.ai_generated),
            )
        )

    db.commit()
    return DiagramStudioState.model_validate(data)


@router.post(
    "/{file_id}/diagram/recognize-sketch",
    response_model=DiagramSketchRecognizeResponse,
    summary="Identify a hand-drawn diagram sketch using local vision AI",
)
def recognize_diagram_sketch_endpoint(
    file_id: int,
    payload: DiagramSketchRecognizeRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> DiagramSketchRecognizeResponse:
    tier = _ensure_study_ai_available()
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    fast_mode = bool(getattr(current_user, "ai_fast_mode", False))
    try:
        with registry.fast_mode_scope(fast_mode):
            recognized = study_intelligence.recognize_diagram_sketch(
                payload.image_base64,
                tier=tier,
            )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc

    return DiagramSketchRecognizeResponse.model_validate(recognized)


@router.post(
    "/{file_id}/diagram/generate",
    response_model=DiagramGenerateResponse,
    summary="Generate a structured node-and-edge diagram from document text via local AI",
)
def generate_diagram_studio_endpoint(
    file_id: int,
    payload: DiagramGenerateRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> DiagramGenerateResponse:
    tier = _ensure_study_ai_available()
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    pc = uf.processed_content
    raw_doc = pc.summary or pc.extracted_text or ""
    use_doc = study_intelligence.should_use_document_context(
        payload.prompt,
        bool(raw_doc.strip()),
        explicit=payload.use_document_context,
        filename=uf.original_filename or "",
    )
    if not use_doc and not (payload.prompt or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Enter a prompt when document context is disabled.",
        )

    tracking = _can_track_study_progress(pc)
    if tracking:
        job_progress.start(pc.id, "Designing structured diagram with local AI", total=2)
    fast_mode = bool(getattr(current_user, "ai_fast_mode", False))
    try:
        try:
            with registry.fast_mode_scope(fast_mode):
                generated = study_intelligence.generate_structured_diagram(
                    raw_doc if use_doc else "",
                    diagram_type=payload.diagram_type,
                    custom_prompt=payload.prompt,
                    direction=payload.direction,
                    tier=tier,
                )
        except ModelUnavailableError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=str(exc),
            ) from exc
        if tracking:
            job_progress.advance(pc.id)
            job_progress.set_stage(pc.id, "Saving diagram")

        labels_dict = _load_labels_dict(pc)
        existing_saved = labels_dict.get("diagram_studio")
        existing_state = (
            existing_saved if isinstance(existing_saved, dict) else {}
        )
        merged_state = DiagramStudioState(
            active_engine=(
                existing_state.get("active_engine")
                if existing_state.get("active_engine") in {"flow", "whiteboard"}
                else "flow"
            ),
            diagram_type=generated["diagram_type"],
            title=generated["title"],
            flow=generated["flow"],
            whiteboard=existing_state.get("whiteboard") or {},
            updated_at=datetime.now(timezone.utc).isoformat(),
            ai_generated=not bool(generated.get("is_fallback")),
        )
        labels_dict["diagram_studio"] = merged_state.model_dump()
        pc.narration_labels = json.dumps(labels_dict)
        db.add(pc)
        try:
            db.commit()
        except Exception:
            db.rollback()
        if tracking:
            job_progress.finish(pc.id)
        return DiagramGenerateResponse.model_validate(generated)
    finally:
        if tracking:
            job_progress.discard_if_unfinished(pc.id)


@router.post(
    "/{file_id}/code-study",
    response_model=CodeStudyResponse,
    summary="CS Code-Aware Study Mode: generate code breakdown or control-flow Mermaid flowchart",
)
def code_study_endpoint(
    file_id: int,
    payload: CodeStudyRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> CodeStudyResponse:
    tier = _ensure_study_ai_available()
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()

    action = payload.action.strip().lower()
    if action not in ("explain", "flowchart"):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Action must be 'explain' or 'flowchart'.",
        )
    fast_mode = bool(getattr(current_user, "ai_fast_mode", False))
    try:
        with registry.fast_mode_scope(fast_mode):
            res = study_intelligence.study_code_block(
                code=payload.code,
                language=payload.language,
                action=action,
                tier=tier,
                document_context=uf.processed_content.extracted_text,
                filename=uf.original_filename,
            )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc
    return CodeStudyResponse(**res)


# --------------------------------------------------------------------------- #
# Document Highlights & Study Margin Notes
# --------------------------------------------------------------------------- #


@router.get(
    "/{file_id}/notes",
    response_model=StudyNotesListResponse,
    summary="List saved highlights and study margin notes for a document",
)
def list_study_notes(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
) -> StudyNotesListResponse:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()
    raw_notes = narration_prefs.get_study_notes(uf.processed_content)
    return StudyNotesListResponse(
        file_id=file_id,
        notes=[StudyNoteRead(**item) for item in raw_notes],
    )


@router.post(
    "/{file_id}/notes",
    response_model=StudyNoteRead,
    status_code=status.HTTP_201_CREATED,
    summary="Create a document highlight or study margin note",
)
def create_study_note(
    file_id: int,
    body: StudyNoteCreate,
    current_user: CurrentUser,
    db: DbSession,
) -> StudyNoteRead:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()
    entry = narration_prefs.add_study_note(
        uf.processed_content,
        mode=body.mode.value,
        quote=body.quote,
        note=body.note,
        color=body.color,
        block_line=body.block_line,
    )
    db.add(uf.processed_content)
    db.commit()
    return StudyNoteRead(**entry)


@router.patch(
    "/{file_id}/notes/{note_id}",
    response_model=StudyNoteRead,
    summary="Update a study note's text or highlight color",
)
def update_study_note_endpoint(
    file_id: int,
    note_id: str,
    body: StudyNoteUpdate,
    current_user: CurrentUser,
    db: DbSession,
) -> StudyNoteRead:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()
    try:
        updated = narration_prefs.update_study_note(
            uf.processed_content,
            note_id,
            note=body.note,
            color=body.color,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Study note not found."
        )
    db.add(uf.processed_content)
    db.commit()
    return StudyNoteRead(**updated)


@router.delete(
    "/{file_id}/notes/{note_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a study highlight or margin note",
    response_class=Response,
)
def delete_study_note_endpoint(
    file_id: int,
    note_id: str,
    current_user: CurrentUser,
    db: DbSession,
) -> Response:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _not_found()
    removed = narration_prefs.delete_study_note(uf.processed_content, note_id)
    if not removed:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Study note not found."
        )
    db.add(uf.processed_content)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


_MODE_DISPLAY_LABELS = {
    "full_text": "Full Text",
    "summarize": "Summary",
    "explain": "Explanation",
}
_COLOR_TAG_LABELS = {
    "sunny": "Key Idea",
    "blue": "Concept / Definition",
    "mint": "Example / Takeaway",
    "coral": "Review / Warning",
}


@router.post(
    "/{file_id}/notes/export",
    summary="Export study highlights, margin notes, and audio bookmarks as DOCX",
    response_class=Response,
)
def export_study_notes(
    file_id: int,
    body: StudyNotesExportRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> Response:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()

    notes = narration_prefs.get_study_notes(uf.processed_content)
    if not body.include_highlights_only:
        notes = [n for n in notes if n.get("note", "").strip()]
    bookmarks = body.bookmarks if body.include_bookmarks else []
    if not notes and not bookmarks:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="There are no study notes or audio bookmarks to export yet.",
        )

    lines: list[str] = [f"Source file: **{uf.original_filename}**", ""]

    if notes:
        for mode_key in ("full_text", "summarize", "explain"):
            mode_notes = [n for n in notes if n["mode"] == mode_key]
            if not mode_notes:
                continue
            lines.append(f"## {_MODE_DISPLAY_LABELS.get(mode_key, mode_key)}")
            lines.append("")
            for entry in mode_notes:
                tag = _COLOR_TAG_LABELS.get(entry["color"], "Highlight")
                lines.append(f"### {tag}")
                if entry["quote"]:
                    for q_line in entry["quote"].splitlines():
                        lines.append(f"> {q_line}")
                    lines.append("")
                if entry["note"]:
                    lines.append(f"**Study Note:** {entry['note']}")
                    lines.append("")

    if bookmarks:
        lines.append("## Audio Bookmarks")
        lines.append("")
        for bm in bookmarks:
            m_label = _MODE_DISPLAY_LABELS.get(bm.mode, bm.mode)
            lines.append(f"- **{bm.time_label}** ({m_label}) — {bm.label}")
        lines.append("")

    stem = os.path.splitext(uf.original_filename)[0] or "document"
    content = document_export.markdown_to_docx(
        "\n".join(lines).strip(), title=f"{stem} — Study Notes"
    )
    return Response(
        content=content,
        media_type=_DOCX_MEDIA_TYPE,
        headers={
            "Content-Disposition": (
                f'attachment; filename="{_ascii_filename(stem, "Study Notes")}"; '
                f"filename*=UTF-8''{quote(f'{stem} - Study Notes.docx')}"
            )
        },
    )
