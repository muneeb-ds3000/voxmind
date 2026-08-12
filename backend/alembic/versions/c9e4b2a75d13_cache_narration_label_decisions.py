"""cache narration label decisions on processed_content

Revision ID: c9e4b2a75d13
Revises: b8d3a1f47c02
Create Date: 2026-08-11 18:05:00.000000

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'c9e4b2a75d13'
down_revision: Union[str, None] = 'b8d3a1f47c02'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Nullable: an absent entry means "not decided yet", which is exactly the
    # state every existing row is in. It fills itself on the next narration.
    with op.batch_alter_table('processed_content', schema=None) as batch_op:
        batch_op.add_column(sa.Column('narration_labels', sa.Text(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table('processed_content', schema=None) as batch_op:
        batch_op.drop_column('narration_labels')
