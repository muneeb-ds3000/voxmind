"""Tests for upgraded editing capabilities:

1. Orphaned sub-sentence muted phrase pruning when line mutes are empty/unchanged.
2. Full-text edit version history & rollback (while keeping AI /refine/full_text 400).
3. Persistent downstream staleness flags (``full_text_edited_at``,
   ``audio_stale_modes``, ``study_pack_stale``) on ``FileDetail``.
4. Inline selection AI rewrite endpoint (``POST /api/files/{id}/rewrite-selection``).
"""

from __future__ import annotations

from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.tiers import reset_tier_cache
from app.models.enums import OutputMode
from app.services.audio import narration_prefs
from app.services.text_understanding import rewrite as rewrite_service
from tests.test_audio import _extracted_txt, _generate
from tests.test_refinement import _force_tier, _register, _seed_summary


@pytest.fixture(autouse=True)
def _tmp_storage(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path / "storage"))


@pytest.fixture(autouse=True)
def _reset_tier():
    reset_tier_cache()
    yield
    reset_tier_cache()


def test_pruning_phrases_works_without_muted_lines(client: TestClient, monkeypatch):
    """Regression: phrase mutes must prune even when muted_lines is empty or intact."""
    _force_tier(monkeypatch, "A")
    auth = _register(client, "phrase-prune@example.com")
    fid = _extracted_txt(client, auth, "First alpha sentence.\nKeep beta phrase here.")

    put1 = client.put(
        f"/api/files/{fid}/narration/muted",
        headers=auth,
        json={"lines": [], "phrases": ["alpha sentence", "beta phrase"]},
    )
    assert put1.status_code == 200

    # Edit first line only (with zero line mutes stored) -> alpha phrase must drop.
    edit1 = client.patch(
        f"/api/files/{fid}/content",
        headers=auth,
        json={
            "mode": "full_text",
            "text": "First rewritten sentence.\nKeep beta phrase here.",
        },
    )
    assert edit1.status_code == 200

    got1 = client.get(f"/api/files/{fid}/narration/muted", headers=auth).json()
    assert got1["phrases"] == ["beta phrase"]

    # Add an untouched line mute alongside beta phrase, then remove beta phrase.
    put2 = client.put(
        f"/api/files/{fid}/narration/muted",
        headers=auth,
        json={"lines": ["Keep this line intact."], "phrases": ["beta phrase"]},
    )
    assert put2.status_code == 200

    client.patch(
        f"/api/files/{fid}/content",
        headers=auth,
        json={
            "mode": "full_text",
            "text": "Rewrote second line.\nKeep this line intact.",
        },
    )
    got2 = client.get(f"/api/files/{fid}/narration/muted", headers=auth).json()
    assert got2["lines"] == ["keep this line intact."]
    assert got2["phrases"] == []


def test_full_text_version_history_and_restore(client: TestClient, monkeypatch):
    _force_tier(monkeypatch, "A")
    auth = _register(client, "ft-history@example.com")
    fid = _extracted_txt(client, auth, "Initial extracted body paragraph.")

    # Edit full_text twice -> creates baseline (v1) + 2 manual edit turns
    r1 = client.patch(
        f"/api/files/{fid}/content",
        headers=auth,
        json={"mode": "full_text", "text": "Second edited paragraph."},
    )
    assert r1.status_code == 200
    assert r1.json()["full_text_edited_at"] is not None

    client.patch(
        f"/api/files/{fid}/content",
        headers=auth,
        json={"mode": "full_text", "text": "Third edited paragraph."},
    )

    thread = client.get(f"/api/files/{fid}/versions/full_text", headers=auth)
    assert thread.status_code == 200
    data = thread.json()
    assert data["available"] is False  # AI refinement remains disabled for full_text
    assert [t["result"] for t in data["turns"]] == [
        "Initial extracted body paragraph.",
        "Second edited paragraph.",
        "Third edited paragraph.",
    ]
    assert data["turns"][0]["instruction"] is None
    assert data["turns"][1]["instruction"] == "(edited by hand)"

    # Restore back to turn 0 (baseline)
    restored = client.post(
        f"/api/files/{fid}/versions/full_text/restore/0", headers=auth
    )
    assert restored.status_code == 200
    assert restored.json()["current"] == "Initial extracted body paragraph."
    assert restored.json()["turns"][-1]["restored_from_turn_index"] == 0

    detail = client.get(f"/api/files/{fid}", headers=auth).json()
    assert detail["extracted_text"] == "Initial extracted body paragraph."


