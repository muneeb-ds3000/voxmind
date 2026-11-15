"""add document collections table and uploaded_files.collection_id

Revision ID: e1a9d4c2b801
Revises: c9e4b2a75d13
Create Date: 2026-11-15 23:50:00.000000

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "e1a9d4c2b801"
down_revision: Union[str, None] = "c9e4b2a75d13"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("collections"):
        op.create_table(
            "collections",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column(
                "user_id",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("name", sa.String(length=120), nullable=False),
            sa.Column(
                "color",
                sa.String(length=32),
                nullable=False,
                server_default="#4F46E5",
            ),
            sa.Column("description", sa.String(length=500), nullable=True),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.func.now(),
            ),
        )
        op.create_index("ix_collections_user_id", "collections", ["user_id"])

    cols = {c["name"] for c in insp.get_columns("uploaded_files")}
    if "collection_id" not in cols:
        with op.batch_alter_table("uploaded_files", schema=None) as batch_op:
            batch_op.add_column(
                sa.Column("collection_id", sa.Integer(), nullable=True)
            )
            batch_op.create_foreign_key(
                "fk_uploaded_files_collection_id_collections",
                "collections",
                ["collection_id"],
                ["id"],
                ondelete="SET NULL",
            )
            batch_op.create_index("ix_uploaded_files_collection_id", ["collection_id"])


def downgrade() -> None:
    with op.batch_alter_table("uploaded_files", schema=None) as batch_op:
        batch_op.drop_index("ix_uploaded_files_collection_id")
        batch_op.drop_constraint(
            "fk_uploaded_files_collection_id_collections", type_="foreignkey"
        )
        batch_op.drop_column("collection_id")

    op.drop_index("ix_collections_user_id", table_name="collections")
    op.drop_table("collections")
