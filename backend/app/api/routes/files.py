"""File endpoints for the Document Input module (UploadController, §10.2).

All routes require ``CurrentUser``; every read/delete is scoped to the caller's
``id`` so another user's ``file_id`` returns ``404`` — never ``403`` — so the
API does not leak whether a file exists (SRS 2.4.6 / 2.4.7).

Editing/version/export routes live in ``files_editing.py`` and Study AI / notes
routes live in ``files_study.py``; both are mounted onto ``router`` below.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any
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
from fastapi.responses import (
    FileResponse,
    StreamingResponse,
)
from app.api.deps import (
    CurrentUser,
    DbSession,
    FlexibleUser,
)
from app.core.config import settings
from app.core.tiers import (
    get_active_tier,
    has_llm,
)
from app.crud import audio as audio_crud
from app.crud import collection as collection_crud
from app.crud import file as file_crud
from app.models.enums import (
    FileCategory,
    FileType,
    ProcessingStatus,
)
from app.models.processed_content import ProcessedContent
from app.models.uploaded_file import UploadedFile
from app.schemas.collection import FileCollectionAssign
from app.schemas.file import (
    ContentEdit,
    EmbeddedImageItem,
    EmbeddedImagesListResponse,
    FileDetail,
    FileRead,
    FileStatus,
    JobProgressRead,
    ProcessFileRequest,
)
from app.schemas.study_intelligence import FileSearchResult
from app.schemas.text_understanding import (
    ExplainRequest,
    SummarizeRequest,
)
from app.services import (
    content_edit,
    job_progress,
    preview_converter,
    rag,
    storage,
    token_stream,
)
from app.services.audio import (
    audio_file,
    live_stream,
)
from app.services.extraction import detector
from app.services.extraction.detector import (
    InvalidFileError,
    UnsupportedFileTypeError,
)
from app.services.extraction.pipeline import run_extraction
from app.services.image_understanding import description as image_description
from app.services.image_understanding.pipeline import process_file
from app.services.text_understanding import range_slice
from app.services.text_understanding.pipeline import (
    run_explain,
    run_summarize,
)
import logging

from app.api.routes.files_common import (  # noqa: F401 - re-exported for tests
    _DOCX_MEDIA_TYPE,
    _ascii_filename,
    _ensure_text_job_allowed,
    _file_detail,
    _not_found,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/files", tags=["files"])
@router.post(
    "/upload",
    response_model=FileRead,
    status_code=status.HTTP_201_CREATED,
    summary="Upload a file for processing",
)
def upload_file(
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

    # 1b-c. Bounded chunked read: reject files exceeding MAX_UPLOAD_SIZE_MB immediately
    # without buffering an arbitrarily large upload into Python RAM.
    max_bytes = settings.MAX_UPLOAD_SIZE_MB * 1024 * 1024
    content = file.file.read(max_bytes + 1)

    if len(content) == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Uploaded file is empty."
        )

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
- **Optional Image Understanding:** Describes diagrams and embedded figures when running on Tier A, Tier B, or Tier C hardware.
- **AI Text Understanding:** Generates structured **Summaries** (all tiers) or plain-language **Explanations** (Tier A, Tier B, and Tier C).
- **Neural Speech Synthesis:** Converts any output mode into natural spoken audio with per-line mute control.

## 2. Hardware-Adaptive Four-Tier Architecture

| Tier | Target Hardware | Text & Vision Stack | Speech Engine |
| --- | --- | --- | --- |
| Tier A | 16 GB+ RAM & 12–16 GB+ VRAM | Unified VLM (Gemma 4 12B, 16K–32K ctx) + RapidOCR | Kokoro-82M / Piper Turbo ONNX |
| Tier B | 12–16 GB RAM or 6–8 GB VRAM | Multimodal VLM (Qwen 3.5 4B, 16K ctx) + RapidOCR | Kokoro-82M / Piper Turbo ONNX |
| Tier C | 8 GB RAM or 4 GB VRAM | Compact VLM (Qwen 3.5 2B, 8K ctx) + RapidOCR | Kokoro-82M / Piper Turbo ONNX |
| Tier D | 4 GB+ RAM (CPU lightweight) | Extractive Summarizer (sumy) + Instant Q&A + RapidOCR | Kokoro-82M / Piper Turbo ONNX |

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
    """Search user files via SQL snippet extraction + FTS5 without hydrating full books into RAM."""
    from sqlalchemy import func, select, text as sql_text
    from app.models.processed_content import ProcessedContent
    from app.models.uploaded_file import UploadedFile
    from app.services import rag

    query_str = q.strip().lower()
    if not query_str:
        return []

    # 1. Load only lightweight metadata rows (zero extracted_text/summary/explanation blobs).
    meta_rows = db.execute(
        select(
            UploadedFile.id,
            UploadedFile.original_filename,
            UploadedFile.created_at,
        )
        .where(UploadedFile.user_id == current_user.id)
        .order_by(UploadedFile.created_at.desc(), UploadedFile.id.desc())
    ).all()
    if not meta_rows:
        return []

    meta_by_id = {
        int(r[0]): (str(r[1]), r[2].isoformat() if r[2] else "")
        for r in meta_rows
    }
    matched: dict[int, tuple[str, str]] = {}

    # Filename hits first (instant in-memory scan of short titles).
    for fid, (fname, _created) in meta_by_id.items():
        if query_str in fname.lower():
            matched[fid] = ("Filename", f"File name contains '{q}'")

    remaining_ids = [fid for fid in meta_by_id if fid not in matched]
    q_len = len(query_str)

    # 2. SQLite-side snippet extraction for Summary -> Explanation -> Full Text
    #    (pulls only ~100 chars per hit instead of multi-MB book columns).
    is_sqlite = False
    try:
        is_sqlite = db.get_bind().dialect.name == "sqlite"
    except Exception:
        is_sqlite = False

    if remaining_ids and is_sqlite:
        # 2a. Check short derived fields (Summary / Explanation) via SQLite instr().
        for label, col in (
            ("Summary", ProcessedContent.summary),
            ("Explanation", ProcessedContent.explanation),
        ):
            if not remaining_ids:
                break
            pos_expr = func.instr(func.lower(col), query_str)
            start_expr = func.max(1, pos_expr - 40)
            snip_expr = func.substr(col, start_expr, q_len + 80)
            rows = db.execute(
                select(ProcessedContent.uploaded_file_id, snip_expr)
                .where(
                    ProcessedContent.uploaded_file_id.in_(remaining_ids),
                    col.is_not(None),
                    pos_expr > 0,
                )
            ).all()
            for uf_id, snip in rows:
                fid = int(uf_id)
                if fid not in matched:
                    matched[fid] = (label, f"…{str(snip or '')}…")
            remaining_ids = [fid for fid in remaining_ids if fid not in matched]

        # 2b. Indexed Porter-stemmed FTS5 FIRST for Full Text so large books never
        #     force full-table overflow scans on HDD when already indexed.
        indexed_ids: set[int] = set()
        fts_q = ""
        if remaining_ids and rag.ensure_fts_table(db):
            fts_q = rag._build_fts_query(q)
            try:
                idx_rows = db.execute(
                    sql_text(
                        "SELECT DISTINCT file_id FROM document_chunks_fts WHERE user_id = :uid"
                    ),
                    {"uid": int(current_user.id)},
                ).all()
                indexed_ids = {int(r[0]) for r in idx_rows}
            except Exception:
                indexed_ids = set()

            if fts_q:
                try:
                    fts_rows = db.execute(
                        sql_text(
                            """
                            SELECT file_id, snippet(document_chunks_fts, 5, '', '', '…', 18)
                            FROM document_chunks_fts
                            WHERE document_chunks_fts MATCH :q
                              AND user_id = :uid
                            ORDER BY bm25(document_chunks_fts)
                            LIMIT 200
                            """
                        ),
                        {"q": fts_q, "uid": int(current_user.id)},
                    ).all()
                    for uf_id, snip in fts_rows:
                        fid = int(uf_id)
                        if fid in meta_by_id and fid not in matched:
                            matched[fid] = ("Full Text", str(snip or ""))
                except Exception:
                    pass
                remaining_ids = [fid for fid in remaining_ids if fid not in matched]

        # 2c. Fall back to SQLite instr() on extracted_text ONLY for unindexed files
        #     (e.g. brand-new sample docs) or non-tokenizable punctuation queries.
        scan_ids = (
            remaining_ids
            if not fts_q
            else [fid for fid in remaining_ids if fid not in indexed_ids]
        )
        if scan_ids:
            col = ProcessedContent.extracted_text
            pos_expr = func.instr(func.lower(col), query_str)
            start_expr = func.max(1, pos_expr - 40)
            snip_expr = func.substr(col, start_expr, q_len + 80)
            rows = db.execute(
                select(ProcessedContent.uploaded_file_id, snip_expr)
                .where(
                    ProcessedContent.uploaded_file_id.in_(scan_ids),
                    col.is_not(None),
                    pos_expr > 0,
                )
            ).all()
            for uf_id, snip in rows:
                fid = int(uf_id)
                if fid not in matched:
                    matched[fid] = ("Full Text", f"…{str(snip or '')}…")
    elif remaining_ids:
        # Portable fallback for non-SQLite databases (e.g. Postgres).
        for f in file_crud.get_user_files(db, current_user.id, include_text=True):
            if f.id in matched:
                continue
            pc = f.processed_content
            for label, blob in (
                ("Summary", pc.summary if pc else None),
                ("Explanation", pc.explanation if pc else None),
                ("Full Text", pc.extracted_text if pc else None),
            ):
                if blob and query_str in blob.lower():
                    idx = blob.lower().find(query_str)
                    start = max(0, idx - 40)
                    end = min(len(blob), idx + q_len + 40)
                    matched[f.id] = (label, f"…{blob[start:end]}…")
                    break

    results: list[FileSearchResult] = []
    for fid, (fname, created_iso) in meta_by_id.items():
        hit = matched.get(fid)
        if hit is not None:
            results.append(
                FileSearchResult(
                    file_id=fid,
                    filename=fname,
                    matched_field=hit[0],
                    snippet=hit[1],
                    created_at=created_iso,
                )
            )
    return results




def _maybe_upgrade_legacy_office_extract(db: DbSession, uf: UploadedFile) -> None:
    """Silently upgrade untouched pre-v3.35 DOCX/PPTX extracts in < 20 ms.

    Restores true Word ordered/nested numbering, horizontal topic dividers, and
    unified callout formatting on existing uploads without adding any UI clutter
    and without ever overwriting manual edits (``full_text_edited_at``).
    """
    pc = uf.processed_content
    if (
        pc is None
        or not pc.extracted_text
        or getattr(pc, "full_text_edited_at", None) is not None
        or uf.file_type not in (FileType.DOCX, FileType.PPTX)
        or not uf.stored_path
    ):
        return
    if storage.get_extraction_version(uf.user_id, uf.id) >= storage.EXTRACTION_FORMAT_VERSION:
        return
    orig = storage.absolute_path(uf.stored_path)
    if not orig.is_file():
        return
    try:
        from app.services.extraction import structure_normalizer
        from app.services.extraction.extractors import docx as docx_extractor
        from app.services.extraction.extractors import pptx as pptx_extractor
        from app.services.image_understanding import description

        extractor = docx_extractor if uf.file_type is FileType.DOCX else pptx_extractor
        res = extractor.extract(orig, embedded_dir=None)
        if not res.text or not res.text.strip():
            return

        # Preserve any appended embedded-image analysis tail verbatim.
        prev_text = pc.extracted_text
        base_prev = description.strip_embedded_descriptions(prev_text)
        embedded_tail = prev_text[len(base_prev) :] if base_prev != prev_text else ""

        unified = structure_normalizer.normalize_structure(
            res.text, file_type=uf.file_type.value
        )
        storage.save_raw_extracted_text(uf.user_id, uf.id, res.text)
        storage.set_extraction_version(uf.user_id, uf.id)

        upgraded_full = f"{unified}{embedded_tail}" if embedded_tail else unified
        if upgraded_full != prev_text:
            pc.extracted_text = upgraded_full
            db.add(pc)
            db.commit()
            try:
                from app.services import rag

                rag.index_document(
                    db,
                    file_id=uf.id,
                    user_id=uf.user_id,
                    text=upgraded_full,
                    page_count=pc.page_count,
                    commit=True,
                )
            except Exception:
                pass
    except Exception:
        # Never block opening a file if optional format upgrade fails; mark checked.
        storage.set_extraction_version(uf.user_id, uf.id)


@router.get("/{file_id}", response_model=FileDetail, summary="File detail")
def get_file(file_id: int, current_user: CurrentUser, db: DbSession) -> FileDetail:
    """Metadata + status + extracted text. 404 if not owned by the caller."""
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()
    _maybe_upgrade_legacy_office_extract(db, uf)
    if (
        os.environ.get("VOXMIND_DESKTOP_MODE", "").strip() == "1"
        and uf.processed_content is not None
        and uf.processed_content.extracted_text
    ):
        try:
            from app.services.models import ollama_client

            ollama_client.prewarm_model_async()
        except Exception:
            pass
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
)
def get_embedded_image(
    file_id: int,
    image_name: str,
    db: DbSession,
    current_user: FlexibleUser,
) -> Response:
    """Stream an allowlisted embedded image by filename (e.g. img_1.png or img_1)."""
    import re
    from app.services.extraction.media_safety import (
        SERVABLE_MEDIA_TYPES,
        sanitize_svg_bytes,
    )

    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _not_found()

    clean_name = os.path.basename(image_name)
    if (
        not clean_name
        or clean_name != image_name
        or clean_name in (".", "..")
        or not re.fullmatch(r"[A-Za-z0-9._-]+", clean_name)
    ):
        raise _not_found()

    embed_dir = storage.embedded_dir(current_user.id, file_id).resolve()
    img_path: Path | None = None

    direct_path = (embed_dir / clean_name).resolve()
    if (
        direct_path.is_relative_to(embed_dir)
        and direct_path.is_file()
        and direct_path.suffix.lower() in SERVABLE_MEDIA_TYPES
    ):
        img_path = direct_path
    elif os.path.splitext(clean_name)[1] == "":
        # Extensionless lookup (e.g. img_1) — check allowlisted extensions explicitly,
        # never using unescaped Path.glob().
        for cand_ext in SERVABLE_MEDIA_TYPES:
            cand = (embed_dir / f"{clean_name}{cand_ext}").resolve()
            if cand.is_relative_to(embed_dir) and cand.is_file():
                img_path = cand
                break

    if img_path is None:
        raise _not_found()

    ext = img_path.suffix.lower()
    media_type = SERVABLE_MEDIA_TYPES[ext]
    headers = {
        "Content-Disposition": "inline",
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
    }
    if ext == ".svg":
        headers["Content-Security-Policy"] = (
            "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:"
        )
        return Response(
            content=sanitize_svg_bytes(img_path.read_bytes()),
            media_type=media_type,
            headers=headers,
        )
    return FileResponse(
        str(img_path),
        media_type=media_type,
        headers=headers,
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
    thumb: bool = Query(False),
) -> FileResponse:
    """Render and serve a specific page as a crisp PNG image (or compact JPEG thumbnail when thumb=true)."""
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or not uf.stored_path:
        raise _not_found()

    abs_path = storage.absolute_path(uf.stored_path)
    if not abs_path.is_file():
        raise _not_found()

    pdf_path = _resolve_pdf_path(abs_path)
    if pdf_path is None:
        raise _not_found()

    # Cache pages under uploads/{user_id}/{file_id}/rendered_pages/
    pages_cache_dir = pdf_path.parent / "rendered_pages"
    pages_cache_dir.mkdir(parents=True, exist_ok=True)
    cached_img = pages_cache_dir / (
        f"page_{page_num}_thumb.jpg" if thumb else f"page_{page_num}.png"
    )
    media_type = "image/jpeg" if thumb else "image/png"

    if cached_img.is_file() and cached_img.stat().st_size > 0:
        return FileResponse(
            str(cached_img),
            media_type=media_type,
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
        if thumb:
            rect = page.rect
            base_w = max(rect.width, 1.0)
            zoom = min(1.0, 480.0 / base_w)
            pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
            pix.save(str(cached_img), jpg_quality=84)
        else:
            zoom = 150 / 72
            mat = fitz.Matrix(zoom, zoom)
            pix = page.get_pixmap(matrix=mat, alpha=False)
            pix.save(str(cached_img))
        doc.close()

        return FileResponse(
            str(cached_img),
            media_type=media_type,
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


def _serialize_progress(progress: job_progress.JobProgress | None) -> JobProgressRead | None:
    if progress is None:
        return None
    return JobProgressRead(
        stage=progress.stage,
        current=progress.current,
        total=progress.total,
        determinate=progress.determinate,
        elapsed_seconds=round(progress.elapsed_seconds, 1),
        eta_seconds=progress.eta_seconds,
        done=progress.done,
        queued=progress.queued,
        queue_position=progress.queue_position,
        waiting_for=progress.waiting_for,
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
        progress=_serialize_progress(progress),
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
        progress=_serialize_progress(progress),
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
    job_progress.set_owner(pc.id, current_user.id, file_id=uf.id)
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
    job_progress.set_owner(pc.id, current_user.id, file_id=uf.id)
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
    job_progress.set_owner(pc.id, current_user.id, file_id=uf.id)
    job_progress.start(pc.id, "Explaining")
    background_tasks.add_task(run_explain, db.get_bind(), pc.id, options)
    return _file_detail(db, uf)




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
    # Capture the ProcessedContent id BEFORE deletion — cancel and tombstone any
    # active background worker first so it aborts immediately instead of recreating
    # deleted audio directories or inserting orphan FTS5 rows after deletion.
    pc_id = uf.processed_content.id if uf.processed_content is not None else None
    if pc_id is not None:
        job_progress.mark_deleted(pc_id)
    try:
        rag.delete_document_index(db, file_id, commit=False)
    except Exception as exc:
        logger.warning("RAG index delete skipped for file %s: %s", file_id, exc)
    try:
        from app.services import embeddings

        embeddings.clear_document_vectors(db, file_id)
    except Exception:
        pass
    file_crud.delete_file(db, uf)
    storage.delete_file_dir(user_id, file_id)
    if pc_id is not None:
        live_stream.cleanup_for_file(user_id, pc_id)
        audio_file.delete_audio_dir(user_id, pc_id)
        token_stream.clear(pc_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)






from app.api.routes.files_editing import router as _editing_router  # noqa: E402
from app.api.routes.files_study import router as _study_router  # noqa: E402

router.include_router(_editing_router)
router.include_router(_study_router)
