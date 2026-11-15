"""Document Collection (Subject Folder) ORM model."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import TYPE_CHECKING

from sqlalchemy import DateTime, ForeignKey, String, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base

if TYPE_CHECKING:
    from app.models.uploaded_file import UploadedFile


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class DocumentCollection(Base):
    """A user-created subject folder for organizing documents and collection Q&A."""

    __tablename__ = "collections"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    color: Mapped[str] = mapped_column(
        String(32), nullable=False, default="#4F46E5", server_default="#4F46E5"
    )
    description: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=_utcnow,
        server_default=func.now(),
        nullable=False,
    )

    files: Mapped[list["UploadedFile"]] = relationship(
        "UploadedFile", back_populates="collection"
    )
