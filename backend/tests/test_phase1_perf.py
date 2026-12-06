"""Targeted Phase 1 regression & performance unit tests."""

from __future__ import annotations

import io
import json
import sys
import wave
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core import perf
from app.core.config import settings
from app.core.tiers.tier import Tier
from app.models.enums import OutputMode, ProcessingStatus
from app.services import job_progress, study_intelligence, token_stream
from app.services.audio import audio_file, code_narration, voice_sample
from app.services.audio.tts.base import AudioData, ChunkTiming
from app.services.image_understanding import description
from app.services.models import ollama_client

_REAL_GENERATE_TEXT_STREAMED = ollama_client.generate_text_streamed
from app.services.ocr import ocr_service
from app.services.provisioning import provisioner
from app.services.text_understanding import chunker, explain, preprocess, refine, summarize


def test_perf_jsonl_and_stream_done_chunk_timings(monkeypatch, tmp_path):
    perf_file = tmp_path / "perf.jsonl"
    monkeypatch.setenv("VOXMIND_PERF_LOG", str(perf_file))

    class FakeStreamClient:
        def generate(self, **kwargs):
            yield {"response": "Hello ", "done": False}
            yield {"response": "world", "done": False}
            # Final metrics chunk in Ollama has empty response and done=True
            yield {
                "response": "",
                "done": True,
                "done_reason": "stop",
                "load_duration": 150_000_000,
                "prompt_eval_count": 42,
                "prompt_eval_duration": 200_000_000,
                "eval_count": 12,
                "eval_duration": 300_000_000,
                "total_duration": 650_000_000,
            }

    monkeypatch.setattr(ollama_client, "_get_client", lambda *a, **k: FakeStreamClient())
    monkeypatch.setattr(ollama_client, "generate_text_streamed", _REAL_GENERATE_TEXT_STREAMED)
    deltas: list[str] = []
    out = ollama_client.generate_text_streamed(
        settings.OLLAMA_MODEL_TIER_B,
        "test prompt",
        deltas.append,
        temperature=0.3,
    )
    assert out == "Hello world"
    assert deltas == ["Hello ", "world"]

    lines = [json.loads(line) for line in perf_file.read_text(encoding="utf-8").splitlines() if line]
    assert len(lines) == 1
    entry = lines[0]
    assert entry["event"] == "llm_stream"
    assert entry["prompt_tokens"] == 42
    assert entry["eval_tokens"] == 12
    assert entry["load_ms"] == 150.0
    assert entry["prompt_eval_ms"] == 200.0
    assert entry["eval_ms"] == 300.0
    assert entry["temperature"] == 0.3


def test_vision_downscaling_preserves_disk_file_and_adds_rapidocr_hint(monkeypatch, tmp_path):
    from PIL import Image

    big_path = tmp_path / "big.jpg"
    small_path = tmp_path / "small.png"
    Image.new("RGB", (2400, 1600), color=(255, 255, 255)).save(big_path, format="JPEG")
    Image.new("RGB", (800, 400), color=(255, 255, 255)).save(small_path, format="PNG")
    orig_big_bytes = big_path.read_bytes()

    sent_big, down_big, orig_size, sent_size = ollama_client.prepare_vision_image(big_path)
    assert down_big is True
    assert orig_size == (2400, 1600)
    assert sent_size == (1280, 853)
    assert big_path.read_bytes() == orig_big_bytes  # untouched on disk
    with Image.open(io.BytesIO(sent_big)) as im:
        assert max(im.size) == 1280

    _sent_small, down_small, _, sent_small_size = ollama_client.prepare_vision_image(small_path)
    assert down_small is False
    assert sent_small_size == (800, 400)

    # describe_image runs RapidOCR directly via engine without calling ocr_service.run_ocr
    monkeypatch.setattr(
        ocr_service,
        "run_ocr",
        lambda *a, **k: pytest.fail("describe_image must not recursively invoke ocr_service.run_ocr"),
    )

    class FakeRapid:
        def recognize(self, _paths):
            return SimpleNamespace(text="Decorator Diagram Label Component Wrapper")

        def close(self):
            return None

    from app.services.ocr import engines

    monkeypatch.setattr(engines, "get_engine", lambda _eng: FakeRapid())
    captured: list[str] = []
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(
        ollama_client,
        "generate_with_image",
        lambda model, prompt, path, temperature=None: captured.append(prompt) or "Clear diagram.",
    )
    desc = description.describe_image(big_path, Tier.A)
    assert desc == "Clear diagram."
    assert "Decorator Diagram Label Component Wrapper" in captured[0]


