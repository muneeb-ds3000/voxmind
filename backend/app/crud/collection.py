"""CRUD operations for Document Collections (strictly scoped by ``user_id``)."""

from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.models.collection import DocumentCollection
from app.models.uploaded_file import UploadedFile


def list_collections_with_counts(
    db: Session, user_id: int
) -> list[tuple[DocumentCollection, int]]:
    """Return all collections owned by ``user_id`` paired with their document count."""
    stmt = (
        select(DocumentCollection, func.count(UploadedFile.id))
        .outerjoin(UploadedFile, UploadedFile.collection_id == DocumentCollection.id)
        .where(DocumentCollection.user_id == user_id)
        .group_by(DocumentCollection.id)
        .order_by(DocumentCollection.name.asc(), DocumentCollection.id.asc())
    )
    return [(col, int(cnt)) for col, cnt in db.execute(stmt).all()]


def get_collection_for_user(
    db: Session, user_id: int, collection_id: int
) -> DocumentCollection | None:
    stmt = select(DocumentCollection).where(
        DocumentCollection.id == collection_id,
        DocumentCollection.user_id == user_id,
    )
    return db.execute(stmt).scalar_one_or_none()


def get_by_name_for_user(
    db: Session, user_id: int, name: str
) -> DocumentCollection | None:
    target = name.strip().lower()
    stmt = select(DocumentCollection).where(
        DocumentCollection.user_id == user_id,
        func.lower(DocumentCollection.name) == target,
    )
    return db.execute(stmt).scalar_one_or_none()


def create_collection(
    db: Session,
    *,
    user_id: int,
    name: str,
    color: str = "#4F46E5",
    description: str | None = None,
) -> DocumentCollection:
    col = DocumentCollection(
        user_id=user_id,
        name=name.strip(),
        color=(color or "#4F46E5").strip()[:32],
        description=description.strip() if description and description.strip() else None,
    )
    db.add(col)
    db.commit()
    db.refresh(col)
    return col


def update_collection(
    db: Session,
    col: DocumentCollection,
    *,
    name: str | None = None,
    color: str | None = None,
    description: str | None = None,
    clear_description: bool = False,
) -> DocumentCollection:
    if name is not None:
        col.name = name.strip()
    if color is not None:
        col.color = color.strip()[:32] or "#4F46E5"
    if clear_description:
        col.description = None
    elif description is not None:
        col.description = description.strip() or None
    db.add(col)
    db.commit()
    db.refresh(col)
    return col


def count_files_in_collection(db: Session, collection_id: int) -> int:
    stmt = select(func.count(UploadedFile.id)).where(
        UploadedFile.collection_id == collection_id
    )
    return int(db.execute(stmt).scalar_one() or 0)


def delete_collection(db: Session, col: DocumentCollection) -> None:
    """Detach files explicitly (SQLite-safe) and remove the collection."""
    files = (
        db.execute(
            select(UploadedFile).where(
                UploadedFile.user_id == col.user_id,
                UploadedFile.collection_id == col.id,
            )
        )
        .scalars()
        .all()
    )
    for uf in files:
        uf.collection_id = None
        db.add(uf)
    db.delete(col)
    db.commit()


def list_collection_files(
    db: Session, user_id: int, collection_id: int
) -> list[UploadedFile]:
    stmt = (
        select(UploadedFile)
        .where(
            UploadedFile.user_id == user_id,
            UploadedFile.collection_id == collection_id,
        )
        .options(selectinload(UploadedFile.processed_content))
        .order_by(UploadedFile.created_at.desc(), UploadedFile.id.desc())
    )
    return list(db.execute(stmt).scalars().all())
