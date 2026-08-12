"""add tts_skip_redundant_headings preference to users

Revision ID: b8d3a1f47c02
Revises: dbaa07313131
Create Date: 2026-08-11 16:20:00.000000

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'b8d3a1f47c02'
down_revision: Union[str, None] = 'dbaa07313131'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # NOT NULL with a server default, so existing accounts get the new
    # behaviour rather than a NULL that every read would have to interpret.
    with op.batch_alter_table('users', schema=None) as batch_op:
        batch_op.add_column(
            sa.Column(
                'tts_skip_redundant_headings',
                sa.Boolean(),
                nullable=False,
                server_default=sa.true(),
            )
        )


def downgrade() -> None:
    with op.batch_alter_table('users', schema=None) as batch_op:
        batch_op.drop_column('tts_skip_redundant_headings')
