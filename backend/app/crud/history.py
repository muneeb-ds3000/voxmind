"""Data-access layer for the History Management module — the ``HistoryManager``.

``UserHistory`` (Impl. Ref. §10.1) is documented as *"an aggregate view that joins
User, UploadedFile, ProcessedContent, and GeneratedAudio into a single record...
in a single database join."* The faithful implementation is therefore a **query
over the existing tables**, not a separate denormalized table — no new table, no
migration. ``UploadedFile`` is the natural spine (it already carries ``user_id``
and ``created_at``); ``ProcessedContent`` and ``GeneratedAudio`` are joined in.

Both are **LEFT (outer)** joins so a file still being processed (no
``ProcessedContent`` yet) or one with no audio still appears in the history. The
joins can't be walked through relationships — ``GeneratedAudio`` is forward-only
(no back-reference on the finalized ``ProcessedContent``) — so the join is
expressed explicitly and yields ``(uploaded_file, processed_content,
generated_audio)`` triples.

Every read is scoped to ``user_id`` so a caller only ever sees their own history;
another user's ``file_id`` resolves to ``None`` here (→ ``404`` at the route),
never leaking existence (SRS 2.4.7).
"""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session, load_only

from app.models.enums import ProcessingStatus
from app.models.generated_audio import GeneratedAudio
from app.models.processed_content import ProcessedContent
from app.models.uploaded_file import UploadedFile


@dataclass(frozen=True)
class HistoryAggregate:
    """One joined history record — the §10.1 aggregate as a single object.

    ``processed_content`` / ``generated_audio`` are ``None`` when the LEFT join
    finds no matching row (a file still processing, or one with no audio yet).
    """

    uploaded_file: UploadedFile
    processed_content: ProcessedContent | None
    generated_audio: GeneratedAudio | None
    has_extracted_text: bool | None = None
    has_summary: bool | None = None
    has_explanation: bool | None = None


def _base_query() -> Select:
    """``UploadedFile`` LEFT JOIN ``ProcessedContent`` LEFT JOIN ``GeneratedAudio``.

    Selects the three entities as columns so each result row is the aggregate
    triple. Since a document can hold up to three ``GeneratedAudio`` rows (one
    per ``OutputMode``), the join targets the single most recently updated audio
    row per ``ProcessedContent`` via a correlated scalar subquery so a file with
    multiple readings never fans out into duplicate history rows.
    """
    latest_audio_id = (
        select(GeneratedAudio.id)
        .where(GeneratedAudio.processed_content_id == ProcessedContent.id)
        .order_by(GeneratedAudio.updated_at.desc(), GeneratedAudio.id.desc())
        .limit(1)
        .correlate(ProcessedContent)
        .scalar_subquery()
    )
    return (
        select(UploadedFile, ProcessedContent, GeneratedAudio)
        .outerjoin(
            ProcessedContent,
            ProcessedContent.uploaded_file_id == UploadedFile.id,
        )
        .outerjoin(
            GeneratedAudio,
            GeneratedAudio.id == latest_audio_id,
        )
    )


def _apply_filters(
    stmt: Select,
    *,
    status: ProcessingStatus | None,
    query: str | None,
) -> Select:
    """Apply the optional ``status`` / filename-``q`` filters (brief note 7).

    Applied identically to the items query and the COUNT query so ``total`` always
    matches the filtered result set. ``status`` matches ``ProcessedContent.status``
    (files with no ``ProcessedContent`` are excluded when a status is requested);
    ``query`` is a case-insensitive substring match on the original filename.
    """
    if status is not None:
        stmt = stmt.where(ProcessedContent.status == status)
    if query:
        stmt = stmt.where(UploadedFile.original_filename.ilike(f"%{query}%"))
    return stmt


def get_user_history(
    db: Session,
    user_id: int,
    *,
    limit: int,
    offset: int,
    status: ProcessingStatus | None = None,
    query: str | None = None,
) -> tuple[list[HistoryAggregate], int]:
    """The user's history: ``(items, total)``, reverse-chronological (FR-20).

    ``items`` are the aggregate triples for the requested page, ordered by
    ``UploadedFile.created_at`` DESC (id DESC as a stable tie-breaker); ``total``
    is the full count for the same filter (ignoring limit/offset), so the caller
    can paginate. ``limit``/``offset`` are pre-validated by the route.
    """
    items_stmt = (
        _apply_filters(_base_query(), status=status, query=query)
        .add_columns(
            func.length(func.coalesce(func.trim(ProcessedContent.extracted_text), "")) > 0,
            func.length(func.coalesce(func.trim(ProcessedContent.summary), "")) > 0,
            func.length(func.coalesce(func.trim(ProcessedContent.explanation), "")) > 0,
        )
        .options(
            load_only(
                ProcessedContent.id,
                ProcessedContent.uploaded_file_id,
                ProcessedContent.status,
            )
        )
        .where(UploadedFile.user_id == user_id)
        .order_by(UploadedFile.created_at.desc(), UploadedFile.id.desc())
        .limit(limit)
        .offset(offset)
    )
    rows = db.execute(items_stmt).all()
    items = [
        HistoryAggregate(
            uf,
            pc,
            audio,
            has_extracted_text=bool(has_ext) if pc is not None else False,
            has_summary=bool(has_sum) if pc is not None else False,
            has_explanation=bool(has_exp) if pc is not None else False,
        )
        for uf, pc, audio, has_ext, has_sum, has_exp in rows
    ]

    # Count over the same filter. The audio LEFT join can't fan out (1:1), so
    # counting distinct files == counting rows; COUNT(uploaded_files.id) is exact.
    count_stmt = (
        _apply_filters(
            select(func.count(UploadedFile.id)).select_from(UploadedFile),
            status=status,
            query=query,
        )
        .where(UploadedFile.user_id == user_id)
    )
    if status is not None:
        # The status filter lives on ProcessedContent — join it for the count too.
        count_stmt = count_stmt.join(
            ProcessedContent,
            ProcessedContent.uploaded_file_id == UploadedFile.id,
        )
    total = db.scalar(count_stmt) or 0
    return items, total


def get_history_entry(
    db: Session, user_id: int, file_id: int
) -> HistoryAggregate | None:
    """The full aggregate for one file, scoped to its owner.

    Returns ``None`` when the file doesn't exist or isn't the caller's (→ ``404``).
    Same LEFT joins as the list, so an owned-but-still-processing file resolves.
    """
    stmt = _base_query().where(
        UploadedFile.id == file_id, UploadedFile.user_id == user_id
    )
    row = db.execute(stmt).first()
    if row is None:
        return None
    uf, pc, audio = row
    return HistoryAggregate(uf, pc, audio)
