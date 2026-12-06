"""Tests for the first-run model-provisioning layer (Impl. Ref. §7.1–7.4).

Everything is exercised offline: hardware detection is bypassed by passing an
explicit ``ceiling`` (or monkeypatching ``selection.detected_tier``), and the real
download fetchers are replaced with fakes — the same mock-the-seam discipline the
engine layer uses. No network, no Ollama server, no model weights required.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.tiers.tier import Tier, get_active_tier, reset_tier_cache
from app.services.models import ollama_client
from app.services.provisioning import provisioner, selection
from app.services.provisioning import manifest
from app.services.provisioning.manifest import ArtifactKind

PASSWORD = "password123"


@pytest.fixture(autouse=True)
def _isolate(monkeypatch, tmp_path):
    """Isolate the models dir (state file + weights), the download job, and the
    tier cache between tests."""
    monkeypatch.setattr(settings, "MODELS_DIR", str(tmp_path / "models"))
    provisioner._state = None
    reset_tier_cache()
    yield
    provisioner._state = None
    reset_tier_cache()


def _register(client: TestClient, email: str) -> dict[str, str]:
    client.post(
        "/api/auth/signup",
        json={"name": email.split("@")[0], "email": email, "password": PASSWORD},
    )
    token = client.post(
        "/api/auth/login", data={"username": email, "password": PASSWORD}
    ).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


# --------------------------------------------------------------------------- #
# Manifest
# --------------------------------------------------------------------------- #
def test_weights_are_downloadable_kinds():
    for tier in (Tier.A, Tier.B, Tier.C, Tier.D):
        for art in manifest.weights_for(tier):
            assert art.kind in (
                ArtifactKind.OLLAMA,
                ArtifactKind.HF,
                ArtifactKind.URL,
            )
            assert art.downloadable


def test_rapidocr_is_configured_on_all_tiers_and_weights_sum():
    """All tiers use bundled RapidOCR (PIP) alongside tier-specific weights."""
    for tier in (Tier.A, Tier.B, Tier.C, Tier.D):
        names = {a.name for a in manifest.artifacts_for(tier)}
        assert "rapidocr" in names, f"Tier {tier.value} must declare RapidOCR"
        assert "paddleocr-models" not in names
        assert "pytesseract-pip" not in names
        assert "tesseract-system" not in names
    assert manifest.total_download_mb(Tier.A) >= 8000 + 350
    assert manifest.total_download_mb(Tier.B) >= 3300 + 350
    assert manifest.total_download_mb(Tier.C) >= 1950 + 350


def test_prerequisites_carry_install_hints():
    for tier in (Tier.A, Tier.B, Tier.C, Tier.D):
        for art in manifest.artifacts_for(tier):
            if art.kind in (ArtifactKind.PIP, ArtifactKind.SYSTEM):
                assert art.install_hint, f"{art.name} needs an install hint"


def test_total_download_mb_sums_weights_only():
    for tier in (Tier.A, Tier.B, Tier.C, Tier.D):
        expected = sum(a.approx_size_mb for a in manifest.weights_for(tier))
        assert manifest.total_download_mb(tier) == expected


def test_below_min_has_no_install_set():
    assert manifest.artifacts_for(Tier.BELOW_MIN) == []
    assert manifest.total_download_mb(Tier.BELOW_MIN) == 0


def test_manifest_uses_configured_ollama_tags():
    a_tags = [
        a.identifier for a in manifest.weights_for(Tier.A)
        if a.kind is ArtifactKind.OLLAMA
    ]
    b_tags = [
        a.identifier for a in manifest.weights_for(Tier.B)
        if a.kind is ArtifactKind.OLLAMA
    ]
    c_tags = [
        a.identifier for a in manifest.weights_for(Tier.C)
        if a.kind is ArtifactKind.OLLAMA
    ]
    assert settings.OLLAMA_MODEL_TIER_A in a_tags
    assert settings.OLLAMA_MODEL_TIER_B in b_tags
    assert settings.OLLAMA_MODEL_TIER_C in c_tags


# --------------------------------------------------------------------------- #
# Selection — gating (detected = ceiling; lighter allowed, heavier blocked)
# --------------------------------------------------------------------------- #
def test_installable_gating_by_ceiling():
    assert selection.is_installable(Tier.D, Tier.A) is True   # lighter OK
    assert selection.is_installable(Tier.C, Tier.A) is True   # lighter OK
    assert selection.is_installable(Tier.B, Tier.B) is True   # same OK
    assert selection.is_installable(Tier.A, Tier.D) is False  # heavier blocked
    assert selection.is_installable(Tier.D, Tier.BELOW_MIN) is False


def test_tier_options_for_tier_a_ceiling_allows_all():
    opts = {o.tier: o for o in selection.tier_options(ceiling=Tier.A)}
    assert (
        opts[Tier.A].allowed
        and opts[Tier.B].allowed
        and opts[Tier.C].allowed
        and opts[Tier.D].allowed
    )
    assert opts[Tier.A].recommended is True
    assert all(o.reason is None for o in opts.values())


def test_tier_options_for_tier_d_ceiling_blocks_heavier():
    opts = {o.tier: o for o in selection.tier_options(ceiling=Tier.D)}
    assert opts[Tier.D].allowed is True and opts[Tier.D].recommended is True
    assert opts[Tier.A].allowed is False and opts[Tier.B].allowed is False and opts[Tier.C].allowed is False
    assert opts[Tier.A].reason and opts[Tier.B].reason and opts[Tier.C].reason


def test_tier_options_below_min_blocks_all():
    opts = selection.tier_options(ceiling=Tier.BELOW_MIN)
    assert all(not o.allowed for o in opts)
    assert all(not o.recommended for o in opts)
    assert all(o.reason for o in opts)


# --------------------------------------------------------------------------- #
# Selection — persistence + runtime integration
# --------------------------------------------------------------------------- #
def test_set_and_get_selection_roundtrip():
    selection.set_selected_tier(Tier.B, ceiling=Tier.A)
    assert selection.get_selected_tier() is Tier.B
    assert selection.get_selected_tier_value() == "B"


def test_set_selection_rejects_heavier_than_ceiling():
    with pytest.raises(selection.SelectionNotAllowedError):
        selection.set_selected_tier(Tier.A, ceiling=Tier.C)
    assert selection.get_selected_tier() is None  # nothing persisted


def test_clear_selection():
    selection.set_selected_tier(Tier.C, ceiling=Tier.C)
    selection.clear_selection()
    assert selection.get_selected_tier() is None


def test_get_active_tier_uses_persisted_selection(monkeypatch):
    monkeypatch.setattr(settings, "TIER_OVERRIDE", None)
    selection.set_selected_tier(Tier.C, ceiling=Tier.A)  # resets the cache
    assert get_active_tier().tier is Tier.C


def test_env_override_beats_persisted_selection(monkeypatch):
    selection.set_selected_tier(Tier.C, ceiling=Tier.A)
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "B")
    reset_tier_cache()
    assert get_active_tier().tier is Tier.B


# --------------------------------------------------------------------------- #
# Provisioner — readiness
# --------------------------------------------------------------------------- #
def test_tier_readiness_all_present(monkeypatch):
    monkeypatch.setattr(provisioner, "_artifact_present", lambda art: True)
    r = provisioner.tier_readiness(Tier.B)
    assert r.ready is True
    assert r.missing_download_mb == 0
    assert all(a.action is None for a in r.artifacts)


def test_tier_readiness_all_missing_reports_actions_and_sizes(monkeypatch):
    monkeypatch.setattr(provisioner, "_artifact_present", lambda art: False)
    r = provisioner.tier_readiness(Tier.C)
    assert r.ready is False
    assert r.missing_download_mb == manifest.total_download_mb(Tier.C)
    prereqs = [a for a in r.artifacts if not a.downloadable]
    assert prereqs and all(a.action for a in prereqs)     # commands surfaced
    downloadable = [a for a in r.artifacts if a.downloadable]
    assert all(a.action is None for a in downloadable)    # handled by the button


def _path_materialized_artifact() -> manifest.Artifact:
    """A `local_files=True` artifact, built here rather than found in a manifest.

    No shipped artifact uses this mode today — Piper was the only one, and every
    tier now uses Kokoro, which is cache-resident. The provisioner still
    implements the mode (Piper's loader takes a path, so re-enabling it would
    need it), so the behaviour is still worth testing; it just cannot be tested
    through the manifest any more.
    """
    return manifest.Artifact(
        name="path-materialized",
        label="A voice loaded from a real path",
        task="TTS",
        kind=ArtifactKind.HF,
        identifier="example/voice-repo",
        approx_size_mb=1,
        local_files=True,
    )


def test_weights_present_detects_files():
    """Path-materialized artifacts (local_files=True) are checked as a directory."""
    art = _path_materialized_artifact()
    assert provisioner._weights_present(art) is False
    d = provisioner._weights_dir(art)
    d.mkdir(parents=True)
    (d / "model.bin").write_bytes(b"x")
    assert provisioner._weights_present(art) is True


def test_cache_resident_weights_ignore_the_weights_dir(monkeypatch):
    """Cache-resident artifacts (local_files=False) ask the HF cache, not the dir.

    Kokoro/Chatterbox load by repo id and expose no cache argument, so a stray
    directory must NOT be mistaken for a completed download — otherwise setup
    would report ready and the engine would still fetch from the network.
    """
    art = next(
        a for a in manifest.weights_for(Tier.B)
        if a.kind is ArtifactKind.HF and not a.local_files
    )
    d = provisioner._weights_dir(art)
    d.mkdir(parents=True)
    (d / "model.bin").write_bytes(b"x")

    monkeypatch.setattr(provisioner, "_hf_cached", lambda a: False)
    assert provisioner._weights_present(art) is False   # dir is irrelevant
    monkeypatch.setattr(provisioner, "_hf_cached", lambda a: True)
    assert provisioner._weights_present(art) is True


def test_every_tier_ships_every_voice_it_can_resolve_to():
    """The manifest must cover BOTH branches of the GPU-gated TTS fallback (§8.6).

    Regression guard: Tier A resolves to Chatterbox with a usable GPU and to
    Kokoro without one, but the manifest originally shipped only Chatterbox — so
    a 16 GB machine with integrated graphics downloaded a 2.1 GB voice it could
    not run and had no working voice at all.
    """
    from app.services.models.registry import Engine, resolve_tts

    # The manifest artifact that provides each engine's weights.
    provider = {
        Engine.CHATTERBOX: "chatterbox",
        Engine.KOKORO: "kokoro",
        Engine.PIPER: "piper-voice",
    }
    for tier in (Tier.A, Tier.B, Tier.C):
        names = {a.name for a in manifest.artifacts_for(tier)}
        for gpu_usable in (True, False):
            engine = resolve_tts(tier, gpu_usable).engine
            needed = provider[engine]
            assert needed in names, (
                f"Tier {tier.value} with gpu_usable={gpu_usable} resolves to "
                f"{engine.value}, but '{needed}' is not in its manifest"
            )


def test_oversized_hf_repos_are_pattern_restricted():
    """Repos far larger than their manifest size MUST carry allow-patterns.

    Regression guard: `ResembleAI/chatterbox` is a 12.9 GB repo (three
    multilingual variants plus duplicate .pt/.safetensors copies) but the engine
    loads ~3 GB of it. Without patterns, `snapshot_download` pulled the lot —
    ~10 GB fetched and never opened. Same story for the piper-voices repo, which
    holds every voice in every language.
    """
    for name in ("chatterbox", "piper-voice"):
        patterns = provisioner._HF_ALLOW_PATTERNS.get(name)
        assert patterns, f"{name} must restrict its snapshot"


def test_chatterbox_patterns_match_what_the_engine_loads():
    """The allow-patterns must list exactly the files from_pretrained downloads.

    If the engine's file list ever changes, this catches the drift before a user
    hits a missing-weight error at synthesis time.
    """
    required = {
        "ve.safetensors",
        "t3_cfg.safetensors",
        "s3gen.safetensors",
        "tokenizer.json",
        "conds.pt",
    }
    assert set(provisioner._HF_ALLOW_PATTERNS["chatterbox"]) == required


def test_piper_is_the_only_path_materialized_artifact():
    """Piper loads from a FILE PATH; every other HF artifact loads by repo id."""
    for tier in (Tier.A, Tier.B, Tier.C):
        for a in manifest.weights_for(tier):
            if a.kind is ArtifactKind.HF:
                assert a.local_files is (a.name == "piper-voice"), a.name


def test_pip_present_for_stdlib_and_missing():
    assert provisioner._pip_present("json") is True
    assert provisioner._pip_present("definitely_not_a_module_zzz") is False


def test_ollama_weight_presence_uses_list_models(monkeypatch):
    gemma = next(a for a in manifest.weights_for(Tier.B) if a.kind is ArtifactKind.OLLAMA)
    monkeypatch.setattr(
        ollama_client, "list_models", lambda host=None: [gemma.identifier]
    )
    assert provisioner._artifact_present(gemma) is True
    monkeypatch.setattr(ollama_client, "list_models", lambda host=None: [])
    assert provisioner._artifact_present(gemma) is False


# --------------------------------------------------------------------------- #
# Provisioner — download job
# --------------------------------------------------------------------------- #
def test_begin_and_run_download_success(monkeypatch):
    monkeypatch.setattr(provisioner, "_artifact_present", lambda art: False)
    fetched: list[str] = []
    monkeypatch.setattr(provisioner, "_fetch", lambda art: fetched.append(art.name))

    state = provisioner.begin_download(Tier.B)
    assert state.running is True
    assert {a.status for a in state.artifacts} == {"pending"}

    provisioner.run_download()
    assert state.running is False and state.done is True and state.failed is False
    assert {a.status for a in state.artifacts} == {"done"}
    assert set(fetched) == {a.name for a in manifest.weights_for(Tier.B)}


def test_present_weights_are_skipped(monkeypatch):
    gemma = next(a for a in manifest.weights_for(Tier.B) if a.kind is ArtifactKind.OLLAMA)
    monkeypatch.setattr(
        provisioner, "_artifact_present", lambda art: art.name == gemma.name
    )
    fetched: list[str] = []
    monkeypatch.setattr(provisioner, "_fetch", lambda art: fetched.append(art.name))

    state = provisioner.begin_download(Tier.B)
    provisioner.run_download()

    by_name = {a.name: a.status for a in state.artifacts}
    assert by_name[gemma.name] == "skipped"
    assert gemma.name not in fetched
    assert all(s == "done" for n, s in by_name.items() if n != gemma.name)


def test_failed_fetch_is_captured(monkeypatch):
    monkeypatch.setattr(provisioner, "_artifact_present", lambda art: False)

    def boom(art):
        raise RuntimeError("network down")

    monkeypatch.setattr(provisioner, "_fetch", boom)
    state = provisioner.begin_download(Tier.D)  # voice + whisper weights
    provisioner.run_download()

    assert state.failed is True
    voice_name = manifest.weights_for(Tier.D)[0].name
    voice = next(a for a in state.artifacts if a.name == voice_name)
    assert voice.status == "failed"
    assert voice.error and "network down" in voice.error


def test_concurrent_download_is_rejected(monkeypatch):
    monkeypatch.setattr(provisioner, "_artifact_present", lambda art: False)
    provisioner.begin_download(Tier.B)  # now running
    with pytest.raises(provisioner.DownloadInProgressError):
        provisioner.begin_download(Tier.C)


def test_cleanup_removes_other_tier_weights(monkeypatch):
    """Other tiers' weights go; weights the kept tier also needs stay."""
    extra_weight = manifest.Artifact(
        name="tier-b-extra-weight",
        label="Tier B exclusive test weight",
        task="OCR",
        kind=ArtifactKind.HF,
        identifier="test/tier-b-only",
        approx_size_mb=10,
    )
    monkeypatch.setitem(
        manifest.TIER_MANIFEST,
        Tier.B,
        [*manifest.TIER_MANIFEST[Tier.B], extra_weight],
    )
    b_only = extra_weight
    b_dir = provisioner._weights_dir(b_only)
    b_dir.mkdir(parents=True)
    (b_dir / "model.bin").write_bytes(b"x")

    shared = next(
        a for a in manifest.weights_for(Tier.B)
        if a.name in {x.name for x in manifest.artifacts_for(Tier.D)}
    )
    shared_dir = provisioner._weights_dir(shared)
    shared_dir.mkdir(parents=True)
    (shared_dir / "model.bin").write_bytes(b"x")

    removed = provisioner.cleanup_other_tiers(Tier.D)

    assert b_only.name in removed
    assert not b_dir.is_dir()
    assert shared.name not in removed
    assert shared_dir.is_dir()          # the voice survived


