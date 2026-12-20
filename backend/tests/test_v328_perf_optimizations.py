"""Regression & unit tests for v3.28 performance optimizations."""

from __future__ import annotations

import json
import time
from pathlib import Path
from unittest.mock import patch

from app.core.tiers import HardwareSignals, Tier, compute_runtime_profile
from app.services import embeddings, rag, study_intelligence
from app.services.audio.tts import accel_runtime, piper_onnx
from app.services.models import llama_server_client
from app.services.text_understanding import summarize


def test_bva_password_max_length_128_enforced(client):
    r128 = client.post(
        "/api/auth/signup",
        json={
            "name": "Boundary Valid",
            "email": "bva_ok_128@example.com",
            "password": "P" * 128,
        },
    )
    assert r128.status_code in (200, 201, 202)

    r129 = client.post(
        "/api/auth/signup",
        json={
            "name": "Boundary Over",
            "email": "bva_over_129@example.com",
            "password": "P" * 129,
        },
    )
    assert r129.status_code == 422


def test_study_pack_disables_thinking_even_on_tier_a(monkeypatch):
    gpu_sig = HardwareSignals(
        ram_bytes=16 * 1024**3,
        vram_bytes=16 * 1024**3,
        usable_gpu=True,
        cpu_cores_physical=6,
        has_avx2=True,
    )
    prof_a = compute_runtime_profile(gpu_sig, Tier.A)
    assert prof_a.allow_thinking is True

    captured: dict[str, object] = {}

    def fake_call_llm(prompt, **kwargs):
        captured.update(kwargs)
        return json.dumps(
            {
                "flashcards": [
                    {"front": f"Q{i}", "back": f"A{i}", "tag": "Core"}
                    for i in range(3)
                ],
                "quiz": [
                    {
                        "question": f"Quiz {i}?",
                        "options": ["A", "B", "C", "D"],
                        "correct_index": 0,
                        "explanation": "Grounded.",
                    }
                    for i in range(3)
                ],
            }
        )

    monkeypatch.setattr(study_intelligence, "get_active_profile", lambda _t=None: prof_a)
    monkeypatch.setattr(study_intelligence, "_call_llm", fake_call_llm)

    res = study_intelligence.generate_study_pack(
        "The Decorator pattern attaches additional responsibilities dynamically.",
        num_cards=3,
        num_quiz=3,
        tier=Tier.A,
    )
    assert res["is_fallback"] is False
    assert captured.get("think") is False
    assert isinstance(captured.get("num_predict"), int)
    assert 950 <= int(captured["num_predict"]) <= 2048


def test_llama_server_legacy_alias_and_gpu_dir_and_chat_payload(tmp_path):
    # Legacy manifest lookup: gemma4:12b-it-q4_K_M -> gemma4/12b
    blob = tmp_path / "blobs" / "sha256-deadbeef"
    blob.parent.mkdir(parents=True, exist_ok=True)
    blob.write_bytes(b"GGUF")
    manifest = tmp_path / "manifests" / "registry.ollama.ai" / "library" / "gemma4" / "12b"
    manifest.parent.mkdir(parents=True, exist_ok=True)
    manifest.write_text(
        json.dumps(
            {
                "layers": [
                    {
                        "mediaType": "application/vnd.ollama.image.model",
                        "digest": "sha256:deadbeef",
                    }
                ]
            }
        ),
        encoding="utf-8",
    )

    resolved = llama_server_client.resolve_ollama_gguf_blob(
        "gemma4:12b-it-q4_K_M", ollama_models_dir=tmp_path
    )
    assert resolved == blob

    # GPU backend subdirectory resolution (prefers cuda_v13 over vulkan)
    lib_dir = tmp_path / "lib" / "ollama"
    (lib_dir / "vulkan").mkdir(parents=True, exist_ok=True)
    (lib_dir / "vulkan" / "ggml-vulkan.dll").write_bytes(b"")
    fake_bin = lib_dir / "llama-server.exe"
    fake_bin.write_bytes(b"")

    with patch.dict("os.environ", {"LOCALAPPDATA": str(tmp_path / "empty_local")}):
        gdir, lbl = llama_server_client._resolve_gpu_backend_dir(fake_bin)
        assert lbl == "vulkan"
        assert gdir == (lib_dir / "vulkan")

        (lib_dir / "cuda_v13").mkdir(parents=True, exist_ok=True)
        (lib_dir / "cuda_v13" / "ggml-cuda.dll").write_bytes(b"")
        gdir2, lbl2 = llama_server_client._resolve_gpu_backend_dir(fake_bin)
        assert lbl2 == "cuda_v13"
        assert gdir2 == (lib_dir / "cuda_v13")

    # Chat completions request body carries cache_prompt + disable thinking + json_schema
    body = llama_server_client._chat_request_body(
        "Hello",
        stream=False,
        temperature=0.25,
        num_predict=256,
        json_schema={"type": "object", "properties": {"a": {"type": "string"}}},
    )
    assert body["messages"] == [{"role": "user", "content": "Hello"}]
    assert body["cache_prompt"] is True
    assert body["chat_template_kwargs"] == {"enable_thinking": False}
    assert body["max_tokens"] == 256
    assert body["response_format"]["type"] == "json_schema"


