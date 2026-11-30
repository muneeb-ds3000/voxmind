"""End-to-end tests for Custom Pronunciation Dictionary & Study Highlights/Notes."""

from __future__ import annotations

import io

import docx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401
from app.core.config import settings
from app.core.tiers import reset_tier_cache
from app.db.base import Base
from app.main import _ensure_collection_schema
from app.services import study_intelligence
from app.services.audio.tts import factory as tts_factory
from app.services.audio.tts.base import AudioData
from app.services.models import runtime

PASSWORD = "supersecret"
EMAIL_A = "alice@example.com"
EMAIL_B = "bob@example.com"


@pytest.fixture(autouse=True)
def _tmp_storage(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path / "storage"))


@pytest.fixture(autouse=True)
def _reset_tier_and_runtime():
    reset_tier_cache()
    runtime.reset_runtime()
    yield
    reset_tier_cache()
    runtime.reset_runtime()


class _RecordingTTS:
    name = "recordingtts"
    sample_rate = 16000

    def __init__(self) -> None:
        self.spoken_chunks: list[str] = []

    def synthesize(self, text: str) -> AudioData:
        self.spoken_chunks.append(text)
        return AudioData(pcm=b"\x04\x00" * 240, sample_rate=self.sample_rate)


def _mock_recording_tts(monkeypatch) -> _RecordingTTS:
    engine = _RecordingTTS()
    monkeypatch.setattr(tts_factory, "get_tts_engine", lambda tier, gpu, voice=None: engine)
    return engine


def _register(client: TestClient, email: str) -> dict[str, str]:
    client.post(
        "/api/auth/signup",
        json={"name": email.split("@")[0], "email": email, "password": PASSWORD},
    )
    token = client.post(
        "/api/auth/login", data={"username": email, "password": PASSWORD}
    ).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _extracted_txt(client: TestClient, headers: dict[str, str], text_body: str) -> int:
    resp = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("notes.txt", text_body.encode("utf-8"), "application/octet-stream")},
    )
    assert resp.status_code == 201
    return resp.json()["id"]


# --------------------------------------------------------------------------- #
# Custom Pronunciation Lexicon API & Audio Pipeline Wiring
# --------------------------------------------------------------------------- #


def test_lexicon_crud_dedup_and_isolation(client: TestClient):
    auth_a = _register(client, EMAIL_A)
    auth_b = _register(client, EMAIL_B)

    initial = client.get("/api/users/me/lexicon", headers=auth_a)
    assert initial.status_code == 200
    assert initial.json()["entries"] == []
    assert initial.json()["defaults_count"] > 0

    put = client.put(
        "/api/users/me/lexicon",
        headers=auth_a,
        json={
            "entries": [
                {"term": "VoxMind", "spoken": "vox mind"},
                {"term": "voxmind", "spoken": "Vox Mind Pro"},  # case-insensitive dedupe
                {"term": "k8s", "spoken": "Kubernetes"},
            ]
        },
    )
    assert put.status_code == 200
    assert put.json()["entries"] == [
        {"term": "voxmind", "spoken": "Vox Mind Pro"},
        {"term": "k8s", "spoken": "Kubernetes"},
    ]

    # User B remains completely isolated
    other = client.get("/api/users/me/lexicon", headers=auth_b)
    assert other.status_code == 200
    assert other.json()["entries"] == []


def test_lexicon_preview_merges_builtin_and_unsaved_rules(client: TestClient):
    auth = _register(client, EMAIL_A)
    client.put(
        "/api/users/me/lexicon",
        headers=auth,
        json={"entries": [{"term": "FastAPI", "spoken": "fast A P I"}]},
    )

    saved_preview = client.post(
        "/api/users/me/lexicon/preview",
        headers=auth,
        json={"text": "FastAPI serves REST endpoints e.g. audio."},
    )
    assert saved_preview.status_code == 200
    spoken = saved_preview.json()["spoken"]
    assert "fast A P I" in spoken
    assert "for example" in spoken

    unsaved_preview = client.post(
        "/api/users/me/lexicon/preview",
        headers=auth,
        json={
            "text": "Use FastAPI or Litestar.",
            "entries": [{"term": "Litestar", "spoken": "lite star"}],
        },
    )
    assert unsaved_preview.status_code == 200
    assert "lite star" in unsaved_preview.json()["spoken"]


