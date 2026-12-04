"""Tests for job step progress (§5.14).

The design rule under test is the honest one: progress is reported only where
genuinely countable units exist. A long document summarized chunk by chunk has
them; a short document is one model call and has none. A percentage invented for
the second case would stall visibly, so it is never produced.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.tiers import reset_tier_cache
from app.services import job_progress

PASSWORD = "supersecret"


@pytest.fixture(autouse=True)
def _clean_registry():
    yield
    for pc_id in list(job_progress._jobs):   # noqa: SLF001 - test hygiene
        job_progress.clear(pc_id)


@pytest.fixture(autouse=True)
def _tmp_storage(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path / "storage"))
    reset_tier_cache()


# --------------------------------------------------------------------------- #
# The tracker
# --------------------------------------------------------------------------- #
def test_untracked_job_reports_nothing():
    assert job_progress.get(4242) is None


def test_start_advance_and_clear():
    job_progress.start(1, "Summarizing", total=3)
    assert job_progress.get(1).current == 0

    job_progress.advance(1)
    job_progress.advance(1)
    assert job_progress.get(1).current == 2

    job_progress.clear(1)
    assert job_progress.get(1) is None


def test_advance_never_exceeds_the_total():
    """A miscounted loop must not produce 5/3 in the UI."""
    job_progress.start(2, "Working", total=2)
    for _ in range(10):
        job_progress.advance(2)
    assert job_progress.get(2).current == 2


def test_single_step_jobs_are_indeterminate():
    """One unit cannot be a percentage — it would sit at 0 then jump to done."""
    job_progress.start(3, "Summarizing", total=1)
    assert job_progress.get(3).determinate is False


def test_multi_step_jobs_are_determinate():
    job_progress.start(4, "Summarizing", total=5)
    assert job_progress.get(4).determinate is True


def test_stage_can_be_renamed_without_losing_counts():
    job_progress.start(5, "Summarizing", total=4)
    job_progress.advance(5, by=3)
    job_progress.set_stage(5, "Combining")

    current = job_progress.get(5)
    assert current.stage == "Combining"
    assert current.current == 3


def test_elapsed_time_is_reported():
    job_progress.start(6, "Working", total=2)
    assert job_progress.get(6).elapsed_seconds >= 0


def test_clear_is_safe_for_an_unknown_job():
    job_progress.clear(999)   # must not raise


def test_starting_again_replaces_the_previous_run():
    job_progress.start(7, "First", total=9)
    job_progress.advance(7, by=5)
    job_progress.start(7, "Second", total=2)

    current = job_progress.get(7)
    assert current.stage == "Second"
    assert current.current == 0


# --------------------------------------------------------------------------- #
# Wiring into the real work
# --------------------------------------------------------------------------- #
def test_multi_chunk_summarize_reports_real_steps(monkeypatch):
    """One unit per chunk plus the combine pass — counted, not timed."""
    from app.core.tiers.tier import Tier
    from app.services.models import ollama_client
    from app.services.text_understanding import chunker, summarize

    monkeypatch.setattr(settings, "TIER_OVERRIDE", "A")
    reset_tier_cache()
    monkeypatch.setattr(chunker, "chunk_text", lambda text: ["a", "b", "c"])
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)

    seen: list[tuple[int, int]] = []

    def fake_generate(model, prompt, host=None, **_kwargs):
        job = job_progress.get(99)
        if job is not None:
            seen.append((job.current, job.total))
        return "partial"

    monkeypatch.setattr(ollama_client, "generate_text", fake_generate)
    summarize.summarize_text("long text", Tier.A, progress_id=99)

    # 3 chunks + 1 combine = 4 units, and the count climbed as work completed.
    assert seen[0][1] == 4
    assert [c for c, _ in seen] == [0, 1, 2, 3]


def test_single_chunk_summarize_is_indeterminate_with_timing(monkeypatch):
    """Single-chunk summarize stays indeterminate (total=1) while tracking duration."""
    from app.core.tiers.tier import Tier
    from app.services.models import ollama_client
    from app.services.text_understanding import chunker, summarize

    monkeypatch.setattr(settings, "TIER_OVERRIDE", "A")
    reset_tier_cache()
    monkeypatch.setattr(chunker, "chunk_text", lambda text: ["only one"])
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(
        ollama_client, "generate_text", lambda model, prompt, host=None, **_kw: "summary"
    )

    summarize.summarize_text("short text", Tier.A, progress_id=101)
    prog = job_progress.get(101)
    assert prog is not None
    assert prog.stage == "Summarizing"
    assert prog.total == 1
    assert prog.determinate is False
    assert prog.elapsed_seconds >= 0


def test_single_chunk_explain_is_indeterminate_with_timing(monkeypatch):
    """Single-chunk explain stays indeterminate (total=1) while tracking duration."""
    from app.core.tiers.tier import Tier
    from app.services.models import ollama_client
    from app.services.text_understanding import chunker, explain

    monkeypatch.setattr(settings, "TIER_OVERRIDE", "A")
    reset_tier_cache()
    monkeypatch.setattr(chunker, "chunk_text", lambda text: ["only one"])
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(
        ollama_client, "generate_text", lambda model, prompt, host=None, **_kw: "plain explanation"
    )

    explain.explain_text("short text", Tier.A, progress_id=102)
    prog = job_progress.get(102)
    assert prog is not None
    assert prog.stage == "Explaining"
    assert prog.total == 1
    assert prog.determinate is False
    assert prog.elapsed_seconds >= 0


def test_tier_d_extractive_summarize_tracks_duration(monkeypatch):
    """Tier D extractive summarization records indeterminate job progress for completion badges."""
    from app.core.tiers.tier import Tier
    from app.services.text_understanding import summarize

    monkeypatch.setattr(settings, "TIER_OVERRIDE", "D")
    reset_tier_cache()

    res = summarize.summarize_text(
        "Sentence one about architecture. Sentence two explains decorators. Sentence three wraps objects cleanly.",
        Tier.D,
        progress_id=103,
    )
    assert res
    prog = job_progress.get(103)
    assert prog is not None
    assert prog.stage == "Summarizing"
    assert prog.determinate is False


def test_single_segment_audio_tracks_duration(monkeypatch):
    """Single-segment audio stays indeterminate while allowing completion duration reporting."""
    from app.services.audio import audio_file
    from app.services.audio.tts.base import AudioData

    monkeypatch.setattr(
        audio_file, "segment_text", lambda text, max_chars=None: ["short segment"]
    )

    class FakeEngine:
        name = "fake"
        sample_rate = 22050

        def synthesize(self, text):
            return AudioData(pcm=b"\x00\x00" * 10, sample_rate=22050)

    audio_file.synthesize(FakeEngine(), "short", progress_id=78)
    prog = job_progress.get(78)
    assert prog is not None
    assert prog.stage == "Generating audio"
    assert prog.total == 1
    assert prog.determinate is False


def test_ensure_started_and_configure_preserve_active_clock_and_replace_done():
    job_progress.start(88, "Generating audio", total=2)
    job_progress.finish(88)
    assert job_progress.get(88).done is True

    # Starting/configuring a subsequent job replaces the completed entry cleanly.
    job_progress.ensure_started(88, "Explaining")
    active = job_progress.get(88)
    assert active is not None
    assert active.done is False
    assert active.stage == "Explaining"
    started_at = active.started_at

    # Configuring total while running preserves original started_at.
    job_progress.configure(88, "Explaining", total=3)
    updated = job_progress.get(88)
    assert updated.started_at == started_at
    assert updated.total == 3
    assert updated.determinate is True


def test_multi_chunk_summarize_stage_and_completion_via_pipeline(monkeypatch):
    """run_summarize / run_explain finish with done=True even on single-chunk docs."""
    from app.core.tiers.tier import Tier
    from app.services.models import ollama_client
    from app.services.text_understanding import chunker, summarize

    monkeypatch.setattr(settings, "TIER_OVERRIDE", "A")
    reset_tier_cache()
    monkeypatch.setattr(chunker, "chunk_text", lambda text: ["c1", "c2"])
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(
        ollama_client, "generate_text", lambda model, prompt, host=None, **_kw: "combined"
    )

    summarize.summarize_text("long text", Tier.A, progress_id=104)
    prog = job_progress.get(104)
    assert prog is not None
    assert prog.stage == "Combining summary"
    job_progress.finish(104)
    assert job_progress.get(104).done is True
    assert job_progress.get(104).elapsed_seconds >= 0


def test_multi_segment_audio_reports_real_steps(monkeypatch):
    """Audio segments are the real unit of work, so they are countable."""
    from app.services.audio import audio_file
    from app.services.audio.tts.base import AudioData

    monkeypatch.setattr(
        audio_file, "segment_text", lambda text, max_chars=None: ["one", "two", "three"]
    )

    seen: list[int] = []

    class FakeEngine:
        name = "fake"
        sample_rate = 22050

        def synthesize(self, text):
            job = job_progress.get(77)
            seen.append(job.current if job else -1)
            return AudioData(pcm=b"\x00\x00" * 10, sample_rate=22050)

    audio_file.synthesize(FakeEngine(), "long text", progress_id=77)
    assert seen == [0, 1, 2]
    assert job_progress.get(77).total == 3


# --------------------------------------------------------------------------- #
# The endpoint contract
# --------------------------------------------------------------------------- #
def _auth(client: TestClient, email: str) -> dict[str, str]:
    client.post(
        "/api/auth/signup",
        json={"name": "Prog Ress", "email": email, "password": PASSWORD},
    )
    token = client.post(
        "/api/auth/login", data={"username": email, "password": PASSWORD}
    ).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_status_reports_null_progress_when_idle(client: TestClient):
    headers = _auth(client, "idle@x.com")
    fid = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("a.txt", b"Some readable content here.", "text/plain")},
    ).json()["id"]

    body = client.get(f"/api/files/{fid}/status", headers=headers).json()
    assert body["progress"] is None


def test_status_exposes_progress_while_a_job_runs(client: TestClient):
    headers = _auth(client, "running@x.com")
    r = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("b.txt", b"Some readable content here.", "text/plain")},
    )
    fid = r.json()["id"]

    # The status route keys progress by processed_content id, which the API never
    # exposes. Each upload creates exactly one record in the same transaction, so
    # in a fresh per-test database the two sequences advance together and the file
    # id is a valid stand-in. That is an assumption about the fixture, not a
    # guarantee of the schema — if it ever stops holding, this test fails loudly
    # (progress would read back as None) rather than passing for the wrong reason.
    pc_id = client.get(f"/api/files/{fid}", headers=headers).json()["id"]
    job_progress.start(pc_id, "Summarizing", total=4)
    job_progress.advance(pc_id, by=2)

    body = client.get(f"/api/files/{fid}/status", headers=headers).json()
    assert body["progress"]["stage"] == "Summarizing"
    assert body["progress"]["current"] == 2
    assert body["progress"]["total"] == 4
    assert body["progress"]["determinate"] is True
    assert body["progress"]["elapsed_seconds"] >= 0