def test_cleanup_removes_other_tiers_ollama_models(monkeypatch):
    """Keeping Tier D drops all Ollama models (A, B, and C)."""
    deleted: list[str] = []

    def fake_remove(tag: str) -> bool:
        deleted.append(tag)
        return True

    monkeypatch.setattr(provisioner, "_remove_ollama", fake_remove)

    provisioner.cleanup_other_tiers(Tier.D)

    assert set(deleted) == {
        settings.OLLAMA_MODEL_TIER_A,
        settings.OLLAMA_MODEL_TIER_B,
        settings.OLLAMA_MODEL_TIER_C,
    }


def test_cleanup_keeps_the_selected_tiers_own_models(monkeypatch):
    """Keeping Tier A must never delete Tier A's own Gemma model."""
    deleted: list[str] = []
    monkeypatch.setattr(
        provisioner, "_remove_ollama", lambda tag: deleted.append(tag) or True
    )

    provisioner.cleanup_other_tiers(Tier.A)

    assert settings.OLLAMA_MODEL_TIER_A not in deleted
    assert settings.OLLAMA_MODEL_TIER_B in deleted
    assert settings.OLLAMA_MODEL_TIER_C in deleted


# --------------------------------------------------------------------------- #
# Endpoints + v1->v2 migration
# --------------------------------------------------------------------------- #
def _signals(
    *,
    ram_gb: float = 16.0,
    cores: int = 8,
    avx2: bool = True,
    usable_gpu: bool = False,
    vram_gb: float | None = None,
):
    from app.core.tiers.detection import HardwareSignals

    return HardwareSignals(
        ram_bytes=int(ram_gb * 1024**3),
        cpu_cores_physical=cores,
        cpu_cores_logical=cores * 2,
        has_avx2=avx2,
        usable_gpu=usable_gpu,
        vram_bytes=int(vram_gb * 1024**3) if vram_gb is not None else None,
    )