def test_tier_d_sumy_preselect_bounds_large_sections_fast():
    sents = [
        f"Sentence {i} discusses software architecture topic_{i % 25} and modular systems design."
        for i in range(450)
    ]
    bounded = summarize._preselect_lexrank_candidates(sents, max_candidates=90)
    assert len(bounded) == 90
    # Preserves original relative document order
    indices = [sents.index(s) for s in bounded]
    assert indices == sorted(indices)

    # Warm one-time NLTK / sumy import before timing the algorithm itself.
    summarize.run_sumy("Warm up sentence for tokenizer initialization.")
    big_text = "## Long Section\n\n" + " ".join(sents)
    t0 = time.perf_counter()
    out = summarize.run_sumy(big_text, profile="structured_clean", detail_level="balanced")
    elapsed_ms = (time.perf_counter() - t0) * 1000
    assert out.strip()
    assert elapsed_ms < 2000.0


def test_rag_chunk_cache_and_library_search_uses_sqlite_snippets(client):
    from app.crud import file as file_crud

    client.post(
        "/api/auth/signup",
        json={"name": "Search Tester", "email": "search_v328@example.com", "password": "Password123!"},
    )
    tok = client.post(
        "/api/auth/login",
        data={"username": "search_v328@example.com", "password": "Password123!"},
    ).json()["access_token"]
    headers = {"Authorization": f"Bearer {tok}"}

    body = (
        "Intro paragraph.\n\n"
        + ("Filler sentence here. " * 200)
        + "\n\nThe Decorator pattern attaches behavior dynamically."
    )
    up = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("Patterns_Handbook.txt", body.encode("utf-8"), "text/plain")},
    )
    assert up.status_code == 201

    # Chunk cache returns identical chunks on repeated calls
    c1 = rag.chunk_for_rag(body, page_count=5)
    c2 = rag.chunk_for_rag(body, page_count=5)
    assert c1 == c2 and len(c1) >= 2

    # Ensure search_user_files never hydrates full texts via get_user_files(..., include_text=True)
    with patch.object(
        file_crud,
        "get_user_files",
        side_effect=AssertionError("search should not load all full books into Python RAM"),
    ):
        resp_exact = client.get("/api/files/search", params={"q": "Decorator pattern"}, headers=headers)
        assert resp_exact.status_code == 200
        hits = resp_exact.json()
        assert len(hits) == 1
        assert hits[0]["matched_field"] == "Full Text"
        assert "Decorator pattern" in hits[0]["snippet"]


def test_accel_runtime_reuses_ollama_cuda_dlls(tmp_path):
    shared = tmp_path / "VoxMind" / "ollama-cuda" / "lib" / "ollama" / "cuda_v13"
    shared.mkdir(parents=True, exist_ok=True)
    for dll in ("cublas64_13.dll", "cudart64_13.dll", "nvrtc64_130_0.dll"):
        (shared / dll).write_bytes(b"")

    with patch.dict("os.environ", {"LOCALAPPDATA": str(tmp_path)}):
        pkgs = [p for p, _ in accel_runtime._packages_for_runtime("cuda", cuda_major=13)]
        assert "onnxruntime-gpu" in pkgs
        assert "nvidia-cudnn-cu13" in pkgs
        assert "nvidia-cublas" not in pkgs
        assert "nvidia-cuda-runtime" not in pkgs
        assert "nvidia-cuda-nvrtc" not in pkgs


def test_piper_phonemize_batch_preserves_length():
    out = piper_onnx._phonemize_batch(["Hello world.", "Testing Piper."], espeak_voice="en-us")
    assert len(out) == 2
    assert all(isinstance(s, str) and len(s) > 0 for s in out)


def test_detect_recommended_hw_runtime_uses_detect_hardware_and_caches(monkeypatch):
    from app.core.tiers import HardwareSignals

    calls = 0

    def _fake_detect():
        nonlocal calls
        calls += 1
        return HardwareSignals(
            ram_bytes=16 * 1024**3,
            cpu_cores_physical=6,
            cpu_cores_logical=12,
            has_avx2=True,
            usable_gpu=True,
            gpu_name="NVIDIA GeForce RTX 5060 Ti",
            gpu_vendor="nvidia",
            vram_bytes=16 * 1024**3,
            cuda_driver_major=13,
            cuda_driver_minor=5,
        )

    accel_runtime.reset_hw_probe_cache()
    monkeypatch.setattr("app.core.tiers.detect_hardware", _fake_detect)
    try:
        r1 = accel_runtime.detect_recommended_hw_runtime()
        r2 = accel_runtime.detect_recommended_hw_runtime()
        assert r1 is not None and r1["kind"] == "cuda" and r1["cuda_major"] == 13
        assert r2 == r1
        assert calls == 1
    finally:
        accel_runtime.reset_hw_probe_cache()
