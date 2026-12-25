"""add tts_narration_style preference to users

Revision ID: f5c8a1b9e204
Revises: e4a9c2d7f108
Create Date: 2026-12-25 20:25:00.000000
"""

from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f5c8a1b9e204"
down_revision: Union[str, Sequence[str], None] = "e4a9c2d7f108"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("users") as batch_op:
        batch_op.add_column(
            sa.Column(
                "tts_narration_style",
                sa.String(length=16),
                nullable=False,
                server_default="auto",
            )
        )


def downgrade() -> None:
    with op.batch_alter_table("users") as batch_op:
        batch_op.drop_column("tts_narration_style")
