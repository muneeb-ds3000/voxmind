"""Regression tests for v3.30 full-stack deep-dive fixes."""

from __future__ import annotations

import asyncio
import io
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.tiers import Tier
from app.services import event_bus, job_progress
from app.services.audio import segment_cache, voice_sample
from app.services.audio.tts import kokoro
from app.services.audio.tts.base import AudioData
from app.services.extraction import artifact_cache
from app.services.extraction.extractors import ExtractionResult
from app.services.models import llama_server_client, ollama_client, registry
from app.services.provisioning import provisioner
from app.services.svg_sanitize import sanitize_svg_markup


def _signup_and_auth(client: TestClient, email: str = "v330@example.com") -> dict[str, str]:
    client.post(
        "/api/auth/signup",
        json={"name": "Deep Dive", "email": email, "password": "Password123!"},
    )
    res = client.post(
        "/api/auth/login",
        data={"username": email, "password": "Password123!"},
    )
    assert res.status_code == 200
    token = res.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_svg_sanitizer_strips_xss_and_preserves_safe_geometry() -> None:
    malicious = (
        '<script>alert("xss")</script>'
        '<img src=x onerror="fetch(\'http://evil\')">'
        '<foreignObject><body onload="alert(1)">hi</body></foreignObject>'
        '<path d="M 0 0 L 10 10" stroke="#2563eb" onmouseover="alert(2)" />'
        '<rect x="1" y="2" width="30" height="20" fill="url(#grad1)" '
        'style="background:url(javascript:alert(3))" />'
        '<a href="javascript:alert(4)"><circle cx="5" cy="5" r="4" /></a>'
    )
    cleaned = sanitize_svg_markup(malicious)
    assert cleaned is not None
    lower = cleaned.lower()
    assert "<script" not in lower
    assert "alert(" not in lower
    assert "onerror" not in lower
    assert "onmouseover" not in lower
    assert "onload" not in lower
    assert "foreignobject" not in lower
    assert "javascript:" not in lower
    assert "<path" in cleaned
    assert 'd="M 0 0 L 10 10"' in cleaned
    assert 'fill="url(#grad1)"' in cleaned
    assert "<circle" in cleaned


def test_diagram_create_sanitizes_custom_svg(client: TestClient) -> None:
    headers = _signup_and_auth(client, "svg_xss@example.com")
    res = client.post(
        "/api/diagrams",
        headers=headers,
        json={
            "title": "Sanitized Diagram",
            "diagram_type": "flowchart",
            "state": {
                "active_engine": "flow",
                "diagram_type": "flowchart",
                "title": "Sanitized Diagram",
                "flow": {
                    "nodes": [
                        {
                            "id": "n1",
                            "label": "Start",
                            "shape": "process",
                            "custom_svg": (
                                '<svg viewBox="0 0 100 100" onload="alert(1)">'
                                "<script>evil()</script>"
                                '<path d="M0 0 L50 50" stroke="currentColor" onclick="boom()" />'
                                "</svg>"
                            ),
                        }
                    ],
                    "edges": [],
                    "direction": "TB",
                },
            },
        },
    )
    assert res.status_code == 201
    svg = res.json()["state"]["flow"]["nodes"][0]["custom_svg"]
    assert "<script" not in svg.lower()
    assert "onload" not in svg.lower()
    assert "onclick" not in svg.lower()
    assert 'd="M0 0 L50 50"' in svg


def test_llama_server_idle_timeout_parsing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "OLLAMA_KEEP_ALIVE", "5m")
    assert llama_server_client._idle_timeout_seconds() == 300.0
    monkeypatch.setattr(settings, "OLLAMA_KEEP_ALIVE", "90s")
    assert llama_server_client._idle_timeout_seconds() == 90.0
    monkeypatch.setattr(settings, "OLLAMA_KEEP_ALIVE", "1.5h")
    assert llama_server_client._idle_timeout_seconds() == 5400.0
    monkeypatch.setattr(settings, "OLLAMA_KEEP_ALIVE", "0")
    assert llama_server_client._idle_timeout_seconds() == 1500.0


def test_ollama_fast_mode_4b_profile_matching(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "OLLAMA_MODEL_TIER_A", "gemma4:12b")
    monkeypatch.setattr(settings, "OLLAMA_MODEL_TIER_B", "qwen3.5:4b")
    monkeypatch.setattr(settings, "OLLAMA_MODEL_TIER_C", "qwen3.5:2b")

    # Simulate Tier A machine running Fast Mode 4B ('B') — should cap num_ctx at 16384.
    with registry.fast_mode_scope("B"):
        num_ctx, keep_alive, num_thread = ollama_client._resolve_runtime_defaults(
            "qwen3.5:4b", num_ctx=None, keep_alive=None, num_thread=None
        )
    assert num_ctx <= 16384
    assert isinstance(keep_alive, str)
    assert num_thread is None or num_thread >= 1


def test_ollama_unload_also_stops_llama_server(monkeypatch: pytest.MonkeyPatch) -> None:
    stopped = {"called": False}

    def _fake_stop() -> None:
        stopped["called"] = True

    monkeypatch.setattr(llama_server_client, "is_server_running", lambda: True)
    monkeypatch.setattr(llama_server_client, "stop_server", _fake_stop)
    monkeypatch.setattr(
        ollama_client,
        "_fetch_client",
        lambda *a, **k: (_ for _ in ()).throw(RuntimeError("offline")),
    )
    ok = ollama_client.unload_model("gemma4:12b", stop_direct=True)
    assert ok is True
    assert stopped["called"] is True