def test_audio_and_study_pack_staleness_after_edit(client: TestClient, monkeypatch):
    _force_tier(monkeypatch, "A")
    auth = _register(client, "stale-sync@example.com")
    fid = _extracted_txt(client, auth, "Operating systems manage memory and CPU.")

    # Generate audio + study pack
    _generate(client, auth, monkeypatch, fid, mode="full_text")
    mock_pack = (
        '{"flashcards":[{"front":"OS","back":"Manages resources","tag":"Core"}],'
        '"quiz":[{"question":"What does OS manage?","options":["Memory","Cars","Trees","Paint"],'
        '"correct_index":0,"explanation":"OS manages memory."}]}'
    )
    with patch("app.services.study_intelligence._call_llm", return_value=mock_pack):
        pack_res = client.post(f"/api/files/{fid}/study-pack", headers=auth)
        assert pack_res.status_code == 200

    before = client.get(f"/api/files/{fid}", headers=auth).json()
    assert before["audio_stale_modes"] == []
    assert before["study_pack_stale"] is False

    # Edit full_text -> both full_text audio AND study pack become stale persistently
    after_edit = client.patch(
        f"/api/files/{fid}/content",
        headers=auth,
        json={"mode": "full_text", "text": "Operating systems manage GPUs cleanly."},
    ).json()
    assert "full_text" in after_edit["audio_stale_modes"]
    assert after_edit["study_pack_stale"] is True

    # Regenerating audio clears full_text from audio_stale_modes
    _generate(client, auth, monkeypatch, fid, mode="full_text")
    after_regen = client.get(f"/api/files/{fid}", headers=auth).json()
    assert "full_text" not in after_regen["audio_stale_modes"]


def test_rewrite_selection_endpoint(client: TestClient, monkeypatch):
    _force_tier(monkeypatch, "A")
    auth = _register(client, "rewrite-a@example.com")
    other = _register(client, "rewrite-b@example.com")
    fid = _extracted_txt(client, auth, "The tset document contains OCR errrors.")
    _seed_summary(client, auth, monkeypatch, fid, "Summary of document.")

    from app.services.models import ollama_client

    monkeypatch.setattr(ollama_client, "require_ready", lambda model: None)
    monkeypatch.setattr(
        ollama_client,
        "generate_text",
        lambda model, prompt, **kw: "The test document contains OCR errors.",
    )

    res = client.post(
        f"/api/files/{fid}/rewrite-selection",
        headers=auth,
        json={
            "mode": "full_text",
            "selection": "The tset document contains OCR errrors.",
            "instruction": "Fix OCR and spelling errors",
        },
    )
    assert res.status_code == 200
    assert res.json()["rewritten"] == "The test document contains OCR errors."

    # Scope check
    assert (
        client.post(
            f"/api/files/{fid}/rewrite-selection",
            headers=other,
            json={
                "mode": "full_text",
                "selection": "text",
                "instruction": "fix",
            },
        ).status_code
        == 404
    )

    # Tier D check (no LLM)
    _force_tier(monkeypatch, "D")
    tier_d = client.post(
        f"/api/files/{fid}/rewrite-selection",
        headers=auth,
        json={
            "mode": "full_text",
            "selection": "The tset document",
            "instruction": "Fix OCR",
        },
    )
    assert tier_d.status_code == 400
