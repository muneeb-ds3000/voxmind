"""add extraction_method and embedded_images_described to processed_content

Image Understanding module (brief / Impl. Ref. §8): two additive implementation
columns on ``processed_content`` — the same pattern used elsewhere; the ERD
documentation is not altered. ``extraction_method`` records how ``extracted_text``
was produced (OCR / IMAGE_DESCRIPTION / NONE / DOCUMENT_PARSE) and is nullable
(NULL on existing rows). ``embedded_images_described`` is the idempotency guard
for the embedded-image description pass, defaulting to false for existing rows.

The Enum renders as a native ENUM on Postgres and a VARCHAR + CHECK on SQLite,
keeping the schema Postgres-portable; batch mode is used so SQLite can ALTER.

Revision ID: fb61caaff604
Revises: 1522d48929c1
Create Date: 2026-07-01 17:13:48.607922

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'fb61caaff604'
down_revision: Union[str, None] = '1522d48929c1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Enum value set kept self-contained in the migration (not imported from app
# code) so the migration stays stable even if the application enum evolves.
_EXTRACTION_METHOD = sa.Enum(
    "DOCUMENT_PARSE", "OCR", "IMAGE_DESCRIPTION", "NONE",
    name="extractionmethod",
)


def upgrade() -> None:
    with op.batch_alter_table("processed_content", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("extraction_method", _EXTRACTION_METHOD, nullable=True)
        )
        batch_op.add_column(
            sa.Column(
                "embedded_images_described",
                sa.Boolean(),
                server_default=sa.false(),
                nullable=False,
            )
        )


def downgrade() -> None:
    with op.batch_alter_table("processed_content", schema=None) as batch_op:
        batch_op.drop_column("embedded_images_described")
        batch_op.drop_column("extraction_method")
    # Drop the enum type where the backend materializes one (e.g. Postgres);
    # a no-op on SQLite, which stores the enum as a VARCHAR + CHECK.
    _EXTRACTION_METHOD.drop(op.get_bind(), checkfirst=True)
