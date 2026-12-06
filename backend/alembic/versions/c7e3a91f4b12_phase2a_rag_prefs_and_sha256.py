"""phase2a rag fts5 user prefs and file content sha256

Revision ID: c7e3a91f4b12
Revises: b4d9e2c1a805
Create Date: 2026-12-07 01:00:00.000000

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "c7e3a91f4b12"
down_revision: Union[str, None] = "b4d9e2c1a805"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    uploaded_cols = {c["name"] for c in insp.get_columns("uploaded_files")}
    if "content_sha256" not in uploaded_cols:
        op.add_column(
            "uploaded_files",
            sa.Column("content_sha256", sa.String(length=64), nullable=True),
        )
    uploaded_indexes = {ix["name"] for ix in insp.get_indexes("uploaded_files")}
    if "ix_uploaded_files_user_sha256" not in uploaded_indexes:
        op.create_index(
            "ix_uploaded_files_user_sha256",
            "uploaded_files",
            ["user_id", "content_sha256"],
            unique=False,
        )

    user_cols = {c["name"] for c in insp.get_columns("users")}
    if "tts_code_narration_mode" not in user_cols:
        op.add_column(
            "users",
            sa.Column(
                "tts_code_narration_mode",
                sa.String(length=16),
                nullable=False,
                server_default="ai",
            ),
        )
    if "ai_fast_mode" not in user_cols:
        op.add_column(
            "users",
            sa.Column(
                "ai_fast_mode",
                sa.Boolean(),
                nullable=False,
                server_default=sa.false(),
            ),
        )

    if bind.dialect.name == "sqlite":
        op.execute(
            """
            CREATE VIRTUAL TABLE IF NOT EXISTS document_chunks_fts USING fts5(
                file_id UNINDEXED,
                user_id UNINDEXED,
                chunk_index UNINDEXED,
                page_hint UNINDEXED,
                heading,
                content,
                tokenize = 'unicode61 remove_diacritics 2'
            )
            """
        )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    if bind.dialect.name == "sqlite":
        op.execute("DROP TABLE IF EXISTS document_chunks_fts")

    uploaded_indexes = {ix["name"] for ix in insp.get_indexes("uploaded_files")}
    if "ix_uploaded_files_user_sha256" in uploaded_indexes:
        op.drop_index("ix_uploaded_files_user_sha256", table_name="uploaded_files")

    uploaded_cols = {c["name"] for c in insp.get_columns("uploaded_files")}
    if "content_sha256" in uploaded_cols:
        with op.batch_alter_table("uploaded_files") as batch_op:
            batch_op.drop_column("content_sha256")

    user_cols = {c["name"] for c in insp.get_columns("users")}
    drop_user_cols = [
        c for c in ("ai_fast_mode", "tts_code_narration_mode") if c in user_cols
    ]
    if drop_user_cols:
        with op.batch_alter_table("users") as batch_op:
            for col in drop_user_cols:
                batch_op.drop_column(col)
