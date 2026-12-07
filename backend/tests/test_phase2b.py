"""Focused verification tests for Phase 2B deliverables (#4A, #4B, #5)."""

from __future__ import annotations

import hashlib
import io
import json
import sys
import threading
import types
import wave
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.tiers import HardwareSignals, reset_tier_cache
from app.core.tiers import detection as tier_detection
from app.crud import audio as audio_crud
from app.models.enums import FileCategory, FileType, OutputMode, ProcessingStatus
from app.models.processed_content import ProcessedContent
from app.models.uploaded_file import UploadedFile
from app.models.user import User
from app.services.audio import audio_file, live_stream, pipeline as audio_pipeline
from app.services.audio.tts import accel_runtime
from app.services.audio.tts import factory as tts_factory
from app.services.audio.tts import kokoro as kokoro_module
from app.services.audio.tts import kokoro_onnx_backend
from app.services.models import ollama_client, registry
from app.services.provisioning import provisioner
from app.services.provisioning.manifest import Artifact, ArtifactKind

PASSWORD = "supersecret"


@pytest.fixture(autouse=True)
def _isolated_phase2b(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path / "storage"))
    monkeypatch.setattr(settings, "MODELS_DIR", str(tmp_path / "models"))
    monkeypatch.setattr(settings, "KOKORO_BACKEND", "auto")
    monkeypatch.setattr(kokoro_onnx_backend, "_hw_runtime_failed", False)
    monkeypatch.setattr(kokoro_onnx_backend, "_hw_runtime_reason", None)
    monkeypatch.setattr(kokoro_onnx_backend, "_dml_runtime_failed", False)
    monkeypatch.setattr(kokoro_onnx_backend, "_dml_runtime_reason", None)
    kokoro_onnx_backend.evict_onnx_sessions(gpu_only=False)
    kokoro_module.evict_all_pipelines()
    with live_stream._LOCK:  # noqa: SLF001
        live_stream._SESSIONS.clear()  # noqa: SLF001
    reset_tier_cache()
    yield
    kokoro_onnx_backend.evict_onnx_sessions(gpu_only=False)
    kokoro_module.evict_all_pipelines()
    with live_stream._LOCK:  # noqa: SLF001
        live_stream._SESSIONS.clear()  # noqa: SLF001
    reset_tier_cache()


def _register_and_auth(client: TestClient, email: str = "phase2b@example.com") -> dict[str, str]:
    client.post(
        "/api/auth/signup",
        json={"name": email.split("@")[0], "email": email, "password": PASSWORD},
    )
    tok = client.post(
        "/api/auth/login",
        data={"username": email, "password": PASSWORD},
    ).json()["access_token"]
    return {"Authorization": f"Bearer {tok}"}


def _install_fake_onnx(monkeypatch, *, providers=None, fail_on_dml_create=False):
    captured: list[dict[str, object]] = []
    providers_list = providers or ["DmlExecutionProvider", "CPUExecutionProvider"]

    class FakeSessionOptions:
        def __init__(self) -> None:
            self.enable_mem_pattern = True
            self.execution_mode = "PARALLEL"
            self.intra_op_num_threads = 0

    class FakeInferenceSession:
        def __init__(self, model_path: str, sess_options=None, providers=None) -> None:
            self.model_path = model_path
            self.sess_options = sess_options
            self._providers = list(providers or ["CPUExecutionProvider"])
            captured.append(
                {
                    "providers": list(self._providers),
                    "enable_mem_pattern": getattr(sess_options, "enable_mem_pattern", None),
                    "execution_mode": getattr(sess_options, "execution_mode", None),
                }
            )

        def get_providers(self) -> list[str]:
            return list(self._providers)

    class FakeKokoro:
        def __init__(self, sess: FakeInferenceSession, voices_path: str) -> None:
            self.sess = sess
            self.voices_path = voices_path

        @classmethod
        def from_session(cls, sess: FakeInferenceSession, voices_path: str) -> "FakeKokoro":
            return cls(sess, voices_path)

        def create(self, text: str, *, voice: str, speed: float, lang: str):
            active = self.sess.get_providers()[0]
            if fail_on_dml_create and active == "DmlExecutionProvider":
                raise RuntimeError("DXGI device hung")
            samples = np.full(1200, 0.05, dtype=np.float32)
            return samples, 24000

    fake_ort = types.SimpleNamespace(
        SessionOptions=FakeSessionOptions,
        ExecutionMode=types.SimpleNamespace(ORT_SEQUENTIAL="SEQ"),
        InferenceSession=FakeInferenceSession,
        get_available_providers=lambda: list(providers_list),
    )
    fake_kokoro_onnx = types.SimpleNamespace(Kokoro=FakeKokoro)

    monkeypatch.setitem(sys.modules, "onnxruntime", fake_ort)
    monkeypatch.setitem(sys.modules, "kokoro_onnx", fake_kokoro_onnx)
    monkeypatch.setattr(kokoro_onnx_backend, "is_package_installed", lambda: True)
    return captured


