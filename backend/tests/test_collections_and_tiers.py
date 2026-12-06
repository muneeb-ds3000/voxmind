"""Tests for Collections, Tier-C gates, Podcast factory routing, dynamic num_ctx,
Kokoro CUDA eviction, audio timings, study progress/export, code-study, and telemetry."""

from __future__ import annotations

import io
import json
import wave

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import settings
from app.core.tiers import HardwareSignals, TierDecision, reset_tier_cache
from app.core.tiers.tier import Tier
from app.db.base import Base
from app.db.session import get_db
from app.main import app
from app.models.enums import FileCategory, FileType, OutputMode, ProcessingStatus
from app.models.processed_content import ProcessedContent
from app.models.uploaded_file import UploadedFile
from app.models.user import User
from app.services import speech_to_text, study_intelligence
from app.services.audio import audio_file, narration_prefs
from app.services.audio.tts import factory as tts_factory
from app.services.audio.tts import kokoro as kokoro_module
from app.services.audio.tts.base import AudioData, ChunkTiming
from app.services.models import ollama_client, runtime

PASSWORD = "StrongPassword123!"


@pytest.fixture(autouse=True)
def _isolate_storage_and_tier(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path / "storage"))
    reset_tier_cache()
    yield
    reset_tier_cache()


@pytest.fixture()
def client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    def _override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _override_get_db
    with TestClient(app) as tc:
        yield tc, TestingSessionLocal
    app.dependency_overrides.clear()
    Base.metadata.drop_all(bind=engine)
    engine.dispose()


def _auth_headers(
    tc: TestClient, SessionLocal, email: str = "student@example.com"
) -> tuple[dict[str, str], int]:
    from app.core.security import hash_password

    with SessionLocal() as db:
        user = User(
            name=email.split("@")[0],
            email=email,
            hashed_password=hash_password(PASSWORD),
            is_active=True,
            is_verified=True,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
        user_id = user.id

    token = tc.post(
        "/api/auth/login",
        data={"username": email, "password": PASSWORD},
    ).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}, user_id


def _upload_sample_txt(tc: TestClient, headers: dict[str, str], name: str = "notes.txt") -> int:
    content = (
        f"# Graph Traversal ({name})\n\n"
        "Breadth-first search explores vertices level by level.\n\n"
        "```python\ndef bfs(graph, start):\n    queue = [start]\n    return queue\n```\n"
    ).encode("utf-8")
    res = tc.post(
        "/api/files/upload",
        files={"file": (name, io.BytesIO(content), "text/plain")},
        headers=headers,
    )
    assert res.status_code == 201
    return int(res.json()["id"])


def test_dynamic_num_ctx_and_kokoro_eviction(monkeypatch):
    monkeypatch.setattr(settings, "OLLAMA_DYNAMIC_NUM_CTX", True)
    assert ollama_client.num_ctx_for_model(settings.OLLAMA_MODEL_TIER_A) == settings.OLLAMA_NUM_CTX_TIER_A
    assert ollama_client.recommended_num_ctx(settings.OLLAMA_MODEL_TIER_A, 1200) == 4096
    assert ollama_client.recommended_num_ctx(settings.OLLAMA_MODEL_TIER_A, 25000) == 12288
    assert ollama_client.recommended_num_ctx(settings.OLLAMA_MODEL_TIER_A, 35000) == 16384
    assert ollama_client.recommended_num_ctx(settings.OLLAMA_MODEL_TIER_A, 120000) == settings.OLLAMA_NUM_CTX_TIER_A

    # Fixed per-device num_ctx (default OLLAMA_DYNAMIC_NUM_CTX=False) avoids reloads.
    monkeypatch.setattr(settings, "OLLAMA_DYNAMIC_NUM_CTX", False)
    monkeypatch.setattr(
        "app.core.tiers.detection.detect_hardware",
        lambda: HardwareSignals(
            ram_bytes=16 * 1024**3,
            cpu_cores_physical=6,
            has_avx2=True,
            usable_gpu=True,
            vram_bytes=16 * 1024**3,
        ),
    )
    reset_tier_cache()
    assert ollama_client.recommended_num_ctx(settings.OLLAMA_MODEL_TIER_A, 1200, tier=Tier.A) == 32768

    # Evict only CUDA Kokoro pipelines, keep CPU ones untouched.
    kokoro_module._PIPELINE_CACHE.clear()
    kokoro_module._PIPELINE_CACHE["a:cuda"] = object()
    kokoro_module._PIPELINE_CACHE["a:cpu"] = object()
    evicted = kokoro_module.evict_cuda_pipelines()
    assert evicted == 1
    assert "a:cuda" not in kokoro_module._PIPELINE_CACHE
    assert "a:cpu" in kokoro_module._PIPELINE_CACHE

    # Evict ALL Kokoro pipelines on strict-sequential profiles.
    evicted_all = kokoro_module.evict_all_pipelines()
    assert evicted_all == 1
    assert kokoro_module._PIPELINE_CACHE == {}

    # Evict Whisper cache cleanly.
    speech_to_text._WHISPER_CACHE["base.en"] = object()
    assert speech_to_text.evict_whisper_cache() == 1
    assert speech_to_text._WHISPER_CACHE == {}


