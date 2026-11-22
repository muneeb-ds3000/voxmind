"""add recovery_key_hash to users

Revision ID: a7c3e9f1b204
Revises: f2b8c9d4e102
Create Date: 2026-11-22 09:05:00.000000

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "a7c3e9f1b204"
down_revision: Union[str, None] = "f2b8c9d4e102"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    cols = {c["name"] for c in insp.get_columns("users")}
    if "recovery_key_hash" not in cols:
        with op.batch_alter_table("users", schema=None) as batch_op:
            batch_op.add_column(
                sa.Column("recovery_key_hash", sa.String(length=255), nullable=True)
            )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    cols = {c["name"] for c in insp.get_columns("users")}
    if "recovery_key_hash" in cols:
        with op.batch_alter_table("users", schema=None) as batch_op:
            batch_op.drop_column("recovery_key_hash")
