"""History endpoints for the History Management module (§10.2 ``HistoryManager``).

Exposes the ``UserHistory`` aggregate (§10.1) as a reverse-chronological, paginated
list plus a full single-entry view (FR-19 / FR-20). Both routes require
``CurrentUser`` and are owner-scoped: another user's ``file_id`` returns ``404`` —
never ``403`` — so existence isn't leaked (SRS 2.4.6 / 2.4.7).

Read-only by design — history is a view over data the upstream modules already
persisted, so there is no history *write*. **Deletion reuses**
``DELETE /api/files/{id}`` (extended to also cascade ``GeneratedAudio`` + its
on-disk audio), so there is no history-delete endpoint here.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, status

from app.api.deps import CurrentUser, DbSession
from app.core.config import settings
from app.crud import history as history_crud
from app.models.enums import ProcessingStatus
from app.schemas.history import HistoryDetail, HistoryEntry, HistoryList

router = APIRouter(prefix="/history", tags=["history"])


@router.get(
    "",
    response_model=HistoryList,
    summary="My processing history (reverse-chronological, paginated)",
)
def list_history(
    current_user: CurrentUser,
    db: DbSession,
    limit: Annotated[int, Query(ge=1, description="Page size (capped at the max).")] = (
        settings.HISTORY_DEFAULT_PAGE_SIZE
    ),
    offset: Annotated[int, Query(ge=0, description="Rows to skip.")] = 0,
    status_filter: Annotated[
        ProcessingStatus | None,
        Query(alias="status", description="Optional: only files in this status."),
    ] = None,
    q: Annotated[
        str | None, Query(description="Optional: filename substring search.")
    ] = None,
) -> HistoryList:
    """The current user's history, most-recent first (FR-19/FR-20).

    ``limit`` is **capped** at ``HISTORY_MAX_PAGE_SIZE`` (a larger request is
    clamped, not rejected). ``total`` is the full count for the applied filter,
    so the client can page through it.
    """
    effective_limit = min(limit, settings.HISTORY_MAX_PAGE_SIZE)
    items, total = history_crud.get_user_history(
        db,
        current_user.id,
        limit=effective_limit,
        offset=offset,
        status=status_filter,
        query=q,
    )
    return HistoryList(
        items=[HistoryEntry.from_aggregate(agg) for agg in items],
        total=total,
        limit=effective_limit,
        offset=offset,
    )


@router.get(
    "/{file_id}",
    response_model=HistoryDetail,
    summary="Full aggregate for one history entry",
)
def get_history_detail(
    file_id: int, current_user: CurrentUser, db: DbSession
) -> HistoryDetail:
    """Filename, timestamps, status, extracted text, summary, explanation, and
    audio info for one file. ``404`` if it isn't the caller's."""
    agg = history_crud.get_history_entry(db, current_user.id, file_id)
    if agg is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="History entry not found."
        )
    return HistoryDetail.from_aggregate(agg)
