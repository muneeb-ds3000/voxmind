"""add job_checkpoints, document_chunk_vectors, and users.tts_engine_mode

Revision ID: e4a9c2d7f108
Revises: d2f8b4a1c903
Create Date: 2026-12-14 03:45:00.000000

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "e4a9c2d7f108"
down_revision: Union[str, None] = "d2f8b4a1c903"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    if "job_checkpoints" not in tables:
        op.create_table(
            "job_checkpoints",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column(
                "processed_content_id",
                sa.Integer(),
                sa.ForeignKey("processed_content.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("job_type", sa.String(length=32), nullable=False),
            sa.Column("params_hash", sa.String(length=64), nullable=False),
            sa.Column("unit_index", sa.Integer(), nullable=False),
            sa.Column("payload_text", sa.Text(), nullable=False),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                server_default=sa.func.now(),
                nullable=False,
            ),
            sa.UniqueConstraint(
                "processed_content_id",
                "job_type",
                "params_hash",
                "unit_index",
                name="uq_job_checkpoints_unit",
            ),
        )
        op.create_index(
            "ix_job_checkpoints_processed_content_id",
            "job_checkpoints",
            ["processed_content_id"],
        )

    if "document_chunk_vectors" not in tables:
        op.create_table(
            "document_chunk_vectors",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column(
                "file_id",
                sa.Integer(),
                sa.ForeignKey("uploaded_files.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("user_id", sa.Integer(), nullable=False),
            sa.Column("chunk_index", sa.Integer(), nullable=False),
            sa.Column("model_id", sa.String(length=64), nullable=False),
            sa.Column("dim", sa.Integer(), nullable=False),
            sa.Column("vector_blob", sa.LargeBinary(), nullable=False),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                server_default=sa.func.now(),
                nullable=False,
            ),
            sa.UniqueConstraint(
                "file_id",
                "chunk_index",
                "model_id",
                name="uq_doc_chunk_vectors_key",
            ),
        )
        op.create_index(
            "ix_document_chunk_vectors_file_id",
            "document_chunk_vectors",
            ["file_id"],
        )
        op.create_index(
            "ix_document_chunk_vectors_user_id",
            "document_chunk_vectors",
            ["user_id"],
        )

    user_cols = {c["name"] for c in insp.get_columns("users")}
    if "tts_engine_mode" not in user_cols:
        with op.batch_alter_table("users") as batch_op:
            batch_op.add_column(
                sa.Column(
                    "tts_engine_mode",
                    sa.String(length=24),
                    nullable=False,
                    server_default="kokoro",
                )
            )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())
    if "document_chunk_vectors" in tables:
        op.drop_table("document_chunk_vectors")
    if "job_checkpoints" in tables:
        op.drop_table("job_checkpoints")
    user_cols = {c["name"] for c in insp.get_columns("users")}
    if "tts_engine_mode" in user_cols:
        with op.batch_alter_table("users") as batch_op:
            batch_op.drop_column("tts_engine_mode")