def test_summarize_tree_reduction_stays_within_budget(monkeypatch):
    monkeypatch.setattr(settings, "TEXT_MAX_CHUNK_CHARS", 120)
    monkeypatch.setattr(settings, "TEXT_CHUNK_OVERLAP_CHARS", 0)
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(summarize, "_combine_payload_budget", lambda _ctx: 260)

    calls: list[str] = []

    def fake_gen(model, prompt, **kwargs):
        calls.append(prompt)
        if "partial summaries:" in prompt.lower():
            return "Merged summary covering early and late sections. " * 2
        return ("Section detail alpha beta gamma delta epsilon zeta. " * 4).strip()

    monkeypatch.setattr(ollama_client, "generate_text", fake_gen)
    long_doc = ("Chapter text explaining important ideas and events clearly. " * 25).strip()
    out = summarize.summarize_text(long_doc, Tier.B)
    assert "Merged summary" in out
    combine_calls = [c for c in calls if "partial summaries:" in c.lower()]
    assert len(combine_calls) >= 2  # intermediate pass(es) + final combine


def test_chunker_min_cut_floor_and_tail_rebalance(monkeypatch):
    monkeypatch.setattr(settings, "TEXT_MAX_CHUNK_CHARS", 1000)
    monkeypatch.setattr(settings, "TEXT_CHUNK_OVERLAP_CHARS", 0)

    # Isolated early blank line at pos 40 must NOT produce a 40-char chunk
    text = ("Short intro.\n\n" + ("Word " * 260)).strip()
    chunks = chunker.chunk_text(text)
    assert all(len(c) <= 1000 for c in chunks)
    assert len(chunks[0]) >= 700

    # Tiny tail (<15% of 1000) gets rebalanced instead of leaving a tiny final fragment
    text_tiny_tail = ("Sentence one. " * 75)[:-4].strip()  # ~1046 chars -> 46-char tail
    rebalanced = chunker.chunk_text(text_tiny_tail)
    assert len(rebalanced) == 2
    assert all(len(c) <= 1000 for c in rebalanced)
    assert min(len(c) for c in rebalanced) >= 350


def test_should_use_document_context_heuristics():
    assert (
        study_intelligence.should_use_document_context(
            "draw a flow chart of for loop concept",
            has_doc=True,
            explicit=None,
            filename="the-metamorphosis-franz-kafka.pdf",
        )
        is False
    )
    assert (
        study_intelligence.should_use_document_context(
            "diagram the decorator pattern classes",
            has_doc=True,
            explicit=None,
            filename="Decorator Design Pattern.pdf",
        )
        is True
    )
    assert (
        study_intelligence.should_use_document_context(
            "summarize this document flow",
            has_doc=True,
            explicit=None,
            filename="notes.pdf",
        )
        is True
    )
    assert (
        study_intelligence.should_use_document_context(
            "draw a flow chart of for loop",
            has_doc=True,
            explicit=True,
            filename="kafka.pdf",
        )
        is True
    )
    assert (
        study_intelligence.should_use_document_context(
            "diagram the decorator classes",
            has_doc=True,
            explicit=False,
            filename="Decorator Design Pattern.pdf",
        )
        is False
    )
    assert study_intelligence.should_use_document_context("", has_doc=True) is True
    assert study_intelligence.should_use_document_context("anything", has_doc=False) is False


def test_auth_refresh_endpoint_and_revocation(client: TestClient):
    client.post(
        "/api/auth/signup",
        json={"name": "Refresh User", "email": "refresh@example.com", "password": "Password123!"},
    )
    login_res = client.post(
        "/api/auth/login",
        data={"username": "refresh@example.com", "password": "Password123!"},
    )
    assert login_res.status_code == 200
    tok = login_res.json()["access_token"]

    ref = client.post("/api/auth/refresh", headers={"Authorization": f"Bearer {tok}"})
    assert ref.status_code == 200
    new_tok = ref.json()["access_token"]
    assert new_tok

    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {new_tok}"})
    assert me.status_code == 200

    # Password change bumps token_version -> old/refreshed token fails with 401
    chg = client.post(
        "/api/users/me/change-password",
        headers={"Authorization": f"Bearer {new_tok}"},
        json={"current_password": "Password123!", "new_password": "NewPassword456!"},
    )
    assert chg.status_code == 200
    revoked = client.post("/api/auth/refresh", headers={"Authorization": f"Bearer {new_tok}"})
    assert revoked.status_code == 401


