"""Tests for the reusable model runtime (Phase 2, services/models).

All unit tests run WITHOUT the real model stack: the Ollama client is exercised
through an injected fake, and the registry's presence checks are monkeypatched.
A single opt-in integration test talks to a real Ollama server if one is running
(skipped otherwise).
"""

from __future__ import annotations

import importlib.util

import pytest

from app.core.config import settings
from app.core.tiers.detection import HardwareSignals
from app.core.tiers.mapping import TierDecision
from app.core.tiers.tier import Tier
from app.services.models import ollama_client, registry, runtime
from app.services.models.errors import ModelUnavailableError
from app.services.models.registry import Engine, ModelSpec, Task


# --------------------------------------------------------------------------- #
# Registry: resolve the locked matrix (§8.1, §8.5)
# --------------------------------------------------------------------------- #
def test_resolve_ocr_engine_per_tier():
    assert registry.resolve(Tier.A, Task.OCR).engine is Engine.RAPIDOCR
    assert registry.resolve(Tier.B, Task.OCR).engine is Engine.RAPIDOCR
    assert registry.resolve(Tier.C, Task.OCR).engine is Engine.RAPIDOCR
    assert registry.resolve(Tier.BELOW_MIN, Task.OCR).engine is Engine.RAPIDOCR


def test_resolve_image_engine_and_model_per_tier():
    a = registry.resolve(Tier.A, Task.IMAGE_DESCRIPTION)
    assert a.engine is Engine.OLLAMA and a.model == settings.OLLAMA_MODEL_TIER_A

    b = registry.resolve(Tier.B, Task.IMAGE_DESCRIPTION)
    assert b.engine is Engine.OLLAMA and b.model == settings.OLLAMA_MODEL_TIER_B

    c = registry.resolve(Tier.C, Task.IMAGE_DESCRIPTION)
    assert c.engine is Engine.OLLAMA and c.model == settings.OLLAMA_MODEL_TIER_C

    d = registry.resolve(Tier.D, Task.IMAGE_DESCRIPTION)
    assert d.engine is Engine.NONE and d.model is None


def test_ocr_fallback_only_on_tier_a():
    fallback = registry.ocr_fallback_spec(Tier.A)
    assert fallback is not None
    assert fallback.engine is Engine.OLLAMA
    assert fallback.model == settings.OLLAMA_MODEL_TIER_A
    assert registry.ocr_fallback_spec(Tier.B) is None
    assert registry.ocr_fallback_spec(Tier.C) is None
    assert registry.ocr_fallback_spec(Tier.D) is None


# --------------------------------------------------------------------------- #
# Registry: presence checks give actionable errors (mocked engines)
# --------------------------------------------------------------------------- #
def test_check_available_tier_d_missing_rapidocr(monkeypatch):
    monkeypatch.setattr(registry, "_rapidocr_present", lambda: False)
    with pytest.raises(ModelUnavailableError) as exc:
        registry.check_available(Tier.D)
    assert "RapidOCR" in str(exc.value)
    assert "rapidocr-onnxruntime" in str(exc.value)  # actionable install hint


def test_check_available_tier_d_ok_when_rapidocr_present(monkeypatch):
    monkeypatch.setattr(registry, "_rapidocr_present", lambda: True)
    # Tier D has no image model, so no Ollama needed — must not raise.
    registry.check_available(Tier.D)


def test_check_available_tier_b_missing_rapidocr(monkeypatch):
    monkeypatch.setattr(registry, "_rapidocr_present", lambda: False)
    monkeypatch.setattr(ollama_client, "is_server_reachable", lambda *a, **k: True)
    with pytest.raises(ModelUnavailableError) as exc:
        registry.check_available(Tier.B)
    assert "RapidOCR" in str(exc.value)
    assert "pip install rapidocr-onnxruntime" in str(exc.value)


