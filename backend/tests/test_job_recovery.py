"""Recovery of jobs orphaned by the process dying mid-work.

Background tasks live in the worker process, but the row is moved into a running
status before the work starts. Kill the server and the task is gone while the
row still claims to be busy — the frontend then polls a job that will never
finish. Nothing else in the system revisits those rows, so this is the only
thing standing between an interrupted run and a document stuck on "Extracting"
forever.

These build sessions against their own in-memory engine rather than importing
``SessionLocal``, which is bound to the configured database and would test the
wrong one.
"""

from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401  (registers tables on Base.metadata)
from app.db.base import Base
from app.models.enums import FileCategory, FileType, OutputMode, ProcessingStatus
from app.models.generated_audio import GeneratedAudio
from app.models.processed_content import ProcessedContent
from app.models.uploaded_file import UploadedFile
from app.models.user import User
from app.services.job_recovery import (
    INTERRUPTED_MESSAGE,
    recover_interrupted_jobs,
)


@pytest.fixture()
def db():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine, expire_on_commit=False)
    with Session() as session:
        yield session
    Base.metadata.drop_all(bind=engine)
    engine.dispose()


def _content(db, status: ProcessingStatus, *, text: str | None = None):
    """One user + file + processed_content row in the given status."""
    user = User(
        name="Test",
        email=f"u{status.value}{text is not None}@example.com",
        hashed_password="x",
    )
    db.add(user)
    db.flush()

    uf = UploadedFile(
        user_id=user.id,
        original_filename="doc.pdf",
        stored_path="uploads/1/1/original.pdf",
        file_type=FileType.PDF,
        category=FileCategory.DOCUMENT,
        mime_type="application/pdf",
        size_bytes=10,
    )
    db.add(uf)
    db.flush()

    pc = ProcessedContent(uploaded_file_id=uf.id, status=status, extracted_text=text)
    db.add(pc)
    db.commit()
    return pc


def test_summarizing_falls_back_to_extracted_and_keeps_the_text(db):
    """The exact state a real interrupted summarize left behind."""
    pc = _content(db, ProcessingStatus.SUMMARIZING, text="Body text.")

    assert recover_interrupted_jobs(db) == 1

    db.refresh(pc)
    assert pc.status is ProcessingStatus.EXTRACTED
    assert pc.extracted_text == "Body text."
    # Nothing was lost, so nothing is reported as an error.
    assert pc.error_message is None


def test_extracting_with_text_is_completed_not_failed(db):
    """Text landed before the process died — that work is still good."""
    pc = _content(db, ProcessingStatus.EXTRACTING, text="Recovered text.")

    recover_interrupted_jobs(db)

    db.refresh(pc)
    assert pc.status is ProcessingStatus.EXTRACTED
    assert pc.error_message is None


def test_extracting_without_text_fails_with_an_explanation(db):
    """No text means there is genuinely nothing to show."""
    pc = _content(db, ProcessingStatus.EXTRACTING)

    recover_interrupted_jobs(db)

    db.refresh(pc)
    assert pc.status is ProcessingStatus.FAILED
    assert pc.error_message == INTERRUPTED_MESSAGE


def test_uploaded_fails_because_its_task_never_ran(db):
    """Extraction is scheduled by the upload request itself."""
    pc = _content(db, ProcessingStatus.UPLOADED)

    recover_interrupted_jobs(db)

    db.refresh(pc)
    assert pc.status is ProcessingStatus.FAILED


def test_generating_audio_completes_when_the_audio_exists(db):
    pc = _content(db, ProcessingStatus.GENERATING_AUDIO, text="Body.")
    db.add(
        GeneratedAudio(
            processed_content_id=pc.id,
            output_mode=OutputMode.FULL_TEXT,
            file_path="audio/1/1.wav",
            duration_seconds=1.0,
        )
    )
    db.commit()

    recover_interrupted_jobs(db)

    db.refresh(pc)
    assert pc.status is ProcessingStatus.COMPLETED


def test_generating_audio_without_audio_reverts_to_extracted(db):
    pc = _content(db, ProcessingStatus.GENERATING_AUDIO, text="Body.")

    recover_interrupted_jobs(db)

    db.refresh(pc)
    assert pc.status is ProcessingStatus.EXTRACTED
    assert pc.error_message == INTERRUPTED_MESSAGE


@pytest.mark.parametrize(
    "status",
    [
        ProcessingStatus.EXTRACTED,
        ProcessingStatus.COMPLETED,
        ProcessingStatus.FAILED,
        # Not a claim that work is in flight — it means "waiting for the OCR
        # pass", which is a legitimate place for a row to be sitting.
        ProcessingStatus.PENDING_OCR,
    ],
)
def test_settled_rows_are_left_alone(db, status):
    pc = _content(db, status, text="Body.")

    assert recover_interrupted_jobs(db) == 0

    db.refresh(pc)
    assert pc.status is status


def test_no_rows_is_not_an_error(db):
    assert recover_interrupted_jobs(db) == 0