def test_tts_factory_respects_kokoro_device_override(monkeypatch):
    monkeypatch.setattr(settings, "KOKORO_DEVICE", "cpu")
    eng_cpu = tts_factory.get_tts_engine(Tier.A, True, voice="af_bella")
    assert eng_cpu._device == "cpu"

    monkeypatch.setattr(settings, "KOKORO_DEVICE", "auto")
    eng_gpu = tts_factory.get_tts_engine(Tier.A, True, voice="af_bella")
    assert eng_gpu._device == "cuda"
    eng_no_gpu = tts_factory.get_tts_engine(Tier.A, False, voice="af_bella")
    assert eng_no_gpu._device == "cpu"


def test_podcast_synthesis_uses_factory_and_runtime(monkeypatch):
    seen_args: list[tuple[Tier, bool, str | None]] = []

    class _FakePodcastTTS:
        name = "fake_kokoro"
        sample_rate = 16000

        def __init__(self):
            self.voices: list[str] = []

        def set_voice(self, v: str):
            self.voices.append(v)

        def synthesize(self, text: str) -> AudioData:
            return AudioData(pcm=b"\x01\x00" * 800, sample_rate=16000)

        def close(self):
            pass

    fake = _FakePodcastTTS()
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "A")

    def _fake_get_tts(tier, gpu, voice=None):
        seen_args.append((tier, gpu, voice))
        return fake

    monkeypatch.setattr(tts_factory, "get_tts_engine", _fake_get_tts)
    monkeypatch.setattr(runtime, "should_keep_resident", lambda *a, **k: False)
    runtime.reset_runtime()

    combined, enriched, total_dur = study_intelligence.synthesize_podcast_audio(
        [
            {"speaker": "Alex", "line": "Welcome back to VoxMind."},
            {"speaker": "Jordan", "line": "Let's cover graph traversal."},
        ],
        duo="bella_michael",
    )
    assert len(seen_args) == 1
    assert seen_args[0][0] is Tier.A
    assert len(enriched) == 2
    assert total_dur > 0
    assert len(combined.pcm) > 0
    assert fake.voices == ["af_bella", "am_michael"]
    runtime.reset_runtime()