def test_check_available_tier_a_ollama_unreachable(monkeypatch):
    monkeypatch.setattr(registry, "_rapidocr_present", lambda: True)
    monkeypatch.setattr(ollama_client, "is_server_reachable", lambda *a, **k: False)
    with pytest.raises(ModelUnavailableError) as exc:
        registry.check_available(Tier.A)
    assert "ollama serve" in str(exc.value)
    assert settings.OLLAMA_MODEL_TIER_A in str(exc.value)


def test_check_available_tier_a_ok(monkeypatch):
    monkeypatch.setattr(registry, "_rapidocr_present", lambda: True)
    monkeypatch.setattr(ollama_client, "is_server_reachable", lambda *a, **k: True)
    registry.check_available(Tier.A)


# --------------------------------------------------------------------------- #
# Ollama client via an injected fake (no package / server needed)
# --------------------------------------------------------------------------- #
class FakeOllamaClient:
    def __init__(self, models=None, reachable=True):
        self._models = list(models or [])
        self.reachable = reachable
        self.pulled: list[str] = []
        self.generate_calls: list[dict] = []

    def list(self):
        if not self.reachable:
            raise ConnectionError("connection refused")
        return {"models": [{"model": m} for m in self._models]}

    def pull(self, model):
        self.pulled.append(model)
        self._models.append(model)

    def generate(
        self,
        model,
        prompt,
        images=None,
        options=None,
        keep_alive=None,
        think=None,
        stream=False,
    ):
        self.generate_calls.append(
            {
                "model": model,
                "prompt": prompt,
                "images": images,
                "options": options,
                "keep_alive": keep_alive,
                "think": think,
                "stream": stream,
            }
        )
        return {"response": f"  generated:{prompt[:12]}  "}


@pytest.fixture()
def fake_client(monkeypatch):
    client = FakeOllamaClient(models=[settings.OLLAMA_MODEL_TIER_B, "gemma3:4b"])
    monkeypatch.setattr(ollama_client, "_get_client", lambda host=None: client)
    return client


def test_is_server_reachable_true(fake_client):
    assert ollama_client.is_server_reachable() is True


def test_is_server_reachable_false(monkeypatch):
    monkeypatch.setattr(
        ollama_client, "_get_client", lambda host=None: FakeOllamaClient(reachable=False)
    )
    assert ollama_client.is_server_reachable() is False


def test_ensure_ready_no_pull_when_present(fake_client):
    ollama_client.ensure_ready("gemma3:4b")
    assert fake_client.pulled == []


def test_ensure_ready_pulls_when_missing(fake_client):
    ollama_client.ensure_ready("gemma3:12b")
    assert fake_client.pulled == ["gemma3:12b"]


def test_ensure_ready_raises_when_unreachable(monkeypatch):
    monkeypatch.setattr(
        ollama_client, "_get_client", lambda host=None: FakeOllamaClient(reachable=False)
    )
    with pytest.raises(ModelUnavailableError) as exc:
        ollama_client.ensure_ready("gemma3:4b")
    assert "ollama serve" in str(exc.value)


def test_generate_text_returns_stripped_response(fake_client):
    out = ollama_client.generate_text("gemma3:4b", "hello world prompt")
    assert out == "generated:hello world"
    assert fake_client.generate_calls[0]["images"] is None


def test_generate_with_image_base64_encodes(fake_client, tmp_path):
    img = tmp_path / "pic.png"
    img.write_bytes(b"\x89PNG\r\n fake bytes")
    out = ollama_client.generate_with_image("gemma3:4b", "describe", img)
    assert out.startswith("generated:")
    call = fake_client.generate_calls[0]
    assert call["images"] is not None and len(call["images"]) == 1
    # The image argument is base64 text, not raw bytes.
    import base64

    assert base64.b64decode(call["images"][0]) == b"\x89PNG\r\n fake bytes"


