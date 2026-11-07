"""Tests for the History Management module (Impl. Ref. §2.3/§10.1, FR-19/FR-20).

Pure-DB by construction (the brief's testing note): the ``UserHistory`` aggregate
is a join over existing tables, so these tests **seed rows directly** — ``User``
(via signup, so a real JWT can be minted), then ``UploadedFile`` /
``ProcessedContent`` / ``GeneratedAudio`` through a session bound to the *same*
in-memory engine the app reads. No models, no TTS, no mocking of engines.

The local ``env`` fixture mirrors ``conftest.py`` but also exposes the session
factory so we can seed the join's constituent rows (some files with
summary/explanation/audio, some without, some still processing) and then read
them back through ``GET /api/history`` and ``GET /api/history/{id}``.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401  (registers tables on Base.metadata)
from app.core.config import settings
from app.db.base import Base
from app.db.session import get_db
from app.main import app
from app.models.enums import (
    FileCategory,
    FileType,
    OutputMode,
    ProcessingStatus,
)
from app.models.generated_audio import GeneratedAudio
from app.models.processed_content import ProcessedContent
from app.models.refinement_turn import RefinementTurn
from app.models.uploaded_file import UploadedFile
from app.services.audio import audio_file

PASSWORD = "supersecret"
EMAIL_A = "alice@example.com"
EMAIL_B = "bob@example.com"

_BASE_TS = datetime(2026, 1, 1, 12, 0, 0, tzinfo=timezone.utc)


# --------------------------------------------------------------------------- #
# Fixtures & helpers
# --------------------------------------------------------------------------- #
@dataclass
class Env:
    client: TestClient
    Session: sessionmaker


@pytest.fixture()
def env(monkeypatch, tmp_path) -> Env:
    """A TestClient + a session factory to the SAME in-memory DB (for seeding)."""
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path / "storage"))
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSessionLocal = sessionmaker(
        bind=engine, autoflush=False, autocommit=False, expire_on_commit=False
    )
    Base.metadata.create_all(bind=engine)

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as client:
        yield Env(client=client, Session=TestingSessionLocal)
    app.dependency_overrides.clear()
    Base.metadata.drop_all(bind=engine)
    engine.dispose()


def _user(env: Env, email: str) -> tuple[dict[str, str], int]:
    """Register + log in a user; return ``(auth_headers, user_id)``."""
    env.client.post(
        "/api/auth/signup",
        json={"name": email.split("@")[0], "email": email, "password": PASSWORD},
    )
    token = env.client.post(
        "/api/auth/login", data={"username": email, "password": PASSWORD}
    ).json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}
    uid = env.client.get("/api/auth/me", headers=headers).json()["id"]
    return headers, uid


def _seed_file(
    env: Env,
    user_id: int,
    *,
    filename: str = "doc.txt",
    created_at: datetime | None = None,
    with_pc: bool = True,
    status: ProcessingStatus = ProcessingStatus.EXTRACTED,
    file_type: FileType = FileType.TXT,
    category: FileCategory = FileCategory.DOCUMENT,
    extracted_text: str | None = "Body text.",
    summary: str | None = None,
    explanation: str | None = None,
    audio_mode: OutputMode | None = None,
    audio_duration: float = 3.5,
) -> tuple[int, int | None]:
    """Insert one file (+ optional ProcessedContent + GeneratedAudio) directly.

    Returns ``(file_id, processed_content_id | None)``. When ``audio_mode`` is
    given, a matching WAV is also written on disk at the module's audio path so
    delete-cascade can be verified end to end.
    """
    with env.Session() as db:
        uf = UploadedFile(
            user_id=user_id,
            original_filename=filename,
            stored_path=f"uploads/{user_id}/x/original.txt",
            file_type=file_type,
            category=category,
            mime_type="text/plain",
            size_bytes=123,
            created_at=created_at or _BASE_TS,
        )
        db.add(uf)
        db.flush()
        pc_id: int | None = None
        if with_pc:
            pc = ProcessedContent(
                uploaded_file_id=uf.id,
                status=status,
                extracted_text=extracted_text,
                summary=summary,
                explanation=explanation,
            )
            db.add(pc)
            db.flush()
            pc_id = pc.id
            if audio_mode is not None:
                relpath = audio_file.audio_relpath(user_id, pc_id, audio_mode)
                db.add(
                    GeneratedAudio(
                        processed_content_id=pc_id,
                        output_mode=audio_mode,
                        file_path=relpath,
                        duration_seconds=audio_duration,
                        engine="faketts",
                    )
                )
                target = audio_file.absolute_audio_path(relpath)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(b"RIFF....WAVE fake audio bytes")
        db.commit()
        return uf.id, pc_id


# --------------------------------------------------------------------------- #
# List — reverse-chronological, flags, audio block (FR-20)
# --------------------------------------------------------------------------- #
def test_history_is_reverse_chronological_with_correct_flags(env: Env):
    auth, uid = _user(env, EMAIL_A)
    oldest, _ = _seed_file(
        env, uid, filename="oldest.txt", created_at=_BASE_TS,
        extracted_text="Old body.",
    )
    middle, _ = _seed_file(
        env, uid, filename="middle.txt", created_at=_BASE_TS + timedelta(minutes=1),
        extracted_text="Mid body.", summary="A summary.",
    )
    newest, _ = _seed_file(
        env, uid, filename="newest.txt", created_at=_BASE_TS + timedelta(minutes=2),
        extracted_text="New body.", summary="Sum.", explanation="Plain.",
        audio_mode=OutputMode.SUMMARIZE, audio_duration=7.25,
    )

    body = env.client.get("/api/history", headers=auth).json()
    assert body["total"] == 3
    assert body["limit"] == settings.HISTORY_DEFAULT_PAGE_SIZE
    assert body["offset"] == 0

    ids = [item["file_id"] for item in body["items"]]
    assert ids == [newest, middle, oldest]  # most recent first

    top = body["items"][0]
    assert top["original_filename"] == "newest.txt"
    assert top["status"] == "EXTRACTED"
    assert top["file_type"] == "TXT"
    assert top["category"] == "DOCUMENT"
    assert top["has_extracted_text"] is True
    assert top["has_summary"] is True
    assert top["has_explanation"] is True
    assert top["audio"] == {
        "available": True,
        "output_mode": "summarize",
        "duration_seconds": 7.25,
    }

    mid = body["items"][1]
    assert mid["has_summary"] is True
    assert mid["has_explanation"] is False
    assert mid["audio"] is None


# --------------------------------------------------------------------------- #
# LEFT-join coverage — still-processing (no ProcessedContent) & no-audio files
# --------------------------------------------------------------------------- #
def test_left_join_includes_processing_and_no_audio_files(env: Env):
    auth, uid = _user(env, EMAIL_A)
    # A file with NO ProcessedContent row at all (still processing).
    processing, pc_none = _seed_file(
        env, uid, filename="processing.txt", created_at=_BASE_TS, with_pc=False,
    )
    assert pc_none is None
    # A file WITH ProcessedContent but no GeneratedAudio.
    no_audio, _ = _seed_file(
        env, uid, filename="no_audio.txt", created_at=_BASE_TS + timedelta(minutes=1),
        extracted_text="Has text, no audio.",
    )

    items = {i["file_id"]: i for i in env.client.get("/api/history", headers=auth).json()["items"]}
    assert set(items) == {processing, no_audio}

    p = items[processing]
    assert p["status"] == "UPLOADED"          # schema default when no PC
    assert p["has_extracted_text"] is False
    assert p["has_summary"] is False
    assert p["has_explanation"] is False
    assert p["audio"] is None

    n = items[no_audio]
    assert n["has_extracted_text"] is True
    assert n["audio"] is None


def test_blank_text_columns_report_false(env: Env):
    """Whitespace-only columns count as 'empty' for the has_* flags."""
    auth, uid = _user(env, EMAIL_A)
    fid, _ = _seed_file(
        env, uid, filename="blank.txt", extracted_text="   ", summary="", explanation=None,
    )
    item = env.client.get("/api/history", headers=auth).json()["items"][0]
    assert item["file_id"] == fid
    assert item["has_extracted_text"] is False
    assert item["has_summary"] is False
    assert item["has_explanation"] is False


# --------------------------------------------------------------------------- #
# Pagination — limit/offset, total, and the max cap
# --------------------------------------------------------------------------- #
def test_pagination_limit_offset_and_total(env: Env):
    auth, uid = _user(env, EMAIL_A)
    ids = [
        _seed_file(env, uid, filename=f"f{n}.txt", created_at=_BASE_TS + timedelta(minutes=n))[0]
        for n in range(5)
    ]
    newest_first = list(reversed(ids))

    page1 = env.client.get("/api/history?limit=2&offset=0", headers=auth).json()
    assert page1["total"] == 5
    assert page1["limit"] == 2 and page1["offset"] == 0
    assert [i["file_id"] for i in page1["items"]] == newest_first[0:2]

    page2 = env.client.get("/api/history?limit=2&offset=2", headers=auth).json()
    assert page2["total"] == 5
    assert [i["file_id"] for i in page2["items"]] == newest_first[2:4]

    page3 = env.client.get("/api/history?limit=2&offset=4", headers=auth).json()
    assert [i["file_id"] for i in page3["items"]] == newest_first[4:5]


def test_limit_is_capped_at_max(env: Env):
    auth, uid = _user(env, EMAIL_A)
    for n in range(3):
        _seed_file(env, uid, filename=f"f{n}.txt", created_at=_BASE_TS + timedelta(minutes=n))

    body = env.client.get(
        f"/api/history?limit={settings.HISTORY_MAX_PAGE_SIZE + 500}", headers=auth
    ).json()
    assert body["limit"] == settings.HISTORY_MAX_PAGE_SIZE   # clamped, not rejected
    assert body["total"] == 3
    assert len(body["items"]) == 3


def test_limit_zero_or_negative_is_rejected_422(env: Env):
    auth, _ = _user(env, EMAIL_A)
    assert env.client.get("/api/history?limit=0", headers=auth).status_code == 422
    assert env.client.get("/api/history?offset=-1", headers=auth).status_code == 422


# --------------------------------------------------------------------------- #
# User isolation (SRS 2.4.7) — another user's file_id -> 404, never 403
# --------------------------------------------------------------------------- #
def test_user_isolation_list_and_detail(env: Env):
    alice, a_uid = _user(env, EMAIL_A)
    bob, b_uid = _user(env, EMAIL_B)
    a_file, _ = _seed_file(env, a_uid, filename="alice.txt")
    b_file, _ = _seed_file(env, b_uid, filename="bob.txt")

    a_ids = [i["file_id"] for i in env.client.get("/api/history", headers=alice).json()["items"]]
    assert a_ids == [a_file]                       # only Alice's own file
    b_ids = [i["file_id"] for i in env.client.get("/api/history", headers=bob).json()["items"]]
    assert b_ids == [b_file]

    # Alice cannot open Bob's entry — 404 (not 403), so existence isn't leaked.
    assert env.client.get(f"/api/history/{b_file}", headers=alice).status_code == 404
    assert env.client.get(f"/api/history/{a_file}", headers=bob).status_code == 404
    # ...but each owner can open their own.
    assert env.client.get(f"/api/history/{a_file}", headers=alice).status_code == 200


def test_detail_missing_file_404(env: Env):
    auth, _ = _user(env, EMAIL_A)
    assert env.client.get("/api/history/9999", headers=auth).status_code == 404


# --------------------------------------------------------------------------- #
# Detail — the full aggregate for the owner
# --------------------------------------------------------------------------- #
def test_detail_returns_full_aggregate(env: Env):
    auth, uid = _user(env, EMAIL_A)
    fid, _ = _seed_file(
        env, uid, filename="full.txt",
        extracted_text="The complete extracted body.",
        summary="A concise summary.",
        explanation="A plain-language explanation.",
        audio_mode=OutputMode.FULL_TEXT, audio_duration=12.0,
    )

    detail = env.client.get(f"/api/history/{fid}", headers=auth).json()
    assert detail["file_id"] == fid
    assert detail["original_filename"] == "full.txt"
    assert detail["status"] == "EXTRACTED"
    assert detail["file_type"] == "TXT"
    assert detail["category"] == "DOCUMENT"
    assert detail["extracted_text"] == "The complete extracted body."
    assert detail["summary"] == "A concise summary."
    assert detail["explanation"] == "A plain-language explanation."
    assert detail["created_at"] is not None
    assert detail["updated_at"] is not None
    assert detail["audio"] == {
        "available": True,
        "output_mode": "full_text",
        "duration_seconds": 12.0,
        "format": "wav",
    }


def test_detail_no_processed_content_has_nulls(env: Env):
    auth, uid = _user(env, EMAIL_A)
    fid, _ = _seed_file(env, uid, filename="raw.txt", with_pc=False)
    detail = env.client.get(f"/api/history/{fid}", headers=auth).json()
    assert detail["status"] == "UPLOADED"
    assert detail["extracted_text"] is None
    assert detail["summary"] is None
    assert detail["explanation"] is None
    assert detail["updated_at"] is None
    assert detail["audio"] is None


# --------------------------------------------------------------------------- #
# Auth — 401 without a token on both endpoints
# --------------------------------------------------------------------------- #
def test_list_requires_auth(env: Env):
    assert env.client.get("/api/history").status_code == 401


def test_detail_requires_auth(env: Env):
    assert env.client.get("/api/history/1").status_code == 401


# --------------------------------------------------------------------------- #
# Delete cascade — DELETE /api/files/{id} removes the file from history and
# takes ProcessedContent, GeneratedAudio, and the on-disk audio with it.
# --------------------------------------------------------------------------- #
def test_delete_file_cascades_audio_and_removes_from_history(env: Env):
    auth, uid = _user(env, EMAIL_A)
    fid, pc_id = _seed_file(
        env, uid, filename="del.txt",
        extracted_text="Body.", summary="Sum.",
        audio_mode=OutputMode.SUMMARIZE,
    )
    # Present in history, with audio, and the WAV exists on disk.
    assert env.client.get(f"/api/history/{fid}", headers=auth).json()["audio"] is not None
    audio_dir = audio_file.audio_dir(uid, pc_id)
    assert audio_dir.exists()

    assert env.client.delete(f"/api/files/{fid}", headers=auth).status_code == 204

    # DB rows gone (file + its ProcessedContent + its GeneratedAudio).
    with env.Session() as db:
        assert db.get(UploadedFile, fid) is None
        assert db.scalar(
            select(ProcessedContent).where(ProcessedContent.id == pc_id)
        ) is None
        assert db.scalar(
            select(GeneratedAudio).where(GeneratedAudio.processed_content_id == pc_id)
        ) is None

    # On-disk audio gone.
    assert not audio_dir.exists()

    # Gone from history too.
    assert env.client.get(f"/api/history/{fid}", headers=auth).status_code == 404
    assert env.client.get("/api/history", headers=auth).json()["items"] == []


def test_delete_file_cascades_refinement_turns(env: Env):
    """Refinement history must not outlive the document it belongs to.

    It used to. RefinementTurn declared ``ondelete="CASCADE"`` and nothing else,
    and SQLite ignores foreign keys unless the pragma is set, so deleting a file
    left every turn behind. That was worse than clutter: ``processed_content.id``
    has no AUTOINCREMENT, so SQLite reuses ids and a newly uploaded document
    could inherit a deleted one's conversation.
    """
    auth, uid = _user(env, EMAIL_A)
    fid, pc_id = _seed_file(env, uid, filename="refined.txt", summary="Sum.")

    with env.Session() as db:
        db.add_all(
            [
                RefinementTurn(
                    processed_content_id=pc_id,
                    output_mode=OutputMode.SUMMARIZE,
                    turn_index=0,
                    instruction=None,
                    result="Baseline.",
                ),
                RefinementTurn(
                    processed_content_id=pc_id,
                    output_mode=OutputMode.SUMMARIZE,
                    turn_index=1,
                    instruction="Make it shorter.",
                    result="Shorter.",
                ),
            ]
        )
        db.commit()

    assert env.client.delete(f"/api/files/{fid}", headers=auth).status_code == 204

    with env.Session() as db:
        assert (
            db.scalars(
                select(RefinementTurn).where(
                    RefinementTurn.processed_content_id == pc_id
                )
            ).all()
            == []
        )


def test_delete_file_without_audio_still_cascades(env: Env):
    """A file that never generated audio deletes cleanly (no audio row/dir)."""
    auth, uid = _user(env, EMAIL_A)
    fid, pc_id = _seed_file(env, uid, filename="plain.txt", extracted_text="Body.")
    assert env.client.delete(f"/api/files/{fid}", headers=auth).status_code == 204
    with env.Session() as db:
        assert db.get(UploadedFile, fid) is None
        assert db.scalar(
            select(ProcessedContent).where(ProcessedContent.id == pc_id)
        ) is None
    assert env.client.get("/api/history", headers=auth).json()["total"] == 0


# --------------------------------------------------------------------------- #
# Optional filters (brief note 7) — status + filename search, total stays exact
# --------------------------------------------------------------------------- #
def test_status_filter_narrows_list_and_total(env: Env):
    auth, uid = _user(env, EMAIL_A)
    _seed_file(env, uid, filename="done.txt", status=ProcessingStatus.COMPLETED)
    _seed_file(env, uid, filename="working.txt", status=ProcessingStatus.EXTRACTED)
    _seed_file(env, uid, filename="working2.txt", status=ProcessingStatus.EXTRACTED)

    body = env.client.get("/api/history?status=EXTRACTED", headers=auth).json()
    assert body["total"] == 2
    assert {i["original_filename"] for i in body["items"]} == {"working.txt", "working2.txt"}
    assert all(i["status"] == "EXTRACTED" for i in body["items"])


def test_filename_search_narrows_list(env: Env):
    auth, uid = _user(env, EMAIL_A)
    _seed_file(env, uid, filename="Quarterly_Report.txt")
    _seed_file(env, uid, filename="meeting_notes.txt")

    body = env.client.get("/api/history?q=report", headers=auth).json()   # case-insensitive
    assert body["total"] == 1
    assert body["items"][0]["original_filename"] == "Quarterly_Report.txt"


def test_invalid_status_filter_rejected_422(env: Env):
    auth, _ = _user(env, EMAIL_A)
    assert env.client.get("/api/history?status=NONSENSE", headers=auth).status_code == 422


def test_multi_mode_audio_does_not_fan_out_history_and_deletes_all(env: Env):
    """A document with audio in multiple modes appears once in history and deletes cleanly."""
    auth, uid = _user(env, EMAIL_A)
    fid, pc_id = _seed_file(
        env, uid, filename="multi_audio.txt",
        extracted_text="Body.", summary="Sum.", explanation="Exp.",
        audio_mode=OutputMode.FULL_TEXT, audio_duration=5.0,
    )
    with env.Session() as db:
        db.add(
            GeneratedAudio(
                processed_content_id=pc_id,
                output_mode=OutputMode.SUMMARIZE,
                file_path=f"audio/{uid}/{pc_id}/summarize.wav",
                duration_seconds=9.5,
                engine="faketts",
                updated_at=datetime.now(timezone.utc) + timedelta(minutes=5),
            )
        )
        db.commit()

    body = env.client.get("/api/history", headers=auth).json()
    assert body["total"] == 1
    assert len(body["items"]) == 1
    assert body["items"][0]["file_id"] == fid
    assert body["items"][0]["audio"]["output_mode"] == "summarize"
    assert body["items"][0]["audio"]["duration_seconds"] == 9.5

    assert env.client.delete(f"/api/files/{fid}", headers=auth).status_code == 204
    with env.Session() as db:
        assert (
            db.scalars(
                select(GeneratedAudio).where(
                    GeneratedAudio.processed_content_id == pc_id
                )
            ).all()
            == []
        )