def test_tier_d_gates_all_study_ai_endpoints(client, monkeypatch):
    tc, SessionLocal = client
    headers, _ = _auth_headers(tc, SessionLocal)
    fid = _upload_sample_txt(tc, headers)

    # Ensure Ollama is never touched when Tier D is active.
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "D")
    reset_tier_cache()
    monkeypatch.setattr(
        ollama_client,
        "list_models",
        lambda *a, **k: pytest.fail("Tier D must not scan Ollama models"),
    )

    col_res = tc.post("/api/collections", json={"name": "Algorithms"}, headers=headers)
    assert col_res.status_code == 201
    cid = col_res.json()["id"]

    assert tc.post(f"/api/files/{fid}/chat", json={"message": "hi"}, headers=headers).status_code == 400
    assert tc.post(f"/api/files/{fid}/study-pack", headers=headers).status_code == 400
    assert tc.get(f"/api/files/{fid}/study-pack", headers=headers).status_code == 400
    assert tc.post(f"/api/files/{fid}/podcast", headers=headers).status_code == 400
    assert tc.post(f"/api/files/{fid}/concept-map", headers=headers).status_code == 400
    assert (
        tc.post(
            f"/api/files/{fid}/code-study",
            json={"code": "print(1)", "action": "explain"},
            headers=headers,
        ).status_code
        == 400
    )
    assert (
        tc.post(
            f"/api/collections/{cid}/chat",
            json={"question": "Summarize"},
            headers=headers,
        ).status_code
        == 400
    )

    # Reading an already-cached study pack MUST still work on Tier D.
    with SessionLocal() as db:
        uf = db.get(UploadedFile, fid)
        assert uf and uf.processed_content
        uf.processed_content.narration_labels = json.dumps(
            {
                "study_pack": {
                    "flashcards": [{"front": "Q1", "back": "A1", "tag": "Core"}],
                    "quiz": [
                        {
                            "question": "Q?",
                            "options": ["a", "b", "c", "d"],
                            "correct_index": 0,
                            "explanation": "Exp",
                        }
                    ],
                }
            }
        )
        db.commit()

    cached_res = tc.get(f"/api/files/{fid}/study-pack", headers=headers)
    assert cached_res.status_code == 200
    assert cached_res.json()["flashcards"][0]["front"] == "Q1"


def test_collections_crud_chat_and_isolation(client, monkeypatch):
    tc, SessionLocal = client
    headers1, _ = _auth_headers(tc, SessionLocal, "u1@example.com")
    headers2, _ = _auth_headers(tc, SessionLocal, "u2@example.com")
    f1 = _upload_sample_txt(tc, headers1, "lec1.txt")
    f2 = _upload_sample_txt(tc, headers1, "lec2.txt")

    c_res = tc.post(
        "/api/collections",
        json={"name": "CS-301", "color": "#2563EB", "description": "Algorithms"},
        headers=headers1,
    )
    assert c_res.status_code == 201
    cid = c_res.json()["id"]

    # Duplicate name for same user -> 409
    assert tc.post("/api/collections", json={"name": "cs-301"}, headers=headers1).status_code == 409

    # Another user cannot see or mutate user1's collection
    assert tc.patch(f"/api/collections/{cid}", json={"name": "Stolen"}, headers=headers2).status_code == 404
    assert tc.delete(f"/api/collections/{cid}", headers=headers2).status_code == 404

    # Assign single & bulk
    assign_res = tc.patch(
        f"/api/files/{f1}/collection",
        json={"collection_id": cid},
        headers=headers1,
    )
    assert assign_res.status_code == 200
    assert assign_res.json()["collection_id"] == cid

    bulk_res = tc.post(
        "/api/collections/bulk-assign",
        json={"file_ids": [f1, f2], "collection_id": cid},
        headers=headers1,
    )
    assert bulk_res.status_code == 200
    assert bulk_res.json()["updated"] == 2

    list_res = tc.get("/api/collections", headers=headers1)
    assert list_res.status_code == 200
    assert list_res.json()[0]["file_count"] == 2

    # Collection chat on Tier A with mocked LLM
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "A")
    reset_tier_cache()
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(
        ollama_client,
        "generate_text",
        lambda *a, **k: "Breadth-first search is explained in [lec1.txt].",
    )
    chat_res = tc.post(
        f"/api/collections/{cid}/chat",
        json={"question": "How does BFS work?"},
        headers=headers1,
    )
    assert chat_res.status_code == 200
    body = chat_res.json()
    assert "lec1.txt" in body["answer"]
    assert body["doc_count"] == 2
    assert any(c["filename"] == "lec1.txt" for c in body["citations"])

    # Deleting collection keeps files intact as unfiled
    assert tc.delete(f"/api/collections/{cid}", headers=headers1).status_code == 204
    file_detail = tc.get(f"/api/files/{f1}", headers=headers1).json()
    assert file_detail["collection_id"] is None