def _write_dummy_onnx_weights() -> tuple[Path, Path]:
    model_file = kokoro_onnx_backend.model_path_for("fp32")
    voices_file = kokoro_onnx_backend.voices_path()
    model_file.parent.mkdir(parents=True, exist_ok=True)
    voices_file.parent.mkdir(parents=True, exist_ok=True)
    model_file.write_bytes(b"onnx-fp32-stub")
    voices_file.write_bytes(b"voices-stub")
    return model_file, voices_file


# --------------------------------------------------------------------------- #
# #4A: Kokoro ONNX parallel CPU / INT8 + CUDA/OpenVINO runtime + Tier A dual Fast Mode
# --------------------------------------------------------------------------- #
def _write_onnx_stub(precision: str = "fp32") -> Path:
    model_file = kokoro_onnx_backend.model_path_for(precision)
    voices_file = kokoro_onnx_backend.voices_path()
    model_file.parent.mkdir(parents=True, exist_ok=True)
    voices_file.parent.mkdir(parents=True, exist_ok=True)
    model_file.write_bytes(f"onnx-{precision}-stub".encode("ascii"))
    voices_file.write_bytes(b"voices-stub")
    return model_file


def test_kokoro_onnx_cpu_and_hw_runtime_eviction(monkeypatch):
    from app.services.audio.tts.base import ChunkTiming

    captured = _install_fake_onnx(monkeypatch, providers=["CPUExecutionProvider"])
    _write_dummy_onnx_weights()
    int8_path = _write_onnx_stub("int8")
    assert int8_path.is_file()
    monkeypatch.setattr(accel_runtime, "detect_recommended_hw_runtime", lambda: None)

    kokoro_onnx_backend.write_config(precision="int8")
    pcm, timings, backend_label = kokoro_onnx_backend.synthesize_sentences(
        "First sentence. Second sentence!",
        voice="af_heart",
        lang_code="a",
    )
    assert backend_label == "kokoro-onnx-cpu"
    assert len(timings) == 2
    assert len(pcm) > 0
    assert captured[0]["providers"] == ["CPUExecutionProvider"]
    assert captured[0]["execution_mode"] == "SEQ"
    assert kokoro_module.evict_cuda_pipelines() == 0
    assert kokoro_module.evict_all_pipelines() >= 1

    # Mock installed CUDA runtime + persistent worker client and verify GPU eviction.
    class _FakeWorkerClient:
        backend = "cuda"
        active_provider = "CUDAExecutionProvider"
        closed = False

        def synthesize(self, *, model_file, voices_file, text: str, voice: str, lang: str):
            _ = (model_file, voices_file, voice, lang)
            return (
                b"\x01\x00" * 1200,
                (ChunkTiming(text=text.strip(), start_time=0.0, end_time=0.05),),
                "CUDAExecutionProvider",
            )

        def close(self) -> None:
            self.closed = True

    fake_worker = _FakeWorkerClient()
    monkeypatch.setattr(
        accel_runtime,
        "detect_recommended_hw_runtime",
        lambda: {
            "kind": "cuda",
            "label": "NVIDIA CUDA 13 GPU Speech Runtime",
            "approx_size_mb": 1180,
            "cuda_major": 13,
        },
    )
    monkeypatch.setattr(accel_runtime, "is_runtime_installed", lambda kind: kind == "cuda")
    monkeypatch.setattr(accel_runtime, "get_worker_client", lambda kind: fake_worker)
    stopped: list[bool] = []
    monkeypatch.setattr(
        accel_runtime,
        "stop_active_worker",
        lambda gpu_only=False: stopped.append(gpu_only) or 1,
    )

    pcm_hw, timings_hw, backend_hw = kokoro_onnx_backend.synthesize_sentences(
        "GPU accelerated sentence.",
        voice="af_heart",
        lang_code="a",
    )
    assert backend_hw == "kokoro-onnx-cuda"
    assert len(timings_hw) == 1
    assert len(pcm_hw) > 0
    assert kokoro_module.evict_cuda_pipelines() >= 1
    assert any(flag is True for flag in stopped)


