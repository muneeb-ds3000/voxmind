"""Persistent job checkpoint and cached dense RAG vector ORM models."""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import (
    DateTime,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class JobCheckpoint(Base):
    """Per-unit persistent checkpoint for resumable Summarize / Explain / Audio jobs."""

    __tablename__ = "job_checkpoints"
    __table_args__ = (
        UniqueConstraint(
            "processed_content_id",
            "job_type",
            "params_hash",
            "unit_index",
            name="uq_job_checkpoints_unit",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    processed_content_id: Mapped[int] = mapped_column(
        ForeignKey("processed_content.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    job_type: Mapped[str] = mapped_column(String(32), nullable=False)
    params_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    unit_index: Mapped[int] = mapped_column(Integer, nullable=False)
    payload_text: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=_utcnow,
        server_default=func.now(),
        nullable=False,
    )


class DocumentChunkVector(Base):
    """Cached float32 dense embedding vectors for MiniLM ONNX hybrid RAG & Tier D Q&A."""

    __tablename__ = "document_chunk_vectors"
    __table_args__ = (
        UniqueConstraint(
            "file_id",
            "chunk_index",
            "model_id",
            name="uq_doc_chunk_vectors_key",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    file_id: Mapped[int] = mapped_column(
        ForeignKey("uploaded_files.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    user_id: Mapped[int] = mapped_column(
        Integer, index=True, nullable=False, default=0, server_default="0"
    )
    chunk_index: Mapped[int] = mapped_column(Integer, nullable=False)
    model_id: Mapped[str] = mapped_column(String(64), nullable=False)
    dim: Mapped[int] = mapped_column(Integer, nullable=False)
    vector_blob: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=_utcnow,
        server_default=func.now(),
        nullable=False,
    )
