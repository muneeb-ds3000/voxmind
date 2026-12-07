"""Focused verification tests for all 10 Phase 2A deliverables."""

from __future__ import annotations

import types
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text as sql_text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core import security
from app.core.config import settings
from app.core.tiers import HardwareSignals, Tier, reset_tier_cache
from app.crud import audio as audio_crud
from app.models.enums import OutputMode, ProcessingStatus
from app.models.uploaded_file import UploadedFile
from app.services import job_progress, rag, storage
from app.services.audio.code_narration import prepare_code_for_speech
from app.services.models import ollama_client, registry
from app.services.text_understanding.explain import _explain_num_predict
from app.services.text_understanding.prompts import build_combine_summary_prompt
from app.services.text_understanding.range_slice import slice_for_explain
from app.services.text_understanding.summarize import _num_predict_for_words

PASSWORD = "supersecret"


@pytest.fixture(autouse=True)
def _isolated_env(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path / "storage"))
    monkeypatch.setattr(settings, "MODELS_DIR", str(tmp_path / "models"))
    reset_tier_cache()
    yield
    reset_tier_cache()
    for pc_id in list(job_progress._jobs):  # noqa: SLF001
        job_progress.clear(pc_id)


def _register(client: TestClient, email: str) -> dict[str, str]:
    client.post(
        "/api/auth/signup",
        json={"name": email.split("@")[0], "email": email, "password": PASSWORD},
    )
    tok = client.post(
        "/api/auth/login",
        data={"username": email, "password": PASSWORD},
    ).json()["access_token"]
    return {"Authorization": f"Bearer {tok}"}


# 1. Final combine clipping fix ------------------------------------------------
def test_final_combine_prompt_and_multiplier():
    prompt = build_combine_summary_prompt(
        "Section 1 summary.\n\nSection 2 summary.",
        profile="structured_clean",
        detail_level="balanced",
        format_style="hybrid",
        source_words=500,
    )
    assert "do NOT copy every bullet or minor detail verbatim" in prompt
    assert "never trail off mid-sentence" in prompt
    default_cap = _num_predict_for_words(400, num_ctx=16384, prompt=prompt)
    combine_cap = _num_predict_for_words(
        400, num_ctx=16384, prompt=prompt, multiplier=2.8
    )
    assert combine_cap > default_cap


# 2. Local RAG via SQLite FTS5 BM25 -------------------------------------------
def test_sqlite_fts5_rag_executes_without_python_fallback(monkeypatch):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    db = SessionLocal()
    try:
        assert rag.ensure_fts_table(db) is True

        # Fail immediately if retrieval falls back to the in-memory Python scorer.
        monkeypatch.setattr(
            rag,
            "_python_bm25_rank",
            lambda *args, **kwargs: (_ for _ in ()).throw(
                AssertionError("Must use SQLite FTS5 SQL path, not _python_bm25_rank")
            ),
        )

        filler = " ".join(f"background sentence number {i}." for i in range(180))
        long_doc = (
            "## Page 1\nOverview of distributed consensus protocols.\n\n"
            + filler
            + "\n\n## Page 45\n### Byzantine Quorum\n"
            "The lamport_clock_threshold parameter equals 42 in adversarial rounds.\n\n"
            + filler
        )
        indexed = rag.index_document(
            db, file_id=101, user_id=7, text=long_doc, page_count=50, commit=True
        )
        assert indexed >= 2

        context, rag_used, chunk_count = rag.retrieve_chunks_for_document(
            db,
            file_id=101,
            user_id=7,
            doc_text=long_doc,
            question="What does lamport_clock_threshold equal?",
            max_chars=1800,
            page_count=50,
        )
        assert rag_used is True
        assert 1 <= chunk_count <= indexed
        assert "lamport_clock_threshold" in context
        assert "42" in context

        # Collection-wide retrieval pulls from multiple docs cleanly.
        doc_two = (
            "## Page 1\n### Raft Heartbeat\n"
            "Follower timeout compares lamport_clock_threshold with election jitter.\n\n"
            + filler
        )
        rag.index_document(
            db, file_id=102, user_id=7, text=doc_two, page_count=10, commit=True
        )
        coll_ctx, coll_used, coll_total = rag.retrieve_chunks_for_collection(
            db,
            user_id=7,
            documents=[
                {"file_id": 101, "filename": "byzantine.pdf", "text": long_doc, "page_count": 50},
                {"file_id": 102, "filename": "raft.pdf", "text": doc_two, "page_count": 10},
            ],
            question="Explain lamport_clock_threshold",
            max_total_chars=3600,
        )
        assert coll_used is True
        assert coll_total >= 2
        assert {c["file_id"] for c in coll_ctx} == {101, 102}

        rag.delete_document_index(db, 101, commit=True)
        remaining = db.execute(
            sql_text("SELECT COUNT(*) FROM document_chunks_fts WHERE file_id = 101")
        ).scalar_one()
        assert remaining == 0
    finally:
        db.close()
        engine.dispose()


