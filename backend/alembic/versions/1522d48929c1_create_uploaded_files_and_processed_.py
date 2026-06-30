"""create uploaded_files and processed_content tables

Document Input module (Impl. Ref. §10.1): the ``UploadedFile`` (User -> file,
one-to-many) and its one-to-one ``ProcessedContent``. Enum columns render as a
native ENUM on Postgres and a VARCHAR + CHECK on SQLite, keeping the schema
Postgres-portable. ``summary``/``explanation`` are created now but left NULL —
the Text Understanding module fills them later with no further migration.

Revision ID: 1522d48929c1
Revises: 7bc5d2393ba2
Create Date: 2026-06-30 17:11:19

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "1522d48929c1"
down_revision: Union[str, None] = "7bc5d2393ba2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Enum value sets kept self-contained in the migration (not imported from app
# code) so the migration stays stable even if the application enums evolve.
_FILE_TYPE = sa.Enum(
    "PDF", "DOCX", "TXT", "EPUB", "PPTX", "DOC", "PPT", "RTF", "MARKDOWN",
    "JPG", "PNG", "TIFF", "HEIC", "WEBP",
    name="filetype",
)
_FILE_CATEGORY = sa.Enum(
    "DOCUMENT", "IMAGE", "SCANNED_PDF",
    name="filecategory",
)
_PROCESSING_STATUS = sa.Enum(
    "UPLOADED", "EXTRACTING", "EXTRACTED", "PENDING_OCR",
    "SUMMARIZING", "GENERATING_AUDIO", "COMPLETED", "FAILED",
    name="processingstatus",
)


def upgrade() -> None:
    op.create_table(
        "uploaded_files",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("original_filename", sa.String(length=255), nullable=False),
        sa.Column("stored_path", sa.String(length=512), nullable=False),
        sa.Column("file_type", _FILE_TYPE, nullable=False),
        sa.Column("category", _FILE_CATEGORY, nullable=False),
        sa.Column("mime_type", sa.String(length=100), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    with op.batch_alter_table("uploaded_files", schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f("ix_uploaded_files_user_id"), ["user_id"], unique=False
        )

    op.create_table(
        "processed_content",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("uploaded_file_id", sa.Integer(), nullable=False),
        sa.Column(
            "status", _PROCESSING_STATUS, server_default="UPLOADED", nullable=False
        ),
        sa.Column("extracted_text", sa.Text(), nullable=True),
        sa.Column("summary", sa.Text(), nullable=True),
        sa.Column("explanation", sa.Text(), nullable=True),
        sa.Column(
            "embedded_image_count",
            sa.Integer(),
            server_default="0",
            nullable=False,
        ),
        sa.Column("error_message", sa.String(length=1000), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["uploaded_file_id"], ["uploaded_files.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("uploaded_file_id"),
    )


def downgrade() -> None:
    op.drop_table("processed_content")
    with op.batch_alter_table("uploaded_files", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_uploaded_files_user_id"))
    op.drop_table("uploaded_files")