def test_setup_requires_auth(client: TestClient):
    assert client.get("/api/system/setup").status_code == 401


def test_setup_overview(client: TestClient, monkeypatch):
    from app.api.routes import setup as setup_route

    monkeypatch.setattr(
        setup_route,
        "detect_hardware",
        lambda: _signals(ram_gb=16, usable_gpu=True, vram_gb=16),
    )
    auth = _register(client, "setup_a@x.com")
    body = client.get("/api/system/setup", headers=auth).json()
    assert body["detected_tier"] == "A"
    assert body["max_allowed_tier"] == "A"
    assert body["selected_tier"] is None
    tiers = {o["tier"]: o for o in body["options"]}
    assert tiers["A"]["allowed"] and tiers["B"]["allowed"] and tiers["C"]["allowed"] and tiers["D"]["allowed"]
    assert tiers["A"]["warning"] is None
    assert "readiness" in body


def test_setup_overview_16gb_cpu_laptop_recommends_b_and_warns_on_a(client: TestClient, monkeypatch):
    from app.api.routes import setup as setup_route

    sig = _signals(ram_gb=16, cores=4, avx2=True, usable_gpu=False)
    monkeypatch.setattr(setup_route, "detect_hardware", lambda: sig)
    monkeypatch.setattr("app.core.tiers.detection.detect_hardware", lambda: sig)
    auth = _register(client, "setup_laptop@x.com")
    body = client.get("/api/system/setup", headers=auth).json()
    assert body["detected_tier"] == "B"
    assert body["max_allowed_tier"] == "A"
    tiers = {o["tier"]: o for o in body["options"]}
    assert tiers["B"]["recommended"] is True
    assert tiers["B"]["warning"] is None
    assert tiers["A"]["allowed"] is True
    assert tiers["A"]["warning"] is not None
    assert tiers["A"]["effective_num_ctx"] == 4096