@pytest.mark.parametrize("with_image", [False, True])
def test_every_call_pins_the_context_window(fake_client, monkeypatch, tmp_path, with_image):
    """Regression guard for Tier B 16K context on 8GB GPU and default think=False."""
    from app.core.tiers import tier as tier_mod

    tier_mod.reset_tier_cache()
    monkeypatch.setattr(
        "app.core.tiers.detection.detect_hardware",
        lambda: HardwareSignals(
            ram_bytes=16 * 1024**3,
            cpu_cores_physical=8,
            has_avx2=True,
            usable_gpu=True,
            vram_bytes=8 * 1024**3,
        ),
    )
    if with_image:
        img = tmp_path / "pic.png"
        img.write_bytes(b"\x89PNG\r\n fake bytes")
        ollama_client.generate_with_image(settings.OLLAMA_MODEL_TIER_B, "describe", img)
    else:
        ollama_client.generate_text(settings.OLLAMA_MODEL_TIER_B, "prompt")

    call = fake_client.generate_calls[0]
    assert call["options"]["num_ctx"] == settings.OLLAMA_NUM_CTX
    assert call["keep_alive"] == settings.OLLAMA_KEEP_ALIVE
    assert call["think"] is False
    tier_mod.reset_tier_cache()


def test_tier_a_uses_32k_ctx_and_selective_think_toggle(fake_client, monkeypatch, tmp_path):
    """Tier A uses 32768 num_ctx on 16GB GPU; think defaults False and enables on demand."""
    from app.core.tiers import tier as tier_mod

    tier_mod.reset_tier_cache()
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
    img = tmp_path / "pic.png"
    img.write_bytes(b"\x89PNG\r\n fake bytes")

    ollama_client.generate_text(settings.OLLAMA_MODEL_TIER_A, "fast task")
    ollama_client.generate_text(settings.OLLAMA_MODEL_TIER_A, "study pack", think=True)
    ollama_client.generate_with_image(settings.OLLAMA_MODEL_TIER_A, "ocr fallback", img)

    fast_call, think_call, img_call = fake_client.generate_calls
    assert fast_call["options"]["num_ctx"] == settings.OLLAMA_NUM_CTX_TIER_A == 32768
    assert fast_call["think"] is False
    assert think_call["options"]["num_ctx"] == settings.OLLAMA_NUM_CTX_TIER_A == 32768
    assert think_call["think"] is True
    assert img_call["options"]["num_ctx"] == settings.OLLAMA_NUM_CTX_TIER_A == 32768
    assert img_call["think"] is False
    tier_mod.reset_tier_cache()


@pytest.mark.skipif(
    importlib.util.find_spec("ollama") is not None,
    reason="ollama package is installed; the not-installed path can't be exercised",
)
def test_get_client_raises_actionable_when_ollama_missing():
    with pytest.raises(ModelUnavailableError) as exc:
        ollama_client._get_client()
    assert "pip install ollama" in str(exc.value)


# --------------------------------------------------------------------------- #
# Sequential runtime (§6.4): residency decision + free-on-exit
# --------------------------------------------------------------------------- #
def _decision(tier: Tier, *, usable_gpu: bool, cpu_limited: bool = False) -> TierDecision:
    return TierDecision(
        tier=tier,
        usable_gpu=usable_gpu,
        is_apple_silicon=False,
        cpu_limited=cpu_limited,
        overridden=False,
        signals=HardwareSignals(),
    )


def test_should_keep_resident_only_tier_a_gpu():
    assert runtime.should_keep_resident(_decision(Tier.A, usable_gpu=True)) is True
    assert runtime.should_keep_resident(_decision(Tier.A, usable_gpu=False)) is False
    assert runtime.should_keep_resident(_decision(Tier.B, usable_gpu=True)) is False
    assert (
        runtime.should_keep_resident(
            _decision(Tier.A, usable_gpu=True, cpu_limited=True)
        )
        is False
    )


class FakeModel:
    def __init__(self):
        self.closed = False

    def close(self):
        self.closed = True


