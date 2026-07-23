"""add OTP email verification and contact messages

Frontend brief §12.1 / §12.2 (Impl. Ref. §5.9 / §5.10). Three additive changes:

* ``users.is_verified`` / ``users.verified_at`` — the supervisor-mandated email
  verification. Existing rows are backfilled to **verified**: they registered
  under the previous 100%-offline rule, and locking them out of their own data
  because a later requirement arrived would be wrong.
* ``otp_codes`` — one row per issued code, storing only a keyed HMAC.
* ``contact_messages`` — public Contact page submissions, stored locally.

The Enum renders as a native ENUM on Postgres and a VARCHAR + CHECK on SQLite,
keeping the schema Postgres-portable; batch mode is used so SQLite can ALTER.

Revision ID: a3f17c9b2d84
Revises: e70727379096
Create Date: 2026-07-24 11:02:15.884301

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'a3f17c9b2d84'
down_revision: Union[str, None] = 'e70727379096'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Enum value set kept self-contained in the migration (not imported from app
# code) so the migration stays stable even if the application enum evolves.
_OTP_PURPOSE = sa.Enum(
    "SIGNUP_VERIFY", "PASSWORD_RESET", "PASSWORD_CHANGE",
    name="otppurpose",
)


def upgrade() -> None:
    with op.batch_alter_table("users", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column(
                "is_verified",
                sa.Boolean(),
                server_default=sa.false(),
                nullable=False,
            )
        )
        batch_op.add_column(
            sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True)
        )

    # Accounts that predate this requirement keep working (see module docstring).
    op.execute(
        "UPDATE users SET is_verified = true, verified_at = CURRENT_TIMESTAMP"
    )

    op.create_table(
        "otp_codes",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("purpose", _OTP_PURPOSE, nullable=False),
        sa.Column("code_hash", sa.String(length=128), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer(), server_default="0", nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_otp_codes_email"), "otp_codes", ["email"])

    op.create_table(
        "contact_messages",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("subject", sa.String(length=120), nullable=True),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
    )


def downgrade() -> None:
    op.drop_table("contact_messages")
    op.drop_index(op.f("ix_otp_codes_email"), table_name="otp_codes")
    op.drop_table("otp_codes")
    with op.batch_alter_table("users", schema=None) as batch_op:
        batch_op.drop_column("verified_at")
        batch_op.drop_column("is_verified")
    # Drop the enum type where the backend materializes one (e.g. Postgres);
    # a no-op on SQLite, which stores the enum as a VARCHAR + CHECK.
    _OTP_PURPOSE.drop(op.get_bind(), checkfirst=True)
