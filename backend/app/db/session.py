"""Database engine and session factory.

Kept Postgres-portable: the only SQLite-specific bits are the
``check_same_thread`` connect arg and the foreign-key pragma below, both applied
only to SQLite. Point ``DATABASE_URL`` at Postgres and this module works
unchanged.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Generator

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import settings


@event.listens_for(Engine, "connect")
def _enforce_sqlite_foreign_keys(dbapi_connection, _connection_record) -> None:
    """Turn on SQLite's foreign-key enforcement for every connection.

    SQLite accepts ``ON DELETE CASCADE`` in a schema and then ignores it: the
    pragma defaults to OFF and is per-connection, not per-database. Every
    ``ondelete="CASCADE"`` in the models was therefore decorative.

    That was not theoretical. Deleting a file removed its ProcessedContent and
    GeneratedAudio — those have ORM-level cascades that delete children
    explicitly — but left every RefinementTurn behind, because that table relied
    on the database cascade alone. The orphans then became a correctness problem
    rather than mere clutter: ``processed_content.id`` is a plain INTEGER
    PRIMARY KEY with no AUTOINCREMENT, so SQLite reuses ids, and a newly
    uploaded document could inherit a deleted document's refinement
    conversation.

    Registered against the Engine class rather than one engine, so it also
    covers the engines tests build for themselves. Gated on the driver, so a
    Postgres URL is unaffected.
    """
    if isinstance(dbapi_connection, sqlite3.Connection):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA busy_timeout=15000")
        db_row = cursor.execute("PRAGMA database_list").fetchone()
        if db_row and len(db_row) >= 3 and db_row[2]:
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA synchronous=NORMAL")
            cursor.execute("PRAGMA temp_store=MEMORY")
            cursor.execute("PRAGMA cache_size=-32000")
            cursor.execute("PRAGMA mmap_size=134217728")
        cursor.close()

_is_sqlite = settings.DATABASE_URL.startswith("sqlite")

# SQLite needs check_same_thread=False so the connection can be used across
# FastAPI's threadpool. This arg is invalid on other backends, so it is gated.
_connect_args = {"check_same_thread": False, "timeout": 15} if _is_sqlite else {}

engine = create_engine(
    settings.DATABASE_URL,
    connect_args=_connect_args,
    pool_pre_ping=True,
    future=True,
)

SessionLocal = sessionmaker(
    bind=engine,
    autocommit=False,
    autoflush=False,
    expire_on_commit=False,
    class_=Session,
)


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency that yields a DB session and always closes it."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
