"""UploadedFile ORM model — table ``uploaded_files``.

One row per file an authenticated user uploads (the ``User -> UploadedFile``
one-to-many from the ERD, Impl. Ref. §10.1). Holds only metadata and the
private on-disk location; the extracted text and processing status live on the
one-to-one ``ProcessedContent`` row.

Column types are deliberately generic (Enum/String/Integer/DateTime) so the
same model runs on Postgres unchanged.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import TYPE_CHECKING

from sqlalchemy import DateTime, Enum, ForeignKey, Index, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base
from app.models.enums import FileCategory, FileType

if TYPE_CHECKING:  # pragma: no cover - typing only
    from app.models.processed_content import ProcessedContent
    from app.models.user import User


def _utcnow() -> datetime:
    """Timezone-aware UTC now (portable Python-side default)."""
    return datetime.now(timezone.utc)


class UploadedFile(Base):
    __tablename__ = "uploaded_files"
    __table_args__ = (
        Index("ix_uploaded_files_user_sha256", "user_id", "content_sha256"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)

    # Owner. Indexed + not null; every read/delete is scoped to this so a user
    # can only ever see their own files (SRS 2.4.7).
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    collection_id: Mapped[int | None] = mapped_column(
        ForeignKey("collections.id", ondelete="SET NULL"),
        index=True,
        nullable=True,
    )

    original_filename: Mapped[str] = mapped_column(String(255), nullable=False)

    # Path RELATIVE to settings.STORAGE_DIR (never an absolute path, never a
    # public URL). Resolved to bytes only through authenticated endpoints.
    stored_path: Mapped[str] = mapped_column(String(512), nullable=False)

    file_type: Mapped[FileType] = mapped_column(
        Enum(FileType, name="filetype"), nullable=False
    )
    category: Mapped[FileCategory] = mapped_column(
        Enum(FileCategory, name="filecategory"), nullable=False
    )

    mime_type: Mapped[str] = mapped_column(String(100), nullable=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    content_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        server_default=func.now(),
    )

    # --- relationships ---
    # Forward-only to User (the ERD's User -> UploadedFile one-to-many). We do
    # NOT add a reverse ``User.uploaded_files`` because the auth User model is a
    # finalized file we must not modify; listing a user's files is done by
    # querying ``user_id`` directly in crud, so no back-reference is needed.
    user: Mapped["User"] = relationship("User")
    collection: Mapped["DocumentCollection | None"] = relationship(
        "DocumentCollection", back_populates="files"
    )
    # ORM-level cascade (not passive): SQLite leaves FK enforcement off by
    # default, so we let SQLAlchemy delete the child ProcessedContent itself
    # when the file is deleted — works the same on SQLite and Postgres.
    processed_content: Mapped["ProcessedContent | None"] = relationship(
        back_populates="uploaded_file",
        uselist=False,
        cascade="all, delete-orphan",
    )

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return (
            f"<UploadedFile id={self.id} user_id={self.user_id} "
            f"type={self.file_type} name={self.original_filename!r}>"
        )
