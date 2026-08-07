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
    # PADDLE joins the three original kinds: PaddleOCR fetches its own det/rec/cls
    # models, so they are weights the setup flow must pre-fetch (§12.7) rather
    # than a prerequisite it merely reports.
    for tier in (Tier.A, Tier.B, Tier.C):
        for art in manifest.weights_for(tier):
            assert art.kind in (
                ArtifactKind.OLLAMA,
                ArtifactKind.HF,
                ArtifactKind.URL,
                ArtifactKind.PADDLE,
            )
            assert art.downloadable


def test_paddle_models_are_weights_on_tiers_a_and_b_only():
    """The OCR models ship with the tiers that use PaddleOCR — not Tier C."""
    for tier in (Tier.A, Tier.B):
        names = {a.name for a in manifest.weights_for(tier)}
        assert "paddleocr-models" in names, f"Tier {tier.value} must pre-fetch them"
    assert "paddleocr-models" not in {a.name for a in manifest.artifacts_for(Tier.C)}


def test_paddle_models_counted_in_download_total():
    """They must appear in the up-front size total, or setup under-reports (§7.3)."""
    assert manifest.total_download_mb(Tier.B) >= 3300 + 350 + 16


def test_prerequisites_carry_install_hints():
    for tier in (Tier.A, Tier.B, Tier.C):
        for art in manifest.artifacts_for(tier):
            if art.kind in (ArtifactKind.PIP, ArtifactKind.SYSTEM):
                assert art.install_hint, f"{art.name} needs an install hint"


def test_total_download_mb_sums_weights_only():
    for tier in (Tier.A, Tier.B, Tier.C):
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
    assert settings.OLLAMA_MODEL_TIER_A in a_tags
    assert settings.OLLAMA_MODEL_TIER_B in b_tags


# --------------------------------------------------------------------------- #
# Selection — gating (detected = ceiling; lighter allowed, heavier blocked)
# --------------------------------------------------------------------------- #
def test_installable_gating_by_ceiling():
    assert selection.is_installable(Tier.C, Tier.A) is True   # lighter OK
    assert selection.is_installable(Tier.B, Tier.B) is True   # same OK
    assert selection.is_installable(Tier.A, Tier.C) is False  # heavier blocked
    assert selection.is_installable(Tier.C, Tier.BELOW_MIN) is False


def test_tier_options_for_tier_a_ceiling_allows_all():
    opts = {o.tier: o for o in selection.tier_options(ceiling=Tier.A)}
    assert opts[Tier.A].allowed and opts[Tier.B].allowed and opts[Tier.C].allowed
    assert opts[Tier.A].recommended is True
    assert all(o.reason is None for o in opts.values())


def test_tier_options_for_tier_c_ceiling_blocks_heavier():
    opts = {o.tier: o for o in selection.tier_options(ceiling=Tier.C)}
    assert opts[Tier.C].allowed is True and opts[Tier.C].recommended is True
    assert opts[Tier.A].allowed is False and opts[Tier.B].allowed is False
    assert opts[Tier.A].reason and opts[Tier.B].reason  # explain why blocked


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
    state = provisioner.begin_download(Tier.C)  # single weight: the voice
    provisioner.run_download()

    assert state.failed is True
    # Named off the manifest rather than hardcoded, so it survives the voice
    # changing again.
    voice_name = manifest.weights_for(Tier.C)[0].name
    voice = next(a for a in state.artifacts if a.name == voice_name)
    assert voice.status == "failed"
    assert voice.error and "network down" in voice.error


def test_concurrent_download_is_rejected(monkeypatch):
    monkeypatch.setattr(provisioner, "_artifact_present", lambda art: False)
    provisioner.begin_download(Tier.B)  # now running
    with pytest.raises(provisioner.DownloadInProgressError):
        provisioner.begin_download(Tier.C)


