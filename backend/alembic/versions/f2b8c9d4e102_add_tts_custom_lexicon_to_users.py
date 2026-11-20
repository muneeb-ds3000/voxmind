"""add tts_custom_lexicon to users

Revision ID: f2b8c9d4e102
Revises: e1a9d4c2b801
Create Date: 2026-11-20 04:40:00.000000

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "f2b8c9d4e102"
down_revision: Union[str, None] = "e1a9d4c2b801"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    cols = {c["name"] for c in insp.get_columns("users")}
    if "tts_custom_lexicon" not in cols:
        with op.batch_alter_table("users", schema=None) as batch_op:
            batch_op.add_column(
                sa.Column("tts_custom_lexicon", sa.Text(), nullable=True)
            )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    cols = {c["name"] for c in insp.get_columns("users")}
    if "tts_custom_lexicon" in cols:
        with op.batch_alter_table("users", schema=None) as batch_op:
            batch_op.drop_column("tts_custom_lexicon")
