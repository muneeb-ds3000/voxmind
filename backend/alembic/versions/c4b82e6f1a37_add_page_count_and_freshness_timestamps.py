"""add page_count and freshness timestamps to processed_content

Four additive, nullable columns on ``processed_content``:

* ``page_count`` — recorded during extraction (PDF) or from the rasterized page
  total (scanned PDF). NULL for formats with no page model, so the UI omits a
  page figure rather than inventing one.
* ``image_analysis_completed_at`` / ``summary_generated_at`` /
  ``explanation_generated_at`` — the image pass rewrites ``extracted_text``, so
  an output generated before it describes text the user is no longer looking at.
  A single ``updated_at`` cannot express that (every write bumps it), so each
  event gets its own stamp and staleness becomes an exact comparison.

All nullable: existing rows have no recorded history for these events, and
guessing a value would be worse than admitting we don't know.

Revision ID: c4b82e6f1a37
Revises: a3f17c9b2d84
Create Date: 2026-07-24 12:41:07.229184

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'c4b82e6f1a37'
down_revision: Union[str, None] = 'a3f17c9b2d84'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("processed_content", schema=None) as batch_op:
        batch_op.add_column(sa.Column("page_count", sa.Integer(), nullable=True))
        batch_op.add_column(
            sa.Column(
                "image_analysis_completed_at",
                sa.DateTime(timezone=True),
                nullable=True,
            )
        )
        batch_op.add_column(
            sa.Column(
                "summary_generated_at", sa.DateTime(timezone=True), nullable=True
            )
        )
        batch_op.add_column(
            sa.Column(
                "explanation_generated_at",
                sa.DateTime(timezone=True),
                nullable=True,
            )
        )


def downgrade() -> None:
    with op.batch_alter_table("processed_content", schema=None) as batch_op:
        batch_op.drop_column("explanation_generated_at")
        batch_op.drop_column("summary_generated_at")
        batch_op.drop_column("image_analysis_completed_at")
        batch_op.drop_column("page_count")