# 3. Explain scope slicing, code-fence safety, and validation -----------------
def test_explain_range_slice_and_validation(client: TestClient, monkeypatch):
    md = (
        "# Alpha Topic\n\n"
        "Example Python snippet:\n"
        "```python\n"
        "# decorator example comment must not split section\n"
        "def f():\n"
        "    return 1\n"
        "```\n"
        "After-code explanation line.\n\n"
        "# Beta Topic\n\n"
        "Beta body content.\n"
    )
    sliced, label = slice_for_explain(
        extracted_text=md, section_headings=["Alpha Topic"]
    )
    assert "After-code explanation line." in sliced
    assert "Beta body content." not in sliced
    assert "Alpha Topic" in label

    assert 1024 <= _explain_num_predict("hello world " * 40, num_ctx=16384, prompt="p") <= 6144

    # HTTP validation rejects inverted or out-of-bounds page ranges (400).
    sig = HardwareSignals(
        ram_bytes=16 * 1024**3,
        cpu_cores_physical=8,
        cpu_cores_logical=16,
        has_avx2=True,
        usable_gpu=True,
        vram_bytes=16 * 1024**3,
    )
    monkeypatch.setattr("app.core.tiers.detect_hardware", lambda: sig)
    monkeypatch.setattr("app.core.tiers.detection.detect_hardware", lambda: sig)
    headers = _register(client, "explain@example.com")
    up = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("notes.txt", b"## Page 1\nFirst.\n\n## Page 2\nSecond.", "text/plain")},
    )
    assert up.status_code == 201
    file_id = up.json()["id"]

    # Stamp page_count=2 via DB session override.
    db_gen = next(iter(client.app.dependency_overrides.values()))
    db = next(db_gen())
    try:
        uf = db.get(UploadedFile, file_id)
        assert uf is not None and uf.processed_content is not None
        uf.processed_content.page_count = 2
        db.commit()
    finally:
        db.close()

    bad_range = client.post(
        f"/api/files/{file_id}/explain",
        headers=headers,
        json={"page_start": 3, "page_end": 1},
    )
    assert bad_range.status_code == 400


# 4. Opt-in Fast Mode ----------------------------------------------------------
def test_fast_mode_status_toggle_and_ctx_cap(client: TestClient, monkeypatch):
    sig = HardwareSignals(
        ram_bytes=16 * 1024**3,
        cpu_cores_physical=4,
        cpu_cores_logical=8,
        has_avx2=True,
        usable_gpu=False,
        vram_bytes=0,
    )
    monkeypatch.setattr("app.core.tiers.detect_hardware", lambda: sig)
    monkeypatch.setattr("app.core.tiers.detection.detect_hardware", lambda: sig)
    reset_tier_cache()
    headers = _register(client, "fast@example.com")

    installed: list[str] = [settings.OLLAMA_MODEL_TIER_B]
    monkeypatch.setattr(ollama_client, "list_models", lambda host=None: list(installed))

    status_before = client.get("/api/system/fast-mode/status", headers=headers)
    assert status_before.status_code == 200
    assert status_before.json()["eligible"] is True
    assert status_before.json()["available"] is False

    blocked = client.patch(
        "/api/users/me",
        headers=headers,
        json={"name": "fast", "ai_fast_mode": True},
    )
    assert blocked.status_code == 409

    installed.append(settings.OLLAMA_MODEL_TIER_C)
    allowed = client.patch(
        "/api/users/me",
        headers=headers,
        json={"name": "fast", "ai_fast_mode": True},
    )
    assert allowed.status_code == 200
    assert allowed.json()["ai_fast_mode"] is True

    status_after = client.get("/api/system/fast-mode/status", headers=headers)
    assert status_after.json()["available"] is True
    assert status_after.json()["enabled"] is True

    assert registry.is_fast_mode_active() is False
    with registry.fast_mode_scope(True):
        assert registry.is_fast_mode_active() is True
    assert registry.is_fast_mode_active() is False


