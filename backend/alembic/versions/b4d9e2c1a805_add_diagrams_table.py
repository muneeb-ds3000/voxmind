"""add diagrams table

Revision ID: b4d9e2c1a805
Revises: a7c3e9f1b204
Create Date: 2026-12-02 18:10:00.000000

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "b4d9e2c1a805"
down_revision: Union[str, None] = "a7c3e9f1b204"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("diagrams"):
        op.create_table(
            "diagrams",
            sa.Column("id", sa.Integer(), nullable=False),
            sa.Column("user_id", sa.Integer(), nullable=False),
            sa.Column("file_id", sa.Integer(), nullable=True),
            sa.Column("title", sa.String(length=160), nullable=False),
            sa.Column("diagram_type", sa.String(length=40), nullable=False),
            sa.Column("node_count", sa.Integer(), server_default="0", nullable=False),
            sa.Column("edge_count", sa.Integer(), server_default="0", nullable=False),
            sa.Column("state_json", sa.Text(), nullable=False),
            sa.Column("ai_generated", sa.Boolean(), server_default=sa.false(), nullable=False),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                server_default=sa.text("(CURRENT_TIMESTAMP)"),
                nullable=False,
            ),
            sa.Column(
                "updated_at",
                sa.DateTime(timezone=True),
                server_default=sa.text("(CURRENT_TIMESTAMP)"),
                nullable=False,
            ),
            sa.ForeignKeyConstraint(["file_id"], ["uploaded_files.id"], ondelete="SET NULL"),
            sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index("ix_diagrams_user_id", "diagrams", ["user_id"], unique=False)
        op.create_index("ix_diagrams_file_id", "diagrams", ["file_id"], unique=False)


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if insp.has_table("diagrams"):
        op.drop_index("ix_diagrams_file_id", table_name="diagrams")
        op.drop_index("ix_diagrams_user_id", table_name="diagrams")
        op.drop_table("diagrams")