def test_select_lighter_tier_allowed(client: TestClient, monkeypatch):
    from app.api.routes import setup as setup_route

    sig = _signals(ram_gb=16, usable_gpu=True, vram_gb=16)
    monkeypatch.setattr(setup_route, "detect_hardware", lambda: sig)
    monkeypatch.setattr("app.core.tiers.detection.detect_hardware", lambda: sig)
    auth = _register(client, "sel@x.com")
    r = client.post("/api/system/setup/select", headers=auth, json={"tier": "D"})
    assert r.status_code == 200 and r.json()["selected_tier"] == "D"
    assert client.get("/api/system/setup", headers=auth).json()["selected_tier"] == "D"


def test_select_heavier_tier_blocked_400(client: TestClient, monkeypatch):
    from app.api.routes import setup as setup_route

    sig = _signals(ram_gb=8, cores=4, avx2=True, usable_gpu=False)
    monkeypatch.setattr(setup_route, "detect_hardware", lambda: sig)
    monkeypatch.setattr("app.core.tiers.detection.detect_hardware", lambda: sig)
    auth = _register(client, "sel2@x.com")
    # 8 GB CPU laptop recommends C, allows B (with warning ack), and blocks A (400).
    r_b_no_ack = client.post("/api/system/setup/select", headers=auth, json={"tier": "B"})
    assert r_b_no_ack.status_code == 400
    r_b = client.post(
        "/api/system/setup/select",
        headers=auth,
        json={"tier": "B", "acknowledge_warning": True},
    )
    assert r_b.status_code == 200
    r_a = client.post(
        "/api/system/setup/select",
        headers=auth,
        json={"tier": "A", "acknowledge_warning": True},
    )
    assert r_a.status_code == 400