def test_study_progress_export_concept_map_code_study_audio_timings_and_stt(
    client, monkeypatch, tmp_path
):
    tc, SessionLocal = client
    headers, _ = _auth_headers(tc, SessionLocal, "pro@example.com")
    fid = _upload_sample_txt(tc, headers, "algo.txt")

    monkeypatch.setattr(settings, "TIER_OVERRIDE", "A")
    reset_tier_cache()
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)

    def _mock_generate(model, prompt, **kwargs):
        if "VALID JSON format" in prompt:
            return json.dumps(
                {
                    "flashcards": [
                        {"front": "What does BFS use?", "back": "A FIFO queue.", "tag": "Graphs"}
                    ],
                    "quiz": [
                        {
                            "question": "Which structure powers BFS?",
                            "options": ["Queue", "Stack", "Heap", "Tree"],
                            "correct_index": 0,
                            "explanation": "BFS processes neighbors level-by-level in FIFO order.",
                        }
                    ],
                }
            )
        if "MERMAID FLOWCHART" in prompt:
            return 'flowchart TD\n  Start["Init queue"] --> Done["Return queue"]'
        if "MERMAID DIAGRAM" in prompt:
            return 'flowchart TD\n  BFS["Breadth-First Search"] --> Queue["FIFO Queue"]'
        return "**What It Does**: Initializes a queue."

    monkeypatch.setattr(ollama_client, "generate_text", _mock_generate)

    # Finished audio job_progress from an earlier run must NOT leak into Concept Map
    from app.services import job_progress
    from app.models.uploaded_file import UploadedFile

    with SessionLocal() as db:
        pc_id = db.get(UploadedFile, fid).processed_content.id
    job_progress.start(pc_id, "Generating audio", total=10)
    job_progress.advance(pc_id, 10)
    job_progress.finish(pc_id)

    # Concept Map: 404 before generation, then cached on POST & subsequent GET
    assert tc.get(f"/api/files/{fid}/concept-map", headers=headers).status_code == 404
    cm_post = tc.post(f"/api/files/{fid}/concept-map", headers=headers)
    assert cm_post.status_code == 200
    assert "BFS" in cm_post.json()["mermaid"]
    cm_get = tc.get(f"/api/files/{fid}/concept-map", headers=headers)
    assert cm_get.status_code == 200
    assert cm_get.json()["mermaid"] == cm_post.json()["mermaid"]
    # Replaced finished audio progress with finished concept map progress
    cur_prog = job_progress.get(pc_id)
    assert cur_prog is None or cur_prog.stage != "Generating audio"

    # Code Study (explain + flowchart)
    cs_exp = tc.post(
        f"/api/files/{fid}/code-study",
        json={"code": "def bfs(): pass", "language": "python", "action": "explain"},
        headers=headers,
    )
    assert cs_exp.status_code == 200
    assert "queue" in cs_exp.json()["explanation"].lower()

    cs_flow = tc.post(
        f"/api/files/{fid}/code-study",
        json={"code": "def bfs(): pass", "language": "python", "action": "flowchart"},
        headers=headers,
    )
    assert cs_flow.status_code == 200
    assert "flowchart TD" in cs_flow.json()["mermaid"]

    # Study Pack generation, SM-2 progress persistence & Markdown export
    sp_res = tc.post(f"/api/files/{fid}/study-pack", headers=headers)
    assert sp_res.status_code == 200
    assert sp_res.json()["is_fallback"] is False

    prog_res = tc.put(
        f"/api/files/{fid}/study-pack/progress",
        json={"card_index": 0, "rating": "good", "quiz_index": 0, "selected_index": 1, "is_correct": False},
        headers=headers,
    )
    assert prog_res.status_code == 200
    prog = prog_res.json()
    assert prog["card_ratings"]["0"]["interval_days"] == 1
    assert prog["quiz_answers"]["0"]["is_correct"] is False

    md_res = tc.get(f"/api/files/{fid}/study-pack/export?format=markdown", headers=headers)
    assert md_res.status_code == 200
    assert "# Study Pack — algo" in md_res.text

    docx_res = tc.get(f"/api/files/{fid}/study-pack/export?format=docx", headers=headers)
    assert docx_res.status_code == 200
    assert "wordprocessingml.document" in docx_res.headers["content-type"]
    assert docx_res.content[:2] == b"PK"

    # Audio read-along timing capture + endpoint
    class _ChunkFakeTTS:
        name = "kokoro"
        sample_rate = 16000

        def synthesize(self, text: str) -> AudioData:
            return AudioData(
                pcm=b"\x01\x00" * 16000,
                sample_rate=16000,
                timings=(ChunkTiming(text="Sentence A", start_time=0.0, end_time=1.0),),
            )

    out_wav = tmp_path / "test.wav"
    name, dur, timings = audio_file.render_with_timings(_ChunkFakeTTS(), "Sentence A", out_wav)
    assert name == "kokoro" and dur == pytest.approx(1.0, abs=0.01)
    assert timings == [{"text": "Sentence A", "start": 0.0, "end": 1.0}]

    # Transcribe validation (rejects corrupt WAV) + mocked STT check
    bad_stt = tc.post(
        "/api/system/transcribe",
        files={"file": ("bad.wav", io.BytesIO(b"not-a-wav"), "audio/wav")},
        headers=headers,
    )
    assert bad_stt.status_code == 503

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x00\x00" * 1600)
    monkeypatch.setattr(
        speech_to_text,
        "transcribe_wav_bytes",
        lambda b: ("What is BFS", "windows-speech-offline"),
    )
    good_stt = tc.post(
        "/api/system/transcribe",
        files={"file": ("query.wav", io.BytesIO(buf.getvalue()), "audio/wav")},
        headers=headers,
    )
    assert good_stt.status_code == 200
    assert good_stt.json() == {"text": "What is BFS", "engine": "windows-speech-offline"}