# 5. Tier A CPU-only confirmation hardening ------------------------------------
def test_tier_a_cpu_only_requires_acknowledgment(client: TestClient, monkeypatch):
    sig = HardwareSignals(
        ram_bytes=32 * 1024**3,
        cpu_cores_physical=8,
        cpu_cores_logical=16,
        has_avx2=True,
        usable_gpu=False,
        vram_bytes=0,
    )
    monkeypatch.setattr("app.core.tiers.detection.detect_hardware", lambda: sig)
    monkeypatch.setattr("app.api.routes.setup.detect_hardware", lambda: sig)
    headers = _register(client, "cpu@example.com")

    no_ack = client.post("/api/system/setup/select", headers=headers, json={"tier": "A"})
    assert no_ack.status_code == 400

    with_ack = client.post(
        "/api/system/setup/select",
        headers=headers,
        json={"tier": "A", "acknowledge_warning": True},
    )
    assert with_ack.status_code == 200
    assert with_ack.json()["selected_tier"] == "A"


# 6. Code narration mode toggle ("ai" vs "fast") -------------------------------
def test_code_narration_fast_mode_skips_llm(client: TestClient, monkeypatch):
    headers = _register(client, "code@example.com")
    ok = client.patch(
        "/api/users/me",
        headers=headers,
        json={"name": "code", "tts_code_narration_mode": "fast"},
    )
    assert ok.status_code == 200
    assert ok.json()["tts_code_narration_mode"] == "fast"

    bad = client.patch(
        "/api/users/me",
        headers=headers,
        json={"name": "code", "tts_code_narration_mode": "turbo"},
    )
    assert bad.status_code == 422

    monkeypatch.setattr(
        ollama_client,
        "generate_text",
        lambda *a, **k: (_ for _ in ()).throw(
            AssertionError("fast code narration must not call Ollama")
        ),
    )
    spoken = prepare_code_for_speech(
        "Intro.\n\n```python\ndef add(a, b):\n    return a + b\n```\n",
        Tier.A,
        mode="fast",
    )
    assert "```" not in spoken
    assert "python" in spoken.lower() or "code" in spoken.lower()


# 7. SHA-256 duplicate upload detection ----------------------------------------
def test_duplicate_sha256_upload_409_and_allow_duplicate(client: TestClient):
    headers = _register(client, "dup@example.com")
    payload = b"Identical file bytes for SHA-256 duplicate check."

    first = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("doc1.txt", payload, "text/plain")},
    )
    assert first.status_code == 201
    first_id = first.json()["id"]

    second = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("doc1-copy.txt", payload, "text/plain")},
    )
    assert second.status_code == 409
    detail = second.json()["detail"]
    assert detail["code"] == "DUPLICATE_FILE"
    assert detail["existing_file"]["id"] == first_id

    forced = client.post(
        "/api/files/upload?allow_duplicate=true",
        headers=headers,
        files={"file": ("doc1-copy.txt", payload, "text/plain")},
    )
    assert forced.status_code == 201
    assert forced.json()["id"] != first_id


# 8. Quant tag pinning & zero-copy alias ---------------------------------------
def test_quant_tag_pinning_and_zero_copy_alias(monkeypatch):
    assert settings.OLLAMA_MODEL_TIER_A == "gemma4:12b-it-q4_K_M"
    assert settings.OLLAMA_MODEL_TIER_B == "qwen3.5:4b-q4_K_M"

    calls: list[tuple[str, str]] = []

    class FakeClient:
        def __init__(self, host: str):
            self.host = host

        def copy(self, source: str, destination: str):
            calls.append((source, destination))

    fake_ollama_mod = types.SimpleNamespace(Client=FakeClient)
    monkeypatch.setitem(__import__("sys").modules, "ollama", fake_ollama_mod)

    ok = ollama_client.alias_from_existing(
        "gemma4:12b-it-q4_K_M",
        installed=["gemma4:12b"],
    )
    assert ok is True
    assert calls == [("gemma4:12b", "gemma4:12b-it-q4_K_M")]


