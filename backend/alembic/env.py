"""Alembic migration environment.

Reads ``DATABASE_URL`` from the application's settings (so the same .env drives
both the app and migrations) and uses the app's ``Base.metadata`` as the
autogenerate target. ``render_as_batch`` is enabled on SQLite so future
ALTER-style migrations work despite SQLite's limited ALTER support.

Run from the ``backend/`` directory, e.g.:
    alembic revision --autogenerate -m "create users table"
    alembic upgrade head
"""

from __future__ import annotations

from logging.config import fileConfig

from sqlalchemy import engine_from_config, pool

from alembic import context

# Import app config + metadata. ``app.models`` is imported for its side effect
# of registering every table on Base.metadata.
from app.core.config import settings
from app.db.base import Base
import app.models  # noqa: F401

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

# Inject the runtime database URL (programmatic desktop bootstrap takes precedence over cached settings).
config.set_main_option(
    "sqlalchemy.url",
    config.attributes.get("sqlalchemy_url") or settings.DATABASE_URL,
)

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode (emit SQL without a DB connection)."""
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        compare_type=True,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    """Run migrations in 'online' mode (with a live DB connection)."""
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    with connectable.connect() as connection:
        is_sqlite = connection.dialect.name == "sqlite"
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            compare_type=True,
            render_as_batch=is_sqlite,
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
