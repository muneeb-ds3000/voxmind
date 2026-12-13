"""SQLite-backed resumable checkpoints for multi-unit Summarize & Explain jobs.

Persists completed chunk outputs keyed by ``(processed_content_id, job_type,
params_hash, unit_index)``. If a laptop user closes VoxMind or loses power at
75% of a 12-chunk Summarize/Explain run, retrying resumes seamlessly from chunk
10 instead of restarting from chunk 1.
"""

from __future__ import annotations

import hashlib
import json
import logging
from contextvars import ContextVar
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from app.models.job_checkpoint import JobCheckpoint

logger = logging.getLogger(__name__)

_ACTIVE_ENGINE: ContextVar[Engine | None] = ContextVar("voxmind_checkpoint_engine", default=None)


def set_checkpoint_engine(engine: Engine | None):
    """Bind the active DB engine for the current background task context."""
    return _ACTIVE_ENGINE.set(engine)


def reset_checkpoint_engine(token: Any) -> None:
    _ACTIVE_ENGINE.reset(token)


def compute_params_hash(*parts: Any) -> str:
    payload = json.dumps(list(parts), sort_keys=True, default=str)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:32]


def _resolve_engine() -> Engine | None:
    eng = _ACTIVE_ENGINE.get()
    if eng is not None:
        return eng
    try:
        from app.db.session import engine as default_engine

        return default_engine
    except Exception:
        return None


def load_checkpoints(
    processed_content_id: int | None,
    job_type: str,
    params_hash: str,
) -> dict[int, str]:
    """Return ``{unit_index: payload_text}`` saved from an earlier interrupted run."""
    if processed_content_id is None:
        return {}
    eng = _resolve_engine()
    if eng is None:
        return {}
    try:
        with Session(bind=eng) as db:
            rows = db.execute(
                select(JobCheckpoint.unit_index, JobCheckpoint.payload_text).where(
                    JobCheckpoint.processed_content_id == int(processed_content_id),
                    JobCheckpoint.job_type == job_type,
                    JobCheckpoint.params_hash == params_hash,
                )
            ).all()
            return {int(r[0]): str(r[1]) for r in rows}
    except Exception as exc:
        logger.debug("Checkpoint load skipped (%s/%s): %s", job_type, processed_content_id, exc)
        return {}


def save_checkpoint(
    processed_content_id: int | None,
    job_type: str,
    params_hash: str,
    unit_index: int,
    payload_text: str,
) -> None:
    """Upsert one completed unit output atomically."""
    if processed_content_id is None:
        return
    eng = _resolve_engine()
    if eng is None:
        return
    try:
        with Session(bind=eng) as db:
            existing = db.scalar(
                select(JobCheckpoint).where(
                    JobCheckpoint.processed_content_id == int(processed_content_id),
                    JobCheckpoint.job_type == job_type,
                    JobCheckpoint.params_hash == params_hash,
                    JobCheckpoint.unit_index == int(unit_index),
                )
            )
            if existing is not None:
                existing.payload_text = payload_text
                db.add(existing)
            else:
                db.add(
                    JobCheckpoint(
                        processed_content_id=int(processed_content_id),
                        job_type=job_type,
                        params_hash=params_hash,
                        unit_index=int(unit_index),
                        payload_text=payload_text,
                    )
                )
            db.commit()
    except Exception as exc:
        logger.debug("Checkpoint save skipped (%s/%s#%s): %s", job_type, processed_content_id, unit_index, exc)


def clear_checkpoints(
    processed_content_id: int | None,
    job_type: str | None = None,
) -> None:
    """Remove persisted checkpoints once a job succeeds cleanly."""
    if processed_content_id is None:
        return
    eng = _resolve_engine()
    if eng is None:
        return
    try:
        with Session(bind=eng) as db:
            stmt = delete(JobCheckpoint).where(
                JobCheckpoint.processed_content_id == int(processed_content_id)
            )
            if job_type is not None:
                stmt = stmt.where(JobCheckpoint.job_type == job_type)
            db.execute(stmt)
            db.commit()
    except Exception as exc:
        logger.debug("Checkpoint clear skipped (%s/%s): %s", job_type, processed_content_id, exc)
