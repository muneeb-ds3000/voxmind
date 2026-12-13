"""VoxMind backend application entrypoint.

Run with:  uvicorn app.main:app --reload

Importing ``app.core.config`` here means the process refuses to start if
``SECRET_KEY`` is missing — there is no insecure default. CORS simply permits
the local Next.js frontend.

Network posture: every processing stage (OCR, summarization, explanation, image
description, TTS) runs locally and makes no outbound calls. The single
documented exception is OTP email delivery (Impl. Ref. §5.9), which is sent
server-side by ``services.email`` and can be switched off entirely with
``AUTH_OTP_ENABLED=false``.
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import inspect

from app.api.routes import (
    audio,
    auth,
    collections,
    contact,
    diagrams,
    files,
    history,
    setup,
    system,
    users,
)
from app.core.config import settings
from app.core.logging_config import configure_logging
from app.db.session import SessionLocal
from app.models.collection import DocumentCollection
from app.models.diagram import Diagram
from app.models.job_checkpoint import DocumentChunkVector, JobCheckpoint
from app.models.processed_content import ProcessedContent
from app.models.uploaded_file import UploadedFile
from app.models.user import User
from app.services.job_recovery import recover_interrupted_jobs

logger = logging.getLogger(__name__)
configure_logging()


def _ensure_collection_schema(db) -> None:
    """Idempotent schema guard for SQLite deployments upgraded without Alembic."""
    bind = db.get_bind()
    insp = inspect(bind)
    if not insp.has_table(DocumentCollection.__tablename__):
        DocumentCollection.__table__.create(bind=bind, checkfirst=True)
    if not insp.has_table(Diagram.__tablename__):
        Diagram.__table__.create(bind=bind, checkfirst=True)
    if not insp.has_table(JobCheckpoint.__tablename__):
        JobCheckpoint.__table__.create(bind=bind, checkfirst=True)
    if not insp.has_table(DocumentChunkVector.__tablename__):
        DocumentChunkVector.__table__.create(bind=bind, checkfirst=True)
    if insp.has_table(UploadedFile.__tablename__):
        cols = {col["name"] for col in insp.get_columns(UploadedFile.__tablename__)}
        if "collection_id" not in cols:
            from sqlalchemy import text

            db.execute(
                text(
                    "ALTER TABLE uploaded_files ADD COLUMN collection_id INTEGER REFERENCES collections(id) ON DELETE SET NULL"
                )
            )
            db.commit()
    if insp.has_table(User.__tablename__):
        user_cols = {col["name"] for col in insp.get_columns(User.__tablename__)}
        if "tts_custom_lexicon" not in user_cols:
            from sqlalchemy import text

            db.execute(text("ALTER TABLE users ADD COLUMN tts_custom_lexicon TEXT"))
            db.commit()
        if "tts_engine_mode" not in user_cols:
            from sqlalchemy import text

            db.execute(
                text(
                    "ALTER TABLE users ADD COLUMN tts_engine_mode VARCHAR(32) NOT NULL DEFAULT 'kokoro'"
                )
            )
            db.commit()


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    """Clean up after an unclean shutdown before serving any traffic.

    Background tasks die with the process but leave their rows claiming to be
    running, which the frontend renders as a job that never finishes. This is
    the only place that can tell the difference, because at startup nothing is
    running yet by definition.
    """
    try:
        with SessionLocal() as db:
            _ensure_collection_schema(db)
            # A database with no schema yet is a first run (or a test binding a
            # different engine): there is nothing to recover, and it is not an
            # error. Checked rather than caught so real failures still surface.
            if inspect(db.get_bind()).has_table(ProcessedContent.__tablename__):
                recover_interrupted_jobs(db)
    except Exception:  # noqa: BLE001 - never block startup on cleanup
        logger.exception("Interrupted-job recovery failed; continuing startup.")
    yield


app = FastAPI(
    lifespan=lifespan,
    title=settings.PROJECT_NAME,
    version="0.1.0",
    description=(
        "VoxMind — fully offline, local-first multimodal content understanding "
        "and audio generation. Document/image input, tier-adaptive OCR + LLM "
        "understanding, and text-to-speech. JWT bearer auth over the OAuth2 "
        "password flow; every processing stage runs locally."
    ),
)

# Allow the local frontend origin(s). No wildcard — only configured origins.
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Range", "Accept-Ranges", "Content-Length"],
)

# Mount feature routers under the API prefix (e.g. /api/auth, /api/users).
app.include_router(auth.router, prefix=settings.API_PREFIX)
app.include_router(users.router, prefix=settings.API_PREFIX)
app.include_router(collections.router, prefix=settings.API_PREFIX)
app.include_router(diagrams.router, prefix=settings.API_PREFIX)
app.include_router(files.router, prefix=settings.API_PREFIX)
app.include_router(audio.router, prefix=settings.API_PREFIX)
app.include_router(history.router, prefix=settings.API_PREFIX)
app.include_router(system.router, prefix=settings.API_PREFIX)
app.include_router(setup.router, prefix=settings.API_PREFIX)
app.include_router(contact.router, prefix=settings.API_PREFIX)


@app.get("/health", tags=["health"], summary="Service health check")
def health() -> dict[str, str]:
    """Lightweight liveness probe."""
    return {"status": "ok"}
