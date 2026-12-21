"""Regression suite for v3.32 follow-up audit fixes (Study Pack progress, 7-day desktop JWT, 503/409 errors, quick-highlight pruning)."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.core import desktop_bootstrap
from app.crud import file as file_crud
from app.db.session import get_db
from app.main import app
from app.services.audio import narration_prefs
from app.services.models.errors import ModelUnavailableError


def _signup_and_login(client: TestClient, email: str, password: str = "StrongPass!1") -> dict[str, str]:
    r = client.post(
        "/api/auth/signup",
        json={"name": "Followup Tester", "email": email, "password": password},
    )
    assert r.status_code in (200, 201, 202), r.text
    r_login = client.post(
        "/api/auth/login",
        data={"username": email, "password": password},
    )
    assert r_login.status_code == 200, r_login.text
    return {"Authorization": f"Bearer {r_login.json()['access_token']}"}


def _upload_txt(client: TestClient, headers: dict[str, str], name: str, body: str) -> dict:
    r = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": (name, body.encode("utf-8"), "text/plain")},
    )
    assert r.status_code == 201, r.text
    return r.json()


def test_desktop_bootstrap_sets_7_day_access_token_ttl(tmp_path: Path, monkeypatch):
    monkeypatch.delenv("ACCESS_TOKEN_EXPIRE_MINUTES", raising=False)
    monkeypatch.delenv("SECRET_KEY", raising=False)
    desktop_bootstrap.configure_desktop_environment(tmp_path / "appdata")
    import os

    assert os.environ.get("ACCESS_TOKEN_EXPIRE_MINUTES") == "10080"


def test_regenerate_study_pack_returns_fresh_empty_progress(
    client: TestClient, tmp_path: Path, monkeypatch
):
    monkeypatch.setattr("app.core.config.settings.STORAGE_DIR", str(tmp_path))
    headers = _signup_and_login(client, "studypack-reset@example.com")
    uploaded = _upload_txt(client, headers, "notes.txt", "Operating systems manage memory and processes.")
    file_id = uploaded["id"]

    # Seed prior answered quiz progress on ProcessedContent.
    db_gen = app.dependency_overrides[get_db]()
    db = next(db_gen)
    try:
        uf = file_crud.get_file_for_user(db, 1, file_id)
        assert uf is not None and uf.processed_content is not None
        narration_prefs.save_labels(
            uf.processed_content,
            {
                "study_pack_progress": {
                    "card_ratings": {"0": {"rating": "good"}},
                    "quiz_answers": {"0": {"selected_index": 2, "is_correct": False}},
                }
            },
        )
        db.add(uf.processed_content)
        db.commit()
    finally:
        db.close()

    monkeypatch.setattr(
        "app.services.study_intelligence.study_ai_available", lambda _tier: True
    )
    monkeypatch.setattr(
        "app.services.study_intelligence.generate_study_pack",
        lambda *_args, **_kwargs: {
            "flashcards": [{"front": "What is an OS?", "back": "Resource manager", "tag": "Core"}],
            "quiz": [
                {
                    "question": "What does an OS manage?",
                    "options": ["Memory", "Weather", "Shoes", "Paint"],
                    "correct_index": 0,
                    "explanation": "Operating systems manage memory and processes.",
                }
            ],
            "is_fallback": False,
        },
    )

    res = client.post(
        f"/api/files/{file_id}/study-pack",
        headers=headers,
        json={"num_cards": 1, "num_quiz": 1},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["progress"] == {"card_ratings": {}, "quiz_answers": {}}


def test_study_ai_endpoints_map_model_unavailable_to_503(
    client: TestClient, tmp_path: Path, monkeypatch
):
    monkeypatch.setattr("app.core.config.settings.STORAGE_DIR", str(tmp_path))
    headers = _signup_and_login(client, "study-503@example.com")
    uploaded = _upload_txt(client, headers, "code.txt", "def add(a, b):\n    return a + b\n")
    file_id = uploaded["id"]

    monkeypatch.setattr(
        "app.services.study_intelligence.study_ai_available", lambda _tier: True
    )

    def _boom(*_args, **_kwargs):
        raise ModelUnavailableError("Local AI model is offline.")

    monkeypatch.setattr("app.services.study_intelligence.answer_document_question", _boom)
    monkeypatch.setattr("app.services.study_intelligence.generate_study_pack", _boom)
    monkeypatch.setattr("app.services.study_intelligence.generate_podcast_dialogue", _boom)
    monkeypatch.setattr("app.services.study_intelligence.generate_mermaid_concept_map", _boom)
    monkeypatch.setattr("app.services.study_intelligence.study_code_block", _boom)

    assert (
        client.post(f"/api/files/{file_id}/chat", headers=headers, json={"message": "Explain"}).status_code
        == 503
    )
    assert (
        client.post(f"/api/files/{file_id}/study-pack", headers=headers, json={"num_cards": 1, "num_quiz": 1}).status_code
        == 503
    )
    assert (
        client.post(f"/api/files/{file_id}/podcast", headers=headers, json={"depth": "quick"}).status_code
        == 503
    )
    assert (
        client.post(f"/api/files/{file_id}/concept-map", headers=headers, json={"force": True}).status_code
        == 503
    )
    assert (
        client.post(
            f"/api/files/{file_id}/code-study",
            headers=headers,
            json={"code": "return a + b", "action": "explain"},
        ).status_code
        == 503
    )


def test_content_edit_prunes_orphaned_color_only_highlights_but_keeps_notes(
    client: TestClient, tmp_path: Path, monkeypatch
):
    monkeypatch.setattr("app.core.config.settings.STORAGE_DIR", str(tmp_path))
    headers = _signup_and_login(client, "hl-prune@example.com")
    uploaded = _upload_txt(
        client,
        headers,
        "editable.txt",
        "Alpha paragraph stays intact.\n\nBeta obsolete sentence removed.",
    )
    file_id = uploaded["id"]

    db_gen = app.dependency_overrides[get_db]()
    db = next(db_gen)
    try:
        uf = file_crud.get_file_for_user(db, 1, file_id)
        assert uf is not None and uf.processed_content is not None
        narration_prefs.save_labels(
            uf.processed_content,
            {
                "study_notes": [
                    {
                        "id": "quick-orphan",
                        "mode": "full_text",
                        "quote": "Beta obsolete sentence",
                        "note": "",
                        "color": "sunny",
                    },
                    {
                        "id": "quick-alive",
                        "mode": "full_text",
                        "quote": "Alpha paragraph",
                        "note": "",
                        "color": "mint",
                    },
                    {
                        "id": "quick-other-mode",
                        "mode": "summarize",
                        "quote": "Beta obsolete sentence",
                        "note": "",
                        "color": "coral",
                    },
                    {
                        "id": "written-note",
                        "mode": "full_text",
                        "quote": "Beta obsolete sentence",
                        "note": "Keep this margin note!",
                        "color": "blue",
                    },
                ]
            },
        )
        db.add(uf.processed_content)
        db.commit()
    finally:
        db.close()

    r_edit = client.patch(
        f"/api/files/{file_id}/content",
        headers=headers,
        json={"mode": "full_text", "text": "Alpha paragraph stays intact.\n\nCompletely rewritten second section."},
    )
    assert r_edit.status_code == 200, r_edit.text

    r_notes = client.get(f"/api/files/{file_id}/notes", headers=headers)
    assert r_notes.status_code == 200, r_notes.text
    ids = [n["id"] for n in r_notes.json()["notes"]]
    assert "quick-orphan" not in ids
    assert "quick-alive" in ids
    assert "quick-other-mode" in ids
    assert "written-note" in ids