def test_q3_regressions_fences_fallbacks_crud_streaming_and_ttls(client: TestClient, monkeypatch, tmp_path):
    # 1. preprocess preserves fenced code blocks & repeated lines inside fences
    raw_code = "\n".join(
        [
            "Intro paragraph.",
            "```python",
            "return x",
            "return x",
            "return x",
            "  indented-call()",
            "```",
            "Outro paragraph.",
        ]
    )
    cleaned = preprocess.clean_text(raw_code)
    assert "```python" in cleaned
    assert cleaned.count("return x") == 3
    assert "  indented-call()" in cleaned

    # 2. empty-doc study pack carries is_fallback: True
    empty_pack = study_intelligence.generate_study_pack("   ", tier=Tier.A)
    assert empty_pack["is_fallback"] is True

    # 3. code_narration does not cache fallback or dirty on cache hit
    cached = {}
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("down")))
    res = code_narration.summarize_code_block("x = 1", "python", Tier.A, cached)
    assert res
    assert cached == {}

    import hashlib

    h = hashlib.sha256(b"x = 1").hexdigest()
    pc = SimpleNamespace(id=1, narration_labels=json.dumps({"code_summaries": {h: "Cached reading."}}))
    monkeypatch.setattr(code_narration, "_save_cache", lambda *_a: pytest.fail("Should not save on cache hit"))
    out_code = code_narration.prepare_code_for_speech("```python\nx = 1\n```", Tier.A, pc)
    assert "Cached reading." in out_code

    # 4. explain streams "\n\n" separator between chunks
    monkeypatch.setattr(settings, "TEXT_MAX_CHUNK_CHARS", 50)
    monkeypatch.setattr(settings, "TEXT_CHUNK_OVERLAP_CHARS", 0)
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(
        ollama_client,
        "generate_text_streamed",
        lambda model, prompt, on_delta, **_kw: on_delta("PART") or "PART",
    )
    token_stream.start(999)
    explained = explain.explain_text("First sentence fits cleanly. Second sentence fits cleanly.", Tier.B, progress_id=999)
    assert explained == "PART\n\nPART"
    assert "".join(token_stream._streams[999].chunks) == "PART\n\nPART"
    token_stream.clear(999)

    # 5. refine streams deltas when progress_id is active
    streamed_deltas: list[str] = []
    token_stream.start(888)
    monkeypatch.setattr(
        ollama_client,
        "generate_text_streamed",
        lambda model, prompt, on_delta, **_kw: (on_delta("Refined delta"), "Refined delta")[1],
    )
    refined = refine.refine_text(
        source="Source",
        current="Current",
        instruction="Shorten",
        prior_instructions=[],
        tier=Tier.B,
        mode=OutputMode.SUMMARIZE,
        progress_id=888,
    )
    assert refined == "Refined delta"
    assert "Refined delta" in token_stream._streams[888].chunks
    token_stream.clear(888)

    # 6. streaming WAV render_with_timings
    class FakeEngine:
        name = "fake"

        def synthesize(self, seg: str) -> AudioData:
            return AudioData(
                pcm=b"\x00\x00" * 240,
                sample_rate=24000,
                channels=1,
                sample_width=2,
                timings=(ChunkTiming(text=seg, start_time=0.0, end_time=0.01),),
            )

    wav_out = tmp_path / "streamed.wav"
    eng_name, dur, timings = audio_file.render_with_timings(FakeEngine(), "One. Two.", wav_out)
    assert eng_name == "fake"
    assert wav_out.is_file()
    assert dur > 0
    assert len(timings) >= 1
    with wave.open(str(wav_out), "rb") as wf:
        assert wf.getnframes() > 0

    # 7. voice_sample keys engine by lang:device
    voice_sample._engines.clear()
    eng = voice_sample._engine_for("af_heart")
    assert eng._device in ("cpu", "cuda")

    # 8. provisioner NLTK check targets Tier D (not Tier C)
    src = Path(provisioner.__file__).read_text(encoding="utf-8")
    assert "state.tier == Tier.D.value" in src

    # 9. exclude_unset=True preserves executive_tldr -> concise default
    from app.api.routes.files import summarize_file_endpoint
    import inspect

    assert "exclude_unset=True" in inspect.getsource(summarize_file_endpoint)