def test_kokoro_onnx_hw_runtime_midcall_fallback_to_cpu(monkeypatch):
    captured = _install_fake_onnx(monkeypatch, providers=["CPUExecutionProvider"])
    _write_dummy_onnx_weights()

    class _FailingWorker:
        backend = "cuda"

        def synthesize(self, **kwargs):
            _ = kwargs
            raise RuntimeError("CUDA OOM")

        def close(self) -> None:
            pass

    monkeypatch.setattr(
        accel_runtime,
        "detect_recommended_hw_runtime",
        lambda: {
            "kind": "cuda",
            "label": "NVIDIA CUDA 13 GPU Speech Runtime",
            "approx_size_mb": 1180,
            "cuda_major": 13,
        },
    )
    monkeypatch.setattr(accel_runtime, "is_runtime_installed", lambda kind: kind == "cuda")
    monkeypatch.setattr(accel_runtime, "get_worker_client", lambda kind: _FailingWorker())
    monkeypatch.setattr(accel_runtime, "stop_active_worker", lambda gpu_only=False: 0)

    pcm, timings, backend_label = kokoro_onnx_backend.synthesize_sentences(
        "Testing automatic fallback.",
        voice="af_heart",
        lang_code="a",
    )

    assert backend_label == "kokoro-onnx-cpu"
    assert len(timings) == 1
    assert len(pcm) > 0
    assert captured[0]["providers"] == ["CPUExecutionProvider"]

    st = kokoro_onnx_backend.status_dict()
    assert st["hw_fallback_active"] is True
    assert "CUDA OOM" in (st["hw_fallback_reason"] or "")
    assert st["active_backend"] == "kokoro-onnx-cpu"


def test_kokoro_engine_falls_back_to_pytorch_without_onnx_weights(monkeypatch):
    _install_fake_onnx(monkeypatch)
    # Weights are NOT written -> should_use_onnx() must be False and fall back to KPipeline.
    assert kokoro_onnx_backend.should_use_onnx() is False

    class FakeKPipeline:
        def __init__(self, lang_code: str, repo_id: str, device: str) -> None:
            self.lang_code = lang_code
            self.device = device

        def __call__(self, sentence: str, voice: str, speed: float = 1.0):
            yield sentence, None, np.full(600, 0.1, dtype=np.float32)

    monkeypatch.setattr(kokoro_module.KokoroEngine, "_load", lambda self: FakeKPipeline("a", "repo", "cpu"))
    eng = kokoro_module.KokoroEngine(voice="af_heart", lang_code="a", device="cpu")
    audio = eng.synthesize("Fallback works cleanly.")
    assert audio.sample_rate == 24000
    assert len(audio.pcm) > 0
    assert len(audio.timings) == 1