def test_cleanup_removes_other_tier_weights(monkeypatch):
    """Other tiers' weights go; weights the kept tier also needs stay.

    The second half is not incidental. Every tier now uses Kokoro, so the voice
    is shared by all of them — a cleanup that deleted "Tier B's weights"
    wholesale would take the kept tier's voice with it and leave the install
    unable to speak.
    """
    # A weight Tier B has and Tier C does not.
    b_only = next(
        a for a in manifest.weights_for(Tier.B)
        if a.name not in {x.name for x in manifest.artifacts_for(Tier.C)}
        and a.kind is not ArtifactKind.OLLAMA
    )
    b_dir = provisioner._weights_dir(b_only)
    b_dir.mkdir(parents=True)
    (b_dir / "model.bin").write_bytes(b"x")

    # A weight both tiers need.
    shared = next(
        a for a in manifest.weights_for(Tier.B)
        if a.name in {x.name for x in manifest.artifacts_for(Tier.C)}
    )
    shared_dir = provisioner._weights_dir(shared)
    shared_dir.mkdir(parents=True)
    (shared_dir / "model.bin").write_bytes(b"x")

    removed = provisioner.cleanup_other_tiers(Tier.C)

    assert b_only.name in removed
    assert not b_dir.is_dir()
    assert shared.name not in removed
    assert shared_dir.is_dir()          # the voice survived


def test_cleanup_removes_other_tiers_ollama_models(monkeypatch):
    """The Ollama half of cleanup, against a FAKE client.

    `cleanup_other_tiers` talks to the real local Ollama server, so this asserts
    on a recording fake rather than actually deleting models — an earlier version
    of this test wiped ~11 GB of Gemma weights from the developer's machine. The
    autouse guard in conftest neutralises the real call; this overrides it with a
    recorder so the behaviour is still verified.
    """
    deleted: list[str] = []

    def fake_remove(tag: str) -> bool:
        deleted.append(tag)
        return True

    monkeypatch.setattr(provisioner, "_remove_ollama", fake_remove)

    provisioner.cleanup_other_tiers(Tier.C)

    # Keeping Tier C must drop both Gemma tags, and only those.
    assert set(deleted) == {
        settings.OLLAMA_MODEL_TIER_A,
        settings.OLLAMA_MODEL_TIER_B,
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


# --------------------------------------------------------------------------- #
# Endpoints
# --------------------------------------------------------------------------- #
def test_setup_requires_auth(client: TestClient):
    assert client.get("/api/system/setup").status_code == 401


def test_setup_overview(client: TestClient, monkeypatch):
    monkeypatch.setattr(selection, "detected_tier", lambda: Tier.A)
    auth = _register(client, "setup_a@x.com")
    body = client.get("/api/system/setup", headers=auth).json()
    assert body["detected_tier"] == "A"
    assert body["selected_tier"] is None
    tiers = {o["tier"]: o for o in body["options"]}
    assert tiers["A"]["allowed"] and tiers["B"]["allowed"] and tiers["C"]["allowed"]
    assert "readiness" in body


def test_select_lighter_tier_allowed(client: TestClient, monkeypatch):
    monkeypatch.setattr(selection, "detected_tier", lambda: Tier.A)
    auth = _register(client, "sel@x.com")
    r = client.post("/api/system/setup/select", headers=auth, json={"tier": "C"})
    assert r.status_code == 200 and r.json()["selected_tier"] == "C"
    assert client.get("/api/system/setup", headers=auth).json()["selected_tier"] == "C"


def test_select_heavier_tier_blocked_400(client: TestClient, monkeypatch):
    monkeypatch.setattr(selection, "detected_tier", lambda: Tier.C)
    auth = _register(client, "sel2@x.com")
    r = client.post("/api/system/setup/select", headers=auth, json={"tier": "A"})
    assert r.status_code == 400


def test_download_requires_selection_400(client: TestClient, monkeypatch):
    monkeypatch.setattr(selection, "detected_tier", lambda: Tier.A)
    auth = _register(client, "dl@x.com")
    assert client.post("/api/system/setup/download", headers=auth).status_code == 400


def test_download_flow_end_to_end(client: TestClient, monkeypatch):
    monkeypatch.setattr(selection, "detected_tier", lambda: Tier.A)
    monkeypatch.setattr(provisioner, "_artifact_present", lambda art: False)
    monkeypatch.setattr(provisioner, "_fetch", lambda art: None)
    auth = _register(client, "dlf@x.com")

    client.post("/api/system/setup/select", headers=auth, json={"tier": "B"})
    assert client.post("/api/system/setup/download", headers=auth).status_code == 200

    prog = client.get("/api/system/setup/progress", headers=auth).json()
    assert prog["finished"] is True and prog["failed"] is False
    assert {a["status"] for a in prog["artifacts"]} == {"done"}


def test_progress_404_when_no_download(client: TestClient, monkeypatch):
    monkeypatch.setattr(selection, "detected_tier", lambda: Tier.A)
    auth = _register(client, "np@x.com")
    assert client.get("/api/system/setup/progress", headers=auth).status_code == 404