def test_audio_generation_unloads_llm_on_strict_sequential_profile(client, monkeypatch, tmp_path):
    """On strict_sequential profiles (e.g. 16 GB CPU-only Tier B laptop), audio
    generation must unload the Ollama LLM before loading Kokoro."""
    from app.services.audio import pipeline as audio_pipeline

    tc, SessionLocal = client
    headers, _ = _auth_headers(tc, SessionLocal, "seq@example.com")
    fid = _upload_sample_txt(tc, headers, "seq_notes.txt")

    # Isolate MODELS_DIR and TIER_OVERRIDE so host selection.json doesn't override detection
    monkeypatch.setattr(settings, "MODELS_DIR", str(tmp_path / "models"))
    monkeypatch.setattr(settings, "TIER_OVERRIDE", None)
    # Simulate Intel i5-1145G7 16 GB CPU-only laptop -> Tier B with strict_sequential=True
    monkeypatch.setattr(
        "app.core.tiers.detection.detect_hardware",
        lambda: HardwareSignals(
            ram_bytes=16 * 1024**3,
            cpu_cores_physical=4,
            has_avx2=True,
            usable_gpu=False,
            vram_bytes=0,
        ),
    )
    reset_tier_cache()

    call_order: list[tuple[str, str]] = []
    monkeypatch.setattr(
        ollama_client,
        "unload_model",
        lambda model: call_order.append(("unload", model)),
    )

    class _FakeSequentialTTS:
        name = "kokoro"
        sample_rate = 16000

        def synthesize(self, text: str) -> AudioData:
            return AudioData(pcm=b"\x01\x00" * 1600, sample_rate=16000, timings=())

        def close(self) -> None:
            pass

    def _fake_get_tts(tier, usable_gpu, voice=None):
        call_order.append(("load_tts", f"{tier.value}:{usable_gpu}"))
        return _FakeSequentialTTS()

    monkeypatch.setattr(tts_factory, "get_tts_engine", _fake_get_tts)

    with SessionLocal() as db:
        pc_id = db.get(UploadedFile, fid).processed_content.id

    audio_pipeline.run_audio_generation(SessionLocal.kw["bind"], pc_id, OutputMode.FULL_TEXT)

    assert call_order[0] == ("unload", settings.OLLAMA_MODEL_TIER_B)
    assert call_order[1][0] == "load_tts"