def test_tier_a_dual_fast_mode_options_and_switching(client: TestClient, monkeypatch):
    sig_a = HardwareSignals(
        ram_bytes=32 * 1024**3,
        cpu_cores_physical=8,
        cpu_cores_logical=16,
        has_avx2=True,
        usable_gpu=True,
        gpu_name="NVIDIA GeForce RTX 5060 Ti",
        gpu_vendor="nvidia",
        vram_bytes=16 * 1024**3,
        cuda_driver_major=13,
        cuda_driver_minor=5,
        is_apple_silicon=False,
        free_disk_bytes=200 * 1024**3,
    )
    monkeypatch.setattr("app.core.tiers.detect_hardware", lambda: sig_a)
    monkeypatch.setattr("app.core.tiers.detection.detect_hardware", lambda: sig_a)
    reset_tier_cache()
    headers = _register_and_auth(client, "tiera_fast@example.com")

    installed: list[str] = [settings.OLLAMA_MODEL_TIER_A, settings.OLLAMA_MODEL_TIER_B]
    monkeypatch.setattr(ollama_client, "list_models", lambda host=None: list(installed))

    status_res = client.get("/api/system/fast-mode/status", headers=headers)
    assert status_res.status_code == 200
    opts = status_res.json()["options"]
    assert [o["tier"] for o in opts] == ["B", "C"]
    assert opts[0]["label"] == "Qwen 3.5 4B"
    assert opts[0]["available"] is True
    assert opts[1]["label"] == "Qwen 3.5 2B"
    assert opts[1]["available"] is False

    # Tier A can enable 4B ('B') directly without 2B installed, whereas 2B ('C') returns 409 until installed.
    blocked_c = client.patch(
        "/api/users/me",
        headers=headers,
        json={"name": "tiera_fast", "ai_fast_mode": True, "ai_fast_mode_tier": "C"},
    )
    assert blocked_c.status_code == 409

    ok_b = client.patch(
        "/api/users/me",
        headers=headers,
        json={"name": "tiera_fast", "ai_fast_mode": True, "ai_fast_mode_tier": "B"},
    )
    assert ok_b.status_code == 200
    assert ok_b.json()["ai_fast_mode"] is True
    assert ok_b.json()["ai_fast_mode_tier"] == "B"

    # fast_mode_for_user resolves to "B" (16K ctx) or "C" (8K ctx) cleanly.
    user_stub_b = types.SimpleNamespace(ai_fast_mode=True, ai_fast_mode_tier="B")
    with registry.fast_mode_scope(registry.fast_mode_for_user(user_stub_b)):
        assert registry.active_fast_mode_tier() == "B"
        assert registry.is_fast_mode_active() is True
    user_stub_c = types.SimpleNamespace(ai_fast_mode=True, ai_fast_mode_tier="C")
    with registry.fast_mode_scope(registry.fast_mode_for_user(user_stub_c)):
        assert registry.active_fast_mode_tier() == "C"

    dl_tiers: list[str] = []
    monkeypatch.setattr(
        provisioner,
        "begin_fast_mode_download",
        lambda tier="C": dl_tiers.append(tier)
        or provisioner.DownloadState(
            tier=tier,
            artifacts=[],
            running=True,
            started_at="2026-12-08T00:00:00Z",
        ),
    )
    r_dl_b = client.post("/api/system/fast-mode/download", headers=headers, json={"tier": "B"})
    assert r_dl_b.status_code == 200
    assert dl_tiers == ["B"]

    # Tier B receives only 'C' option and rejects tier='B' Fast Mode.
    sig_b = HardwareSignals(
        ram_bytes=16 * 1024**3,
        cpu_cores_physical=4,
        cpu_cores_logical=8,
        has_avx2=True,
        usable_gpu=False,
        vram_bytes=0,
    )
    monkeypatch.setattr("app.core.tiers.detect_hardware", lambda: sig_b)
    monkeypatch.setattr("app.core.tiers.detection.detect_hardware", lambda: sig_b)
    reset_tier_cache()
    headers_b = _register_and_auth(client, "tierb_fast@example.com")
    st_b = client.get("/api/system/fast-mode/status", headers=headers_b).json()
    assert [o["tier"] for o in st_b["options"]] == ["C"]
    bad_patch = client.patch(
        "/api/users/me",
        headers=headers_b,
        json={"name": "tierb_fast", "ai_fast_mode": True, "ai_fast_mode_tier": "B"},
    )
    assert bad_patch.status_code == 400
    bad_dl = client.post("/api/system/fast-mode/download", headers=headers_b, json={"tier": "B"})
    assert bad_dl.status_code == 400