def test_legacy_v1_tier_c_migrates_to_tier_d():
    import json
    from pathlib import Path

    state_path = Path(settings.MODELS_DIR) / "provisioning_state.json"
    state_path.parent.mkdir(parents=True, exist_ok=True)
    state_path.write_text(json.dumps({"selected_tier": "C", "detected_tier": "C"}), encoding="utf-8")
    assert selection.get_selected_tier() is Tier.D

    state_path.write_text(json.dumps({"selected_tier": "B", "detected_tier": "B"}), encoding="utf-8")
    assert selection.get_selected_tier() is Tier.B

    state_path.write_text(
        json.dumps({"schema_version": 2, "selected_tier": "C", "detected_tier": "C"}),
        encoding="utf-8",
    )
    assert selection.get_selected_tier() is Tier.C


def test_download_requires_selection_400(client: TestClient, monkeypatch):
    from app.api.routes import setup as setup_route

    monkeypatch.setattr(
        setup_route,
        "detect_hardware",
        lambda: _signals(ram_gb=16, usable_gpu=True, vram_gb=16),
    )
    auth = _register(client, "dl@x.com")
    assert client.post("/api/system/setup/download", headers=auth).status_code == 400


def test_download_flow_end_to_end(client: TestClient, monkeypatch):
    from app.api.routes import setup as setup_route

    sig = _signals(ram_gb=16, usable_gpu=True, vram_gb=16)
    monkeypatch.setattr(setup_route, "detect_hardware", lambda: sig)
    monkeypatch.setattr("app.core.tiers.detection.detect_hardware", lambda: sig)
    monkeypatch.setattr(provisioner, "_artifact_present", lambda art: False)
    monkeypatch.setattr(provisioner, "_fetch", lambda art: None)
    auth = _register(client, "dlf@x.com")

    client.post("/api/system/setup/select", headers=auth, json={"tier": "B"})
    assert client.post("/api/system/setup/download", headers=auth).status_code == 200

    prog = client.get("/api/system/setup/progress", headers=auth).json()
    assert prog["finished"] is True and prog["failed"] is False
    assert {a["status"] for a in prog["artifacts"]} == {"done"}


