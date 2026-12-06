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
from app.services.text_understanding import chunker, explain, preprocess, prompts, refine, summarize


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
    combine_predicts: list[int | None] = []

    def fake_gen(model, prompt, **kwargs):
        calls.append(prompt)
        if "partial summaries:" in prompt.lower():
            combine_predicts.append(kwargs.get("num_predict"))
            return "Merged summary covering early and late sections. " * 2
        return ("Section detail alpha beta gamma delta epsilon zeta. " * 4).strip()

    monkeypatch.setattr(ollama_client, "generate_text", fake_gen)
    long_doc = ("Chapter text explaining important ideas and events clearly. " * 25).strip()
    out = summarize.summarize_text(long_doc, Tier.B)
    assert "Merged summary" in out
    combine_calls = [c for c in calls if "partial summaries:" in c.lower()]
    assert len(combine_calls) >= 2  # intermediate pass(es) + final combine
    assert all(isinstance(n, int) and n > 0 for n in combine_predicts)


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


def test_phase1_1_summarize_chunking_prompt_pct_and_convergence_guard(monkeypatch, tmp_path):
    # 1. Long-book prompt omits contradictory "% of original" while short doc keeps it
    long_prompt = prompts.build_summarize_prompt(
        "Sample book text",
        profile="structured_clean",
        detail_level="balanced",
        format_style="hybrid",
        source_words=22000,
    )
    assert "Length: Balanced coverage." in long_prompt
    assert "~35–45% of original" not in long_prompt
    assert "600–900 words" in long_prompt

    short_prompt = prompts.build_summarize_prompt(
        "Sample short text",
        profile="structured_clean",
        detail_level="balanced",
        format_style="hybrid",
        source_words=1000,
    )
    assert "~35–45% of original" in short_prompt

    # 2. 16 GB 4-core Tier B uses 26K chunking for Summarize and keeps 12K for Explain
    from app.core.tiers.detection import HardwareSignals
    from app.core.tiers.profile import compute_runtime_profile

    sig_laptop = HardwareSignals(
        ram_bytes=int(15.8 * 1024**3),
        cpu_cores_physical=4,
        cpu_cores_logical=8,
        has_avx2=True,
        usable_gpu=False,
    )
    prof_laptop = compute_runtime_profile(sig_laptop, Tier.B)
    monkeypatch.setattr(chunker, "get_active_profile", lambda *_a, **_k: prof_laptop)
    monkeypatch.setattr(settings, "TEXT_MAX_CHUNK_CHARS", 12000)
    with chunker.tier_chunk_scope(Tier.B, task="summarize"):
        assert chunker.effective_max_chunk_chars() == 26000
    with chunker.tier_chunk_scope(Tier.B):
        assert chunker.effective_max_chunk_chars() == 12000

    # 3. Convergence guard stops non-shrinking intermediate combine after pass 1 & job_progress tracks total
    perf_file = tmp_path / "perf_guard.jsonl"
    monkeypatch.setenv("VOXMIND_PERF_LOG", str(perf_file))
    monkeypatch.setattr(settings, "TEXT_MAX_CHUNK_CHARS", 120)
    monkeypatch.setattr(settings, "TEXT_CHUNK_OVERLAP_CHARS", 0)
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(summarize, "_combine_payload_budget", lambda _ctx: 220)

    pid = 777
    job_progress.start(pid, "Summarizing", total=1)

    def non_shrinking_gen(model, prompt, **kwargs):
        if "consolidating consecutive section summaries" in prompt.lower():
            # Return nearly the same token size as input to trigger convergence guard
            body = prompt.split("Partial summaries:\n", 1)[-1]
            return body
        if "below are partial summaries" in prompt.lower():
            return "Final synthesized summary across entire book."
        return ("Important event with character details and plot notes. " * 6).strip()

    monkeypatch.setattr(ollama_client, "generate_text", non_shrinking_gen)
    long_book = ("Gregor Samsa awoke one morning from uneasy dreams in his room. " * 30).strip()
    final_out = summarize.summarize_text(long_book, Tier.B, progress_id=pid)
    assert final_out == "Final synthesized summary across entire book."

    job = job_progress.get(pid)
    assert job is not None
    chunks_count = len(chunker.chunk_text(long_book))
    assert job.total > chunks_count + 1  # add_total expanded total for intermediate batches
    job_progress.clear(pid)

    events = [json.loads(line) for line in perf_file.read_text(encoding="utf-8").splitlines() if line]
    sum_events = [e for e in events if e.get("event") == "summarize"]
    assert len(sum_events) == 1
    assert sum_events[0]["combine_passes"] == 1  # exited after pass 1 instead of looping to pass 5!