def test_tts_accel_endpoints_and_provisioner_http200_reset(client: TestClient, monkeypatch, tmp_path):
    headers = _register_and_auth(client)
    _install_fake_onnx(monkeypatch, providers=["CPUExecutionProvider"])
    _write_dummy_onnx_weights()
    _write_onnx_stub("int8")

    hw_installed_flag = {"installed": False}
    monkeypatch.setattr(
        accel_runtime,
        "detect_recommended_hw_runtime",
        lambda: {
            "kind": "cuda",
            "label": "NVIDIA CUDA 13 GPU Speech Runtime",
            "approx_size_mb": 1180,
            "cuda_major": 13,
        },
    )
    monkeypatch.setattr(
        accel_runtime,
        "is_runtime_installed",
        lambda kind: hw_installed_flag["installed"] and kind == "cuda",
    )

    r = client.get("/api/system/tts-accel/status", headers=headers)
    assert r.status_code == 200
    data = r.json()
    assert data["package_installed"] is True
    assert data["fp32_installed"] is True
    assert data["int8_installed"] is True
    assert data["voices_installed"] is True
    assert data["hw_runtime_kind"] == "cuda"
    assert data["hw_runtime_installed"] is False
    assert data["cpu_workers"] >= 1
    assert data["active_backend"] == "kokoro-onnx-cpu"

    hw_installed_flag["installed"] = True
    r_hw = client.get("/api/system/tts-accel/status", headers=headers)
    assert r_hw.status_code == 200
    assert r_hw.json()["hw_runtime_installed"] is True
    assert r_hw.json()["active_backend"] == "kokoro-onnx-cuda"

    # PATCH precision (int8) & use_gpu toggle
    r_patch = client.patch(
        "/api/system/tts-accel/config",
        headers=headers,
        json={"precision": "int8", "use_gpu": False, "enabled": True},
    )
    assert r_patch.status_code == 200
    assert r_patch.json()["precision"] == "int8"
    assert r_patch.json()["active_backend"] == "kokoro-onnx-cpu"

    # POST download triggers provisioner seam + runtime download/remove seams
    started_precisions: list[str] = []

    def _fake_begin_tts(precision: str = "fp32"):
        started_precisions.append(precision)
        return provisioner.DownloadState(
            tier="B",
            artifacts=[],
            running=True,
            started_at="2026-12-08T00:00:00Z",
        )

    monkeypatch.setattr(provisioner, "begin_tts_accel_download", _fake_begin_tts)
    r_dl = client.post(
        "/api/system/tts-accel/download",
        headers=headers,
        json={"precision": "int8"},
    )
    assert r_dl.status_code == 200
    assert started_precisions == ["int8"]

    monkeypatch.setattr(
        provisioner,
        "begin_tts_runtime_download",
        lambda kind, *, label=None, approx_size_mb=96: provisioner.DownloadState(
            tier="B",
            artifacts=[],
            running=True,
            started_at="2026-12-08T00:00:00Z",
        ),
    )
    r_rt_dl = client.post("/api/system/tts-accel/runtime/download", headers=headers)
    assert r_rt_dl.status_code == 200

    monkeypatch.setattr(
        accel_runtime,
        "remove_runtime",
        lambda kind=None: hw_installed_flag.__setitem__("installed", False),
    )
    r_rt_del = client.delete("/api/system/tts-accel/runtime", headers=headers)
    assert r_rt_del.status_code == 200
    assert r_rt_del.json()["hw_runtime_installed"] is False

    # is_running_for reports True only when matching artifact name is active.
    monkeypatch.setattr(
        provisioner,
        "_state",
        provisioner.DownloadState(
            tier="B",
            artifacts=[
                provisioner.ArtifactProgress(
                    name="kokoro-onnx-fp16",
                    label="Kokoro FP16",
                    kind="URL",
                    total_mb=169,
                    status="downloading",
                )
            ],
            running=True,
            started_at="2026-12-07T00:00:00Z",
        ),
    )
    assert provisioner.is_running_for({"kokoro-onnx-fp16"}) is True
    assert provisioner.is_running_for({"gemma4-12b"}) is False
    monkeypatch.setattr(provisioner, "_state", None)

    # DELETE cleans weights and returns status
    r_del = client.delete("/api/system/tts-accel", headers=headers)
    assert r_del.status_code == 200
    assert r_del.json()["fp32_installed"] is False
    assert r_del.json()["int8_installed"] is False
    assert r_del.json()["voices_installed"] is False

    # _download_url resets pre-existing bytes when HTTP 200 ignores Range header.
    payload = b"fresh-server-payload-bytes"
    expected_sha = hashlib.sha256(payload).hexdigest()
    art = Artifact(
        name="kokoro-test",
        label="Kokoro Test",
        task="TTS",
        kind=ArtifactKind.URL,
        identifier="https://example.invalid/kokoro.onnx",
        approx_size_mb=1,
        sha256=expected_sha,
    )
    dest_dir = provisioner._weights_dir(art)  # noqa: SLF001
    dest_dir.mkdir(parents=True, exist_ok=True)
    part = dest_dir / "kokoro.onnx.part"
    part.write_bytes(b"stale-prefix-that-must-not-double")

    class _FakeUrlResp:
        def __init__(self, data: bytes) -> None:
            self.status = 200
            self.headers = {"Content-Length": str(len(data))}
            self._chunks = [data, b""]

        def read(self, _n: int = 65536) -> bytes:
            return self._chunks.pop(0) if self._chunks else b""

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def _fake_urlopen(req, timeout=60):
        assert req.get_header("Range") is not None
        assert req.get_header("User-agent") is not None
        return _FakeUrlResp(payload)

    monkeypatch.setattr("urllib.request.urlopen", _fake_urlopen)
    provisioner._download_url(art)  # noqa: SLF001
    assert (dest_dir / "kokoro.onnx").read_bytes() == payload


