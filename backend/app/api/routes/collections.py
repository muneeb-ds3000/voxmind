"""Collection (Subject Folder) CRUD and cross-document Copilot Q&A endpoints."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import select

from app.api.deps import CurrentUser, DbSession
from app.core.tiers import Tier, get_active_tier, has_llm
from app.crud import collection as collection_crud
from app.models.uploaded_file import UploadedFile
from app.schemas.collection import (
    BulkCollectionAssign,
    CollectionChatRequest,
    CollectionChatResponse,
    CollectionCreate,
    CollectionRead,
    CollectionUpdate,
)
from app.services import ai_queue, job_progress, study_intelligence
from app.services.models import registry
from app.services.models.errors import ModelUnavailableError

router = APIRouter(prefix="/collections", tags=["collections"])


def _not_found() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND, detail="Collection not found."
    )


@router.get("", response_model=list[CollectionRead], summary="List my subject folders")
def list_collections(current_user: CurrentUser, db: DbSession) -> list[CollectionRead]:
    rows = collection_crud.list_collections_with_counts(db, current_user.id)
    return [
        CollectionRead(
            id=col.id,
            name=col.name,
            color=col.color,
            description=col.description,
            file_count=cnt,
            created_at=col.created_at,
        )
        for col, cnt in rows
    ]


@router.post(
    "",
    response_model=CollectionRead,
    status_code=status.HTTP_201_CREATED,
    summary="Create a new subject folder",
)
def create_collection(
    payload: CollectionCreate,
    current_user: CurrentUser,
    db: DbSession,
) -> CollectionRead:
    clean_name = payload.name.strip()
    if not clean_name:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Folder name cannot be blank.",
        )
    if collection_crud.get_by_name_for_user(db, current_user.id, clean_name):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f'A folder named "{clean_name}" already exists.',
        )
    col = collection_crud.create_collection(
        db,
        user_id=current_user.id,
        name=clean_name,
        color=payload.color,
        description=payload.description,
    )
    return CollectionRead(
        id=col.id,
        name=col.name,
        color=col.color,
        description=col.description,
        file_count=0,
        created_at=col.created_at,
    )


@router.patch(
    "/{collection_id}",
    response_model=CollectionRead,
    summary="Rename or restyle a subject folder",
)
def update_collection(
    collection_id: int,
    payload: CollectionUpdate,
    current_user: CurrentUser,
    db: DbSession,
) -> CollectionRead:
    col = collection_crud.get_collection_for_user(db, current_user.id, collection_id)
    if col is None:
        raise _not_found()

    if payload.name is not None:
        clean_name = payload.name.strip()
        if not clean_name:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Folder name cannot be blank.",
            )
        existing = collection_crud.get_by_name_for_user(db, current_user.id, clean_name)
        if existing is not None and existing.id != col.id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f'A folder named "{clean_name}" already exists.',
            )

    fields_set = payload.model_fields_set
    col = collection_crud.update_collection(
        db,
        col,
        name=payload.name,
        color=payload.color,
        description=payload.description,
        clear_description="description" in fields_set and payload.description is None,
    )
    return CollectionRead(
        id=col.id,
        name=col.name,
        color=col.color,
        description=col.description,
        file_count=collection_crud.count_files_in_collection(db, col.id),
        created_at=col.created_at,
    )


@router.delete(
    "/{collection_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a subject folder (documents inside are kept unfiled)",
)
def delete_collection(
    collection_id: int,
    current_user: CurrentUser,
    db: DbSession,
) -> None:
    col = collection_crud.get_collection_for_user(db, current_user.id, collection_id)
    if col is None:
        raise _not_found()
    collection_crud.delete_collection(db, col)


@router.post(
    "/bulk-assign",
    summary="Assign multiple documents to a subject folder (or unfile when collection_id is null)",
)
def bulk_assign_collection(
    payload: BulkCollectionAssign,
    current_user: CurrentUser,
    db: DbSession,
) -> dict[str, int]:
    if payload.collection_id is not None:
        col = collection_crud.get_collection_for_user(
            db, current_user.id, payload.collection_id
        )
        if col is None:
            raise _not_found()

    files = (
        db.execute(
            select(UploadedFile).where(
                UploadedFile.user_id == current_user.id,
                UploadedFile.id.in_(payload.file_ids),
            )
        )
        .scalars()
        .all()
    )
    for uf in files:
        uf.collection_id = payload.collection_id
        db.add(uf)
    db.commit()
    return {"updated": len(files)}


@router.post(
    "/{collection_id}/chat",
    response_model=CollectionChatResponse,
    summary="Ask Copilot across every readable document inside a subject folder (Tier A/B)",
)
def chat_with_collection(
    collection_id: int,
    payload: CollectionChatRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> CollectionChatResponse:
    tier = get_active_tier().tier
    if not has_llm(tier):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=study_intelligence.STUDY_AI_UNAVAILABLE_MESSAGE,
        )

    col = collection_crud.get_collection_for_user(db, current_user.id, collection_id)
    if col is None:
        raise _not_found()

    files = collection_crud.list_collection_files(db, current_user.id, collection_id)
    docs_payload: list[dict] = []
    for uf in files:
        pc = uf.processed_content
        if pc is None:
            continue
        text = pc.extracted_text or pc.summary or pc.explanation or ""
        if not text.strip():
            continue
        docs_payload.append(
            {
                "file_id": uf.id,
                "filename": uf.original_filename,
                "text": text,
                "page_count": pc.page_count,
            }
        )

    if not docs_payload:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="No readable processed documents in this folder yet.",
        )

    fast_mode = registry.fast_mode_for_user(current_user)
    try:
        with (
            registry.fast_mode_scope(fast_mode),
            ai_queue.slot("llm", priority=0, label="Folder Copilot Q&A"),
        ):
            result = study_intelligence.answer_collection_question(
                collection_name=col.name,
                documents=docs_payload,
                question=payload.question,
                history=[m.model_dump() for m in payload.history],
                tier=tier,
                db=db,
                user_id=current_user.id,
            )
    except job_progress.JobCancelledError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc

    return CollectionChatResponse(**result)