def test_progress_404_when_no_download(client: TestClient, monkeypatch):
    from app.api.routes import setup as setup_route

    monkeypatch.setattr(
        setup_route,
        "detect_hardware",
        lambda: _signals(ram_gb=16, usable_gpu=True, vram_gb=16),
    )
    auth = _register(client, "np@x.com")
    assert client.get("/api/system/setup/progress", headers=auth).status_code == 404


def test_ollama_ensure_ready_streams_monotonic_multi_layer_progress(monkeypatch):
    chunks = [
        {"status": "pulling manifest"},
        {"status": "pulling abc", "digest": "sha256:aaa", "completed": 400, "total": 1000},
        {"status": "pulling abc", "digest": "sha256:aaa", "completed": 1000, "total": 1000},
        {"status": "pulling cfg", "digest": "sha256:bbb", "completed": 50, "total": 100},
        {"status": "verifying sha256 digest"},
        {"status": "writing manifest"},
        {"status": "success"},
    ]

    class _StreamingClient:
        def list(self):
            return {"models": []}

        def pull(self, model, stream=False):
            assert stream is True
            return iter(chunks)

    monkeypatch.setattr(ollama_client, "_get_client", lambda host=None: _StreamingClient())
    seen: list[tuple[int, int, str | None]] = []
    ollama_client.ensure_ready(
        "qwen3.5:4b",
        on_progress=lambda done, tot, detail: seen.append((done, tot, detail)),
    )

    assert len(seen) == len(chunks)
    assert seen[0][2] == "Fetching model manifest…"
    # Multi-layer totals aggregate monotonically rather than resetting per layer
    assert seen[2][:2] == (1000, 1000)
    assert seen[3][:2] == (1050, 1100)
    assert seen[-1][2] == "Ready"