# --------------------------------------------------------------------------- #
# #4B: Progressive chunked live audio streaming
# --------------------------------------------------------------------------- #
class _FiveSegmentTtsEngine:
    name = "fake-live-tts"
    sample_rate = 24000

    def synthesize(self, text: str):
        # Return 0.25s of PCM16 silence per segment so durations & offsets are deterministic.
        samples = 6000
        pcm = b"\x01\x00" * samples
        from app.services.audio.tts.base import AudioData, ChunkTiming

        return AudioData(
            pcm=pcm,
            sample_rate=self.sample_rate,
            timings=(ChunkTiming(text=text.strip(), start_time=0.0, end_time=0.25),),
        )


def test_live_audio_progressive_chunks_and_http_routes(client: TestClient, monkeypatch):
    headers = _register_and_auth(client, "liveuser@example.com")

    # Fetch user id & seed UploadedFile + ProcessedContent in the test DB.
    from app.api import deps
    from app.main import app

    db_gen = app.dependency_overrides[deps.get_db]()
    db = next(db_gen)
    try:
        user = db.query(User).filter(User.email == "liveuser@example.com").one()
        uf = UploadedFile(
            user_id=user.id,
            original_filename="novel.pdf",
            stored_path="novel.pdf",
            mime_type="application/pdf",
            size_bytes=1024,
            file_type=FileType.PDF,
            category=FileCategory.DOCUMENT,
        )
        db.add(uf)
        db.commit()
        db.refresh(uf)

        text_5_segs = (
            "Sentence one is here.\n\n"
            "Sentence two follows next.\n\n"
            "Sentence three keeps going.\n\n"
            "Sentence four adds context.\n\n"
            "Sentence five completes the reading."
        )
        pc = ProcessedContent(
            uploaded_file_id=uf.id,
            status=ProcessingStatus.EXTRACTED,
            extracted_text=text_5_segs,
        )
        db.add(pc)
        db.commit()
        db.refresh(pc)
        file_id = uf.id
        pc_id = pc.id
        user_id = user.id

        monkeypatch.setattr(audio_file, "segment_text", lambda text, max_chars=500: [s.strip() for s in text.split("\n\n") if s.strip()])
        monkeypatch.setattr(tts_factory, "get_tts_engine", lambda *a, **kw: _FiveSegmentTtsEngine())

        published_indices: list[int] = []
        orig_publish = live_stream.publish_chunk

        def _spy_publish(*args, **kwargs):
            chunk = orig_publish(*args, **kwargs)
            published_indices.append(chunk.index)
            return chunk

        monkeypatch.setattr(live_stream, "publish_chunk", _spy_publish)

        audio_pipeline.run_audio_generation(
            db.get_bind(),
            pc.id,
            OutputMode.FULL_TEXT,
        )

        # 5 segments -> chunk 0 after seg 1, chunk 1 after seg 4, trailing chunk 2 after seg 5.
        assert published_indices == [0, 1, 2]

        # Query /audio/live status while session is active in TTL window.
        r_live = client.get(f"/api/files/{file_id}/audio/live?mode=full_text", headers=headers)
        assert r_live.status_code == 200
        payload = r_live.json()
        assert payload["total_segments"] == 5
        assert payload["completed_segments"] == 5
        assert payload["done"] is True
        assert payload["final_available"] is True
        assert [c["index"] for c in payload["chunks"]] == [0, 1, 2]
        assert len(payload["timings"]) == 5

        # Issue media token and stream chunk 0 (200 + 206 Range + 404 + 401).
        mt = client.post("/api/auth/media-token", headers=headers).json()["media_token"]
        r_c0 = client.get(f"/api/files/{file_id}/audio/live/0?mode=full_text&mt={mt}")
        assert r_c0.status_code == 200
        with wave.open(io.BytesIO(r_c0.content), "rb") as wf:
            assert wf.getnchannels() == 1
            assert wf.getframerate() == 24000

        r_c0_range = client.get(
            f"/api/files/{file_id}/audio/live/0?mode=full_text&mt={mt}",
            headers={"Range": "bytes=0-43"},
        )
        assert r_c0_range.status_code == 206
        assert len(r_c0_range.content) == 44

        r_missing = client.get(f"/api/files/{file_id}/audio/live/99?mode=full_text&mt={mt}")
        assert r_missing.status_code == 404

        r_unauth = client.get(f"/api/files/{file_id}/audio/live/0?mode=full_text&mt=bad-token")
        assert r_unauth.status_code == 401

        # Deleting the file cleans live directories too.
        live_dir = live_stream._live_dir(user_id, pc_id, "full_text")  # noqa: SLF001
        assert live_dir.is_dir()
        r_del = client.delete(f"/api/files/{file_id}", headers=headers)
        assert r_del.status_code in (200, 204)
        assert not live_dir.exists()
    finally:
        try:
            next(db_gen)
        except StopIteration:
            pass


# --------------------------------------------------------------------------- #
# #5: CUDA driver version propagated in TierSignals
# --------------------------------------------------------------------------- #
def test_tier_signals_expose_cuda_driver_version(client: TestClient, monkeypatch):
    headers = _register_and_auth(client, "cudasig@example.com")
    monkeypatch.setattr(
        tier_detection,
        "detect_hardware",
        lambda: HardwareSignals(
            ram_bytes=32 * 1024**3,
            cpu_cores_physical=8,
            cpu_cores_logical=16,
            has_avx2=True,
            usable_gpu=True,
            gpu_name="NVIDIA GeForce RTX 5060 Ti",
            gpu_vendor="nvidia",
            vram_bytes=16 * 1024**3,
            cuda_driver_major=13,
            cuda_driver_minor=5,
            is_apple_silicon=False,
            free_disk_bytes=200 * 1024**3,
        ),
    )
    reset_tier_cache()

    res = client.get("/api/system/tier", headers=headers)
    assert res.status_code == 200
    sig = res.json()["signals"]
    assert sig["gpu_vendor"] == "nvidia"
    assert sig["cuda_driver_major"] == 13
    assert sig["cuda_driver_minor"] == 5