@pytest.mark.parametrize("tier", ["A", "C"])
def test_custom_lexicon_applied_to_document_tts_across_tiers(
    client: TestClient, monkeypatch, tier: str
):
    monkeypatch.setattr(settings, "TIER_OVERRIDE", tier)
    reset_tier_cache()

    auth = _register(client, EMAIL_A)
    client.put(
        "/api/users/me/lexicon",
        headers=auth,
        json={"entries": [{"term": "DecoratorX", "spoken": "decorator ecks"}]},
    )
    fid = _extracted_txt(client, auth, "The DecoratorX pattern extends classes cleanly.")
    recorder = _mock_recording_tts(monkeypatch)

    gen = client.post(f"/api/files/{fid}/audio", headers=auth, json={"mode": "full_text"})
    assert gen.status_code == 200
    combined_spoken = " ".join(recorder.spoken_chunks)
    assert "decorator ecks" in combined_spoken
    assert "DecoratorX" not in combined_spoken


def test_custom_lexicon_applied_to_podcast_tts(monkeypatch):
    recorder = _mock_recording_tts(monkeypatch)
    study_intelligence.synthesize_podcast_audio(
        [{"speaker": "Alex", "line": "Today we inspect k8s clusters in VoxMind."}],
        duo="bella_michael",
        custom_lexicon={"k8s": "Kubernetes", "VoxMind": "vox mind"},
    )
    spoken = " ".join(recorder.spoken_chunks)
    assert "Kubernetes" in spoken
    assert "vox mind" in spoken


def test_startup_schema_guard_adds_tts_custom_lexicon_column():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    with engine.begin() as conn:
        conn.execute(
            text(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, email VARCHAR(255) NOT NULL)"
            )
        )
    SessionLocal = sessionmaker(bind=engine)
    with SessionLocal() as db:
        _ensure_collection_schema(db)
    cols = {c["name"] for c in inspect(engine).get_columns("users")}
    assert "tts_custom_lexicon" in cols
    Base.metadata.drop_all(bind=engine)
    engine.dispose()


# --------------------------------------------------------------------------- #
# Document Highlights & Study Margin Notes API + DOCX Export
# --------------------------------------------------------------------------- #