def test_update_artifact_progress_computes_speed_eta_and_overall_schema():
    from app.schemas.setup import DownloadProgress as DownloadProgressSchema

    a1 = provisioner.ArtifactProgress(
        name="a1",
        label="Model One",
        kind="OLLAMA",
        total_mb=100,
        status="downloading",
        total_bytes=1000,
        _started_mono=10.0,
        _last_mono=10.0,
    )
    a2 = provisioner.ArtifactProgress(
        name="a2",
        label="Model Two",
        kind="HF",
        total_mb=100,
        status="pending",
        total_bytes=1000,
    )
    a3 = provisioner.ArtifactProgress(
        name="a3",
        label="Cached Model",
        kind="HF",
        total_mb=50,
        status="skipped",
        downloaded_bytes=50 * 1024 * 1024,
        total_bytes=50 * 1024 * 1024,
        percent=100.0,
        eta_seconds=0,
    )

    provisioner._update_artifact_progress(a1, 50_000_000, 100_000_000, "Downloading weights…", now=12.0)
    assert a1.downloaded_bytes == 50_000_000
    assert a1.percent == 47.7 or a1.percent > 40.0
    assert a1.bytes_per_second > 0
    assert a1.eta_seconds is not None and a1.eta_seconds > 0
    assert a1.detail == "Downloading weights…"

    state = provisioner.DownloadState(
        tier="B",
        artifacts=[a1, a2, a3],
        running=True,
        started_at="2026-11-21T00:00:00+00:00",
    )
    dto = DownloadProgressSchema.from_state(state)
    assert 0.0 < dto.overall_percent < 50.0
    assert dto.downloaded_bytes == 50_000_000
    assert dto.bytes_per_second == a1.bytes_per_second
    assert dto.eta_seconds is not None and dto.eta_seconds > 0
    assert dto.artifacts[0].detail == "Downloading weights…"


def test_make_hf_tqdm_class_aggregates_parallel_byte_bars():
    seen: list[tuple[int, int, str | None]] = []
    tqdm_cls = provisioner._make_hf_tqdm_class(
        10_000, lambda done, tot, detail: seen.append((done, tot, detail))
    )
    bar1 = tqdm_cls(total=6000, unit="B", disable=True)
    bar2 = tqdm_cls(total=4000, unit="B", disable=True)
    bar_files = tqdm_cls(total=2, unit="it", disable=True)  # should be ignored

    bar1.update(3000)
    bar2.update(2000)
    bar_files.update(1)
    bar1.close()
    bar2.close()
    bar_files.close()

    assert seen[-1][:2] == (5000, 10_000)
