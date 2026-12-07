"""add ai_fast_mode_tier column to users

Revision ID: d2f8b4a1c903
Revises: c7e3a91f4b12
Create Date: 2026-12-08 02:25:00.000000

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "d2f8b4a1c903"
down_revision: Union[str, None] = "c7e3a91f4b12"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    user_cols = {c["name"] for c in insp.get_columns("users")}
    if "ai_fast_mode_tier" not in user_cols:
        with op.batch_alter_table("users") as batch_op:
            batch_op.add_column(
                sa.Column("ai_fast_mode_tier", sa.String(length=8), nullable=True)
            )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    user_cols = {c["name"] for c in insp.get_columns("users")}
    if "ai_fast_mode_tier" in user_cols:
        with op.batch_alter_table("users") as batch_op:
            batch_op.drop_column("ai_fast_mode_tier")