@pytest.fixture(autouse=True)
def _clean_runtime():
    runtime.reset_runtime()
    yield
    runtime.reset_runtime()


def test_load_model_frees_on_exit_when_not_resident(monkeypatch):
    monkeypatch.setattr(runtime, "should_keep_resident", lambda *a, **k: False)
    spec = ModelSpec(tier=Tier.C, task=Task.OCR, engine=Engine.RAPIDOCR)
    loaded = []

    def loader():
        m = FakeModel()
        loaded.append(m)
        return m

    with runtime.load_model(spec, loader) as model:
        assert model.closed is False
    assert loaded[0].closed is True  # freed on exit (strictly sequential)


def test_load_model_keeps_resident_and_reuses(monkeypatch):
    monkeypatch.setattr(runtime, "should_keep_resident", lambda *a, **k: True)
    spec = ModelSpec(tier=Tier.A, task=Task.OCR, engine=Engine.RAPIDOCR)
    load_count = {"n": 0}

    def loader():
        load_count["n"] += 1
        return FakeModel()

    with runtime.load_model(spec, loader) as first:
        pass
    assert first.closed is False  # kept resident, not freed
    with runtime.load_model(spec, loader) as second:
        pass
    assert second is first          # reused the cached instance
    assert load_count["n"] == 1     # loader called only once

    runtime.reset_runtime()
    assert first.closed is True     # reset frees resident models


def test_force_free_overrides_residency(monkeypatch):
    monkeypatch.setattr(runtime, "should_keep_resident", lambda *a, **k: True)
    spec = ModelSpec(tier=Tier.A, task=Task.OCR, engine=Engine.RAPIDOCR)
    model = FakeModel()
    with runtime.load_model(spec, lambda: model, force_free=True):
        pass
    assert model.closed is True


# --------------------------------------------------------------------------- #
# The offline guarantee: processing must never download
# --------------------------------------------------------------------------- #
def test_require_ready_never_downloads(fake_client):
    """A missing model is an error at processing time, not a download.

    Processing used to call ``ensure_ready``, which pulls. A model can go
    missing -- deleted by hand, an interrupted first-run setup -- and the result
    was that clicking Explain on a machine the user believed was offline began
    an 8 GB download mid-request. Downloading belongs to setup, which asks first
    and shows progress.
    """
    with pytest.raises(ModelUnavailableError) as exc:
        ollama_client.require_ready(settings.OLLAMA_MODEL_TIER_A)

    assert fake_client.pulled == []                   # nothing was fetched
    assert f"ollama pull {settings.OLLAMA_MODEL_TIER_A}" in str(exc.value)


def test_require_ready_passes_when_the_model_is_there(fake_client):
    ollama_client.require_ready(settings.OLLAMA_MODEL_TIER_B)
    assert fake_client.pulled == []


def test_ensure_ready_still_pulls_for_provisioning(fake_client):
    """Setup keeps the downloading behaviour -- that is what setup is for."""
    ollama_client.ensure_ready(settings.OLLAMA_MODEL_TIER_A)
    assert fake_client.pulled == [settings.OLLAMA_MODEL_TIER_A]


def test_no_processing_path_can_download():
    """Guards the boundary itself, not one call site.

    Asserted over the source because the failure mode is someone adding a new
    processing path and reaching for the familiar name.
    """
    import pathlib

    processing = [
        "app/services/text_understanding/summarize.py",
        "app/services/text_understanding/explain.py",
        "app/services/text_understanding/refine.py",
        "app/services/ocr/ocr_service.py",
        "app/services/image_understanding/description.py",
    ]
    for path in processing:
        source = pathlib.Path(path).read_text(encoding="utf-8")
        assert "ensure_ready(" not in source, (
            f"{path} calls ensure_ready, which downloads. Processing must use "
            "require_ready -- see the offline guarantee."
        )