def test_rewrite_anchor_uses_tier_a_budget(monkeypatch):
    """Tier A should anchor rewrite prompts with 36,000 chars instead of truncating at 12,000."""
    from app.services.text_understanding.rewrite import build_rewrite_prompt

    monkeypatch.setattr(
        "app.core.tiers.detection.detect_hardware",
        lambda: HardwareSignals(
            ram_bytes=16 * 1024**3,
            cpu_cores_physical=6,
            has_avx2=True,
            usable_gpu=True,
            vram_bytes=16 * 1024**3,
        ),
    )
    reset_tier_cache()

    long_source = "A" * 25_000
    prompt_a = build_rewrite_prompt(
        source=long_source,
        selection="AAAA",
        instruction="Clarify",
        mode=OutputMode.FULL_TEXT,
        tier=Tier.A,
    )
    prompt_c = build_rewrite_prompt(
        source=long_source,
        selection="AAAA",
        instruction="Clarify",
        mode=OutputMode.FULL_TEXT,
        tier=Tier.C,
    )
    assert "A" * 24_000 in prompt_a
    # Tier C uses a smaller budget (12,000 chars) so the 25,000-char source gets anchored/truncated.
    assert len(prompt_c) < len(prompt_a)


def test_tier_c_allows_study_pack_explain_and_diagram_generate(client, monkeypatch):
    """Tier C (qwen3.5:2b-q4_K_M) supports Study Pack, Explain, and Diagram Generate."""
    tc, SessionLocal = client
    headers, _ = _auth_headers(tc, SessionLocal, "tierc@example.com")
    fid = _upload_sample_txt(tc, headers, "compact.txt")

    monkeypatch.setattr(settings, "TIER_OVERRIDE", "C")
    reset_tier_cache()
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)

    seen_models: list[str] = []

    def _mock_generate(model, prompt, **kwargs):
        seen_models.append(model)
        if "VALID JSON format" in prompt and "flashcards" in prompt:
            return json.dumps(
                {
                    "flashcards": [
                        {"front": "What does BFS use?", "back": "FIFO queue", "tag": "Algo"}
                    ],
                    "quiz": [
                        {
                            "question": "BFS data structure?",
                            "options": ["Queue", "Stack", "Heap", "Set"],
                            "correct_index": 0,
                            "explanation": "Uses a FIFO queue.",
                        }
                    ],
                }
            )
        if '"nodes"' in prompt and '"edges"' in prompt:
            return json.dumps(
                {
                    "title": "BFS Flow",
                    "direction": "LR",
                    "nodes": [
                        {"id": "n1", "label": "Start", "kind": "start", "group": "BFS"},
                        {"id": "n2", "label": "Queue", "kind": "process", "group": "BFS"},
                    ],
                    "edges": [{"source": "n1", "target": "n2", "label": "push", "style": "solid"}],
                }
            )
        return "Plain language explanation."

    monkeypatch.setattr(ollama_client, "generate_text", _mock_generate)
    monkeypatch.setattr("app.api.routes.files.run_explain", lambda *a, **k: None)

    explain_res = tc.post(f"/api/files/{fid}/explain", headers=headers)
    assert explain_res.status_code == 200

    # Reset status back to COMPLETED so study-pack/diagram don't hit 409 from mocked run_explain
    with SessionLocal() as db:
        uf = db.get(UploadedFile, fid)
        uf.processed_content.status = ProcessingStatus.COMPLETED
        db.commit()

    sp_res = tc.post(f"/api/files/{fid}/study-pack", headers=headers)
    assert sp_res.status_code == 200
    assert sp_res.json()["is_fallback"] is False

    diag_res = tc.post(
        f"/api/files/{fid}/diagram/generate",
        json={"diagram_type": "flowchart", "prompt": "BFS", "direction": "LR"},
        headers=headers,
    )
    assert diag_res.status_code == 200
    assert diag_res.json()["title"] == "BFS Flow"
    assert all(m == settings.OLLAMA_MODEL_TIER_C for m in seen_models)