def test_kokoro_evict_also_evicts_voice_sample_engines(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[bool] = []
    monkeypatch.setattr(
        voice_sample,
        "evict_engines",
        lambda *, cuda_only=False: calls.append(cuda_only),
    )
    kokoro.evict_all_pipelines()
    kokoro.evict_cuda_pipelines()
    assert calls == [False, True]


def test_segment_cache_lru_pruning_and_system_cache_endpoints(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path))
    monkeypatch.setattr(segment_cache, "_MAX_CACHE_ENTRIES", 2)
    monkeypatch.setattr(segment_cache, "_PRUNE_EVERY_N_WRITES", 1)
    monkeypatch.setattr(segment_cache, "_WRITES_SINCE_PRUNE", 0)

    fake_engine = SimpleNamespace(
        name="kokoro-onnx-cpu",
        _voice="af_heart",
        _lang_code="a",
        sample_rate=24000,
    )
    audio = AudioData(pcm=b"\x00\x01" * 600, sample_rate=24000, sample_width=2, channels=1)
    for i in range(4):
        segment_cache.save_cached_segment(fake_engine, f"segment text {i}", audio)
        time.sleep(0.02)

    stats = segment_cache.cache_stats()
    assert stats["entries"] <= 2

    # Populate artifact cache as well and verify API stats + clear
    artifact_cache.save_cached_extraction(
        "abc123" * 10,
        "PDF",
        ExtractionResult(text="hello world", page_count=1, embedded_image_count=0),
        None,
    )

    headers = _signup_and_auth(client, "cache_api@example.com")
    res = client.get("/api/system/cache", headers=headers)
    assert res.status_code == 200
    body = res.json()
    assert body["total_entries"] >= 2
    assert body["tts_segments"]["entries"] <= 2
    assert body["extraction"]["entries"] >= 1

    del_res = client.delete("/api/system/cache", headers=headers)
    assert del_res.status_code == 200
    assert del_res.json()["cleared_entries"] >= 2
    assert del_res.json()["remaining_bytes"] == 0


def test_upload_file_enforces_streaming_size_limit(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = _signup_and_auth(client, "upload_cap@example.com")
    monkeypatch.setattr(settings, "MAX_UPLOAD_SIZE_MB", 1)
    oversized = b"x" * (1 * 1024 * 1024 + 64)
    res = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("huge.txt", io.BytesIO(oversized), "text/plain")},
    )
    assert res.status_code == 413


def test_cooperative_download_cancel_endpoint(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = _signup_and_auth(client, "cancel_dl@example.com")
    started_evt = threading.Event()
    finished_evt = threading.Event()

    def _slow_fetch(art) -> None:
        started_evt.set()
        for i in range(50):
            provisioner._report_active_progress(i * 1024, 100 * 1024, "Downloading…")
            time.sleep(0.02)

    monkeypatch.setattr(provisioner, "_fetch", _slow_fetch)
    monkeypatch.setattr(provisioner, "_artifact_present", lambda art: False)

    state = provisioner._begin_custom_artifacts_download(
        [
            provisioner.Artifact(
                name="test-cancel-item",
                label="Test Cancel Artifact",
                task="TTS",
                kind=provisioner.ArtifactKind.URL,
                identifier="https://example.invalid/test.bin",
                approx_size_mb=1,
            )
        ],
        tier_label=Tier.B.value,
    )
    assert state.running is True

    def _run() -> None:
        try:
            provisioner.run_download()
        finally:
            finished_evt.set()

    t = threading.Thread(target=_run, daemon=True)
    t.start()
    assert started_evt.wait(timeout=2.0)

    cancel_res = client.post("/api/system/setup/cancel", headers=headers)
    assert cancel_res.status_code == 200
    assert cancel_res.json()["cancelled"] is True

    assert finished_evt.wait(timeout=3.0)
    prog_res = client.get("/api/system/setup/progress", headers=headers)
    assert prog_res.status_code == 200
    prog = prog_res.json()
    assert prog["running"] is False
    assert prog["cancelled"] is True
    assert prog["artifacts"][0]["status"] == "cancelled"


def test_async_sse_bus_scopes_by_user_and_includes_file_id() -> None:
    class _FakeRequest:
        async def is_disconnected(self) -> bool:
            return False

    async def _run() -> list[str]:
        frames: list[str] = []

        async def _consumer() -> None:
            async for chunk in event_bus.aiter_sse_events(
                _FakeRequest(), user_id=42, heartbeat_seconds=5.0, max_events=1
            ):
                frames.append(chunk)

        task = asyncio.create_task(_consumer())
        await asyncio.sleep(0.05)
        # Event for another user must NOT be delivered to user 42.
        job_progress.set_owner(9001, 99, file_id=701)
        job_progress.start(9001, "Other user job")
        # Event for user 42 MUST be delivered with file_id=702.
        job_progress.set_owner(9002, 42, file_id=702)
        job_progress.start(9002, "User 42 job")
        await asyncio.wait_for(task, timeout=2.0)
        job_progress.clear(9001)
        job_progress.clear(9002)
        return frames

    frames = asyncio.run(_run())
    # First frame is `: connected`, second is the `job_progress` event for user 42.
    joined = "".join(frames)
    assert '"file_id": 702' in joined
    assert "User 42 job" in joined
    assert "Other user job" not in joined
