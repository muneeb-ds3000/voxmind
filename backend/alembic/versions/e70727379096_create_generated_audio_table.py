"""create generated_audio table

Audio Generation module (brief / Impl. Ref. §10.1): the last remaining core ERD
entity — ``ProcessedContent -> GeneratedAudio`` one-to-one (path + duration). The
one-to-one is enforced by a UNIQUE FK to ``processed_content``. ``output_mode``,
``audio_format`` and ``engine`` are additive implementation columns (same pattern
as elsewhere); the official ERD is not altered.

The Enum renders as a native ENUM on Postgres and a VARCHAR + CHECK on SQLite,
keeping the schema Postgres-portable. Its labels are the lowercase enum *values*
("full_text", ...), matching the API contract and the model's ``values_callable``.

Revision ID: e70727379096
Revises: fb61caaff604
Create Date: 2026-07-13 07:00:46.303954

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "e70727379096"
down_revision: Union[str, None] = "fb61caaff604"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Enum value set kept self-contained in the migration (not imported from app
# code) so the migration stays stable even if the application enum evolves. The
# labels are the lowercase values (name != value for this enum).
_OUTPUT_MODE = sa.Enum(
    "full_text", "summarize", "explain",
    name="outputmode",
)


def upgrade() -> None:
    op.create_table(
        "generated_audio",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("processed_content_id", sa.Integer(), nullable=False),
        sa.Column("output_mode", _OUTPUT_MODE, nullable=False),
        sa.Column("file_path", sa.String(length=512), nullable=False),
        sa.Column("duration_seconds", sa.Float(), nullable=False),
        sa.Column(
            "audio_format",
            sa.String(length=10),
            server_default="wav",
            nullable=False,
        ),
        sa.Column("engine", sa.String(length=50), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["processed_content_id"], ["processed_content.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("processed_content_id"),
    )


def downgrade() -> None:
    op.drop_table("generated_audio")
    # Drop the enum type where the backend materializes one (e.g. Postgres);
    # a no-op on SQLite, which stores the enum as a VARCHAR + CHECK.
    _OUTPUT_MODE.drop(op.get_bind(), checkfirst=True)