def test_study_notes_crud_validation_and_isolation(client: TestClient):
    auth_a = _register(client, EMAIL_A)
    auth_b = _register(client, EMAIL_B)
    fid = _extracted_txt(
        client,
        auth_a,
        "# Decorator Pattern\n\nAttaches responsibilities dynamically to objects.",
    )

    # Empty initially
    listed = client.get(f"/api/files/{fid}/notes", headers=auth_a)
    assert listed.status_code == 200
    assert listed.json() == {"file_id": fid, "notes": []}

    # Validation: both quote and note blank -> 422
    bad = client.post(
        f"/api/files/{fid}/notes",
        headers=auth_a,
        json={"mode": "full_text", "quote": "   ", "note": "", "color": "sunny"},
    )
    assert bad.status_code == 422

    # Create highlight + margin note
    created = client.post(
        f"/api/files/{fid}/notes",
        headers=auth_a,
        json={
            "mode": "full_text",
            "quote": "Attaches responsibilities dynamically",
            "note": "Core exam takeaway",
            "color": "blue",
            "block_line": 2,
        },
    )
    assert created.status_code == 201
    n1 = created.json()
    assert n1["color"] == "blue"
    assert n1["block_line"] == 2
    note_id = n1["id"]

    # Create general margin note (no quote)
    general = client.post(
        f"/api/files/{fid}/notes",
        headers=auth_a,
        json={
            "mode": "summarize",
            "quote": "",
            "note": "Revisit UML diagram before midterm.",
            "color": "coral",
        },
    )
    assert general.status_code == 201
    general_id = general.json()["id"]

    # Clearing note on quote-less note rejected with 422
    clear_general = client.patch(
        f"/api/files/{fid}/notes/{general_id}",
        headers=auth_a,
        json={"note": "   "},
    )
    assert clear_general.status_code == 422

    # Patch highlight color & text
    patched = client.patch(
        f"/api/files/{fid}/notes/{note_id}",
        headers=auth_a,
        json={"note": "Updated study note", "color": "mint"},
    )
    assert patched.status_code == 200
    assert patched.json()["color"] == "mint"
    assert patched.json()["note"] == "Updated study note"

    # Non-owner cannot list, create, update, delete, or export
    assert client.get(f"/api/files/{fid}/notes", headers=auth_b).status_code == 404
    assert (
        client.post(
            f"/api/files/{fid}/notes",
            headers=auth_b,
            json={"mode": "full_text", "note": "Spy note"},
        ).status_code
        == 404
    )
    assert (
        client.patch(
            f"/api/files/{fid}/notes/{note_id}",
            headers=auth_b,
            json={"color": "coral"},
        ).status_code
        == 404
    )
    assert client.delete(f"/api/files/{fid}/notes/{note_id}", headers=auth_b).status_code == 404

    # Add a highlight-only record (empty note): should NOT appear in default Notes DOCX export
    hl_only = client.post(
        f"/api/files/{fid}/notes",
        headers=auth_a,
        json={
            "mode": "full_text",
            "quote": "Component interface wraps objects",
            "note": "",
            "color": "blue",
            "block_line": 4,
        },
    )
    assert hl_only.status_code == 201
    hl_only_id = hl_only.json()["id"]

    # Export DOCX includes saved notes + audio bookmarks, omitting highlight-only rows by default
    exported = client.post(
        f"/api/files/{fid}/notes/export",
        headers=auth_a,
        json={
            "include_bookmarks": True,
            "bookmarks": [
                {"mode": "full_text", "time_label": "1:42", "label": "Key definition"}
            ],
        },
    )
    assert exported.status_code == 200
    assert "wordprocessingml.document" in exported.headers["content-type"]
    assert exported.content[:2] == b"PK"

    parsed = docx.Document(io.BytesIO(exported.content))
    full_docx_text = "\n".join(p.text for p in parsed.paragraphs)
    assert "Attaches responsibilities dynamically" in full_docx_text
    assert "Updated study note" in full_docx_text
    assert "Revisit UML diagram before midterm." in full_docx_text
    assert "Component interface wraps objects" not in full_docx_text
    assert "1:42" in full_docx_text
    assert "Key definition" in full_docx_text

    # When include_highlights_only=True, highlight-only rows are included
    exported_with_hl = client.post(
        f"/api/files/{fid}/notes/export",
        headers=auth_a,
        json={"include_bookmarks": False, "include_highlights_only": True, "bookmarks": []},
    )
    assert exported_with_hl.status_code == 200
    parsed_with_hl = docx.Document(io.BytesIO(exported_with_hl.content))
    assert "Component interface wraps objects" in "\n".join(p.text for p in parsed_with_hl.paragraphs)

    # Delete all notes and verify empty export returns 400
    assert client.delete(f"/api/files/{fid}/notes/{hl_only_id}", headers=auth_a).status_code == 204
    assert client.delete(f"/api/files/{fid}/notes/{note_id}", headers=auth_a).status_code == 204
    assert client.delete(f"/api/files/{fid}/notes/{general_id}", headers=auth_a).status_code == 204
    assert client.delete(f"/api/files/{fid}/notes/{note_id}", headers=auth_a).status_code == 404

    empty_export = client.post(
        f"/api/files/{fid}/notes/export",
        headers=auth_a,
        json={"include_bookmarks": False, "bookmarks": []},
    )
    assert empty_export.status_code == 400