# 9. Scoped media token & audio Range streaming --------------------------------
def test_media_token_rejects_bearer_in_query_and_streams_range(client: TestClient):
    headers = _register(client, "media@example.com")
    bearer = headers["Authorization"].split()[1]

    up = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("clip.txt", b"Audio source text for range test.", "text/plain")},
    )
    file_id = up.json()["id"]

    # Attach a dummy WAV file in isolated storage for stream_audio.
    db_gen = next(iter(client.app.dependency_overrides.values()))
    db = next(db_gen())
    try:
        uf = db.get(UploadedFile, file_id)
        assert uf is not None and uf.processed_content is not None
        wav_rel = f"uploads/{uf.user_id}/{uf.id}/clip.wav"
        wav_abs = storage.absolute_path(wav_rel)
        wav_abs.parent.mkdir(parents=True, exist_ok=True)
        wav_abs.write_bytes(b"RIFF0123456789WAVEfmt ")
        audio_crud.upsert(
            db,
            uf.processed_content.id,
            output_mode=OutputMode.FULL_TEXT,
            file_path=wav_rel,
            duration_seconds=1.0,
            engine="kokoro",
        )
    finally:
        db.close()

    # Raw bearer in ?mt= or ?token= must be rejected with 401.
    assert client.get(f"/api/files/{file_id}/audio?mt={bearer}").status_code == 401
    assert client.get(f"/api/files/{file_id}/audio?token={bearer}").status_code == 401

    mt_res = client.post("/api/auth/media-token", headers=headers)
    assert mt_res.status_code == 200
    mt = mt_res.json()["media_token"]
    claims = security.decode_access_token(mt)
    assert claims["scope"] == "media"

    ranged = client.get(
        f"/api/files/{file_id}/audio?mt={mt}",
        headers={"Range": "bytes=0-9"},
    )
    assert ranged.status_code == 206
    assert ranged.headers["content-range"].startswith("bytes 0-9/")
    assert ranged.content == b"RIFF012345"


# 10. Global job cancellation --------------------------------------------------
def test_global_cancel_endpoint_and_abort_callback(client: TestClient):
    aborted: list[bool] = []
    job_progress.start(888, "Summarizing", total=3)
    with job_progress.job_scope(888):
        job_progress.register_abort(888, lambda: aborted.append(True))
        job_progress.request_cancel(888)
        assert aborted == [True]
        with pytest.raises(job_progress.JobCancelledError):
            job_progress.raise_if_cancelled(888)

    headers = _register(client, "cancel@example.com")
    up = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("work.txt", b"Long document body.", "text/plain")},
    )
    file_id = up.json()["id"]

    db_gen = next(iter(client.app.dependency_overrides.values()))
    db = next(db_gen())
    try:
        uf = db.get(UploadedFile, file_id)
        assert uf is not None and uf.processed_content is not None
        pc_id = uf.processed_content.id
        uf.processed_content.status = ProcessingStatus.SUMMARIZING
        uf.processed_content.error_message = "old error"
        db.commit()
    finally:
        db.close()

    job_progress.start(pc_id, "Summarizing", total=4)
    cancel_active = client.post(f"/api/files/{file_id}/cancel", headers=headers)
    assert cancel_active.status_code == 200
    assert cancel_active.json()["status"] == ProcessingStatus.SUMMARIZING.value
    assert job_progress.is_cancelled(pc_id) is True

    # Without an active in-memory worker (e.g. orphaned state), cancel restores rest state immediately.
    job_progress.clear(pc_id)
    cancel_orphan = client.post(f"/api/files/{file_id}/cancel", headers=headers)
    assert cancel_orphan.status_code == 200
    body = cancel_orphan.json()
    assert body["status"] == ProcessingStatus.EXTRACTED.value
    assert body["error_message"] is None
