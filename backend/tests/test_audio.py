"""Tests for the Audio Generation module (Audio brief; §2.3 / §8.6, FR-14–FR-17).

Model-free by construction (mirrors the existing suites): the TTS engine is a
fake injected through the ``factory.get_tts_engine`` seam, and the Text
Understanding functions are mocked through ``summarize_text`` / ``explain_text`` —
so nothing here needs a real TTS package, a GPU, Ollama, or sumy. The stdlib
``wave`` path runs for real, so segmentation/concatenation/duration are exercised
genuinely. ``TestClient`` runs BackgroundTasks synchronously, so the final status
is settled by the time the trigger returns; a follow-up GET reads the outcome.

Sections mirror the build order and the brief's test list: registry ("tts role"),
TTS factory, audio_file / long text, OutputModeController, crud upsert (1:1),
pipeline, endpoints / auth, and an optional skippable real-Piper integration test.
"""

from __future__ import annotations

import io
import itertools
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

import app.api.routes.audio as audio_routes
import app.models  # noqa: F401  (registers tables on Base.metadata)
import app.services.image_understanding.pipeline as iu_pipeline
from app.core.config import settings
from app.core.tiers import reset_tier_cache
from app.core.tiers.tier import Tier
from app.crud import audio as audio_crud
from app.db.base import Base
from app.models.enums import (
    FileCategory,
    FileType,
    OutputMode,
    ProcessingStatus,
)
from app.models.processed_content import ProcessedContent
from app.models.uploaded_file import UploadedFile
from app.models.user import User
from app.services.audio import audio_file
from app.services.audio.output_mode import (
    ExplainNotAvailableError,
    OutputModeController,
)
from app.services.audio.tts import factory as tts_factory
from app.services.audio.tts.base import AudioData
from app.services.audio.tts.kokoro import KokoroEngine
from app.services.models import registry, runtime
from app.services.models.errors import ModelUnavailableError
from app.services.models.registry import Engine
from app.services.text_understanding import explain as explain_service
from app.services.text_understanding import summarize as summarize_service

PASSWORD = "supersecret"
EMAIL_A = "alice@example.com"
EMAIL_B = "bob@example.com"


# --------------------------------------------------------------------------- #
# Fixtures & helpers
# --------------------------------------------------------------------------- #
@pytest.fixture(autouse=True)
def _tmp_storage(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path / "storage"))


@pytest.fixture(autouse=True)
def _reset_tier_and_runtime():
    """Keep the cached tier + resident models from leaking across tests."""
    reset_tier_cache()
    runtime.reset_runtime()
    yield
    reset_tier_cache()
    runtime.reset_runtime()


@pytest.fixture()
def db_session() -> Session:
    """A standalone in-memory DB session for the controller/crud unit tests."""
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSessionLocal = sessionmaker(
        bind=engine, autoflush=False, autocommit=False, expire_on_commit=False
    )
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()
        Base.metadata.drop_all(bind=engine)
        engine.dispose()


_pc_counter = itertools.count(1)


def _make_pc(
    db: Session,
    *,
    extracted_text: str = "Body text.",
    summary: str | None = None,
    explanation: str | None = None,
    status: ProcessingStatus = ProcessingStatus.EXTRACTED,
) -> ProcessedContent:
    """Persist a ProcessedContent, with a real parent file, for the unit tests.

    This used to insert a dangling foreign key and note that SQLite was not
    enforcing them. It is now enforced (db/session.py), so the parent rows are
    created for real — which is what these tests always meant anyway.
    """
    n = next(_pc_counter)
    user = User(name=f"u{n}", email=f"pc{n}@example.com", hashed_password="x")
    db.add(user)
    db.flush()
    uf = UploadedFile(
        user_id=user.id,
        original_filename=f"doc{n}.txt",
        stored_path=f"uploads/{user.id}/{n}/original.txt",
        file_type=FileType.TXT,
        category=FileCategory.DOCUMENT,
        mime_type="text/plain",
        size_bytes=10,
    )
    db.add(uf)
    db.flush()

    pc = ProcessedContent(
        uploaded_file_id=uf.id,
        status=status,
        extracted_text=extracted_text,
        summary=summary,
        explanation=explanation,
    )
    db.add(pc)
    db.commit()
    db.refresh(pc)
    return pc


class _FakeTTS:
    """Fake engine: emits a fixed-size PCM block per call (a valid tiny WAV once
    written), and records how many times it was called."""

    name = "faketts"
    sample_rate = 16000

    def __init__(self, frames: int = 240) -> None:
        self._frames = frames
        self.calls = 0

    def synthesize(self, text: str) -> AudioData:
        self.calls += 1
        return AudioData(pcm=b"\x04\x00" * self._frames, sample_rate=self.sample_rate)


class _BoomTTS:
    name = "boom"
    sample_rate = 16000

    def synthesize(self, text: str) -> AudioData:
        raise RuntimeError("Traceback: secret internal detail at line 5")


def _mock_tts(monkeypatch, engine=None):
    """Inject a fake TTS engine through the factory seam the pipeline uses.

    Accepts ``voice`` because the pipeline passes the listener's preference
    through; swallowing it here keeps the double matching the real signature.
    """
    engine = engine or _FakeTTS()
    monkeypatch.setattr(
        tts_factory, "get_tts_engine", lambda tier, gpu, voice=None: engine
    )
    return engine


def _register(client: TestClient, email: str) -> dict[str, str]:
    client.post(
        "/api/auth/signup",
        json={"name": email.split("@")[0], "email": email, "password": PASSWORD},
    )
    token = client.post(
        "/api/auth/login", data={"username": email, "password": PASSWORD}
    ).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _force_tier(monkeypatch, tier: str) -> None:
    monkeypatch.setattr(settings, "TIER_OVERRIDE", tier)
    reset_tier_cache()


def _upload(client: TestClient, headers, filename: str, content: bytes):
    return client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": (filename, content, "application/octet-stream")},
    )


def _extracted_txt(client: TestClient, headers, text: str) -> int:
    """Upload a .txt (extraction runs synchronously) → an EXTRACTED record."""
    fid = _upload(client, headers, "doc.txt", text.encode("utf-8")).json()["id"]
    assert _detail(client, headers, fid)["status"] == "EXTRACTED"
    return fid


def _png_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (16, 16), (200, 30, 30)).save(buf, format="PNG")
    return buf.getvalue()


def _detail(client, headers, fid):
    return client.get(f"/api/files/{fid}", headers=headers).json()


def _generate(client, headers, monkeypatch, fid, mode="full_text"):
    """Generate audio for a file (installs the fake TTS + mocks summarize/explain)."""
    _mock_tts(monkeypatch)
    if mode == "summarize":
        monkeypatch.setattr(summarize_service, "summarize_text", lambda t, tier, **kw: "Sum.")
    if mode == "explain":
        monkeypatch.setattr(explain_service, "explain_text", lambda t, tier, **kw: "Plain.")
    return client.post(f"/api/files/{fid}/audio", headers=headers, json={"mode": mode})


def _list_wavs() -> list[Path]:
    return sorted(Path(settings.STORAGE_DIR).glob("audio/*/*/*.wav"))


# --------------------------------------------------------------------------- #
# Registry — the "tts role" per tier (§8.6)
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize("tier", list(Tier))
@pytest.mark.parametrize("gpu", [True, False])
def test_resolve_tts_is_kokoro_on_every_tier(tier, gpu):
    """One voice everywhere, GPU or not.

    This replaces the old per-tier table (A+GPU→Chatterbox, C→Piper). Chatterbox
    was dropped because its library caps generation at 1000 tokens — ~40s of
    audio — with no parameter to raise it, so longer text was silently
    truncated. Kokoro has no such ceiling and stays faster than real-time on
    CPU, which is what lets a single engine serve every tier.
    """
    assert registry.resolve_tts(tier, gpu).engine is Engine.KOKORO
    # No Ollama tag — each engine wrapper carries its own voice-model id.
    assert registry.resolve_tts(tier, gpu).model is None


def test_check_tts_available_raises_when_engine_missing(monkeypatch):
    # Tier C is Kokoro now, like every other tier.
    monkeypatch.setattr(registry, "_kokoro_present", lambda: False)
    with pytest.raises(ModelUnavailableError) as exc:
        registry.check_tts_available(Tier.C, False)
    assert "Kokoro" in str(exc.value)  # actionable install hint


def test_check_tts_available_ok_when_present(monkeypatch):
    monkeypatch.setattr(registry, "_kokoro_present", lambda: True)
    registry.check_tts_available(Tier.B, False)      # must not raise
    registry.check_tts_available(Tier.A, True)        # must not raise (unified Kokoro)


# --------------------------------------------------------------------------- #
# TTS factory — the exact selection/fallback table
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize("tier", list(Tier))
@pytest.mark.parametrize("gpu", [True, False])
def test_factory_returns_kokoro_on_every_tier(tier, gpu):
    assert isinstance(tts_factory.get_tts_engine(tier, gpu), KokoroEngine)


def test_factory_instantiation_is_cheap_no_package_import():
    """Building an engine must not import its TTS package (lazy model load)."""
    engine = tts_factory.get_tts_engine(Tier.A, True)
    assert engine.name == "kokoro" and engine.sample_rate == 24000


def test_factory_passes_the_listeners_voice_through():
    """The saved preference has to reach the engine, or it silently does nothing."""
    engine = tts_factory.get_tts_engine(Tier.A, True, voice="am_michael")
    assert engine._voice == "am_michael"
    # British ids must bring their own pipeline language, or they mispronounce.
    assert tts_factory.get_tts_engine(Tier.A, True, voice="bm_george")._lang_code == "b"
    # An unknown id falls back rather than breaking playback entirely.
    assert tts_factory.get_tts_engine(Tier.A, True, voice="nope")._voice == "af_heart"


# --------------------------------------------------------------------------- #
# Audio file / segmentation / long text (stdlib wave — no soundfile/numpy)
# --------------------------------------------------------------------------- #
def test_segment_short_text_is_single_segment():
    assert audio_file.segment_text("A short line to speak.", 2000) == [
        "A short line to speak."
    ]


def test_segment_long_text_splits_on_sentences_within_max():
    text = ("Sentence number one is here. " * 30).strip()
    segments = audio_file.segment_text(text, 100)
    assert len(segments) > 1
    assert all(len(s) <= 100 for s in segments)
    # Boundaries fall after sentence-ending punctuation.
    for seg in segments[:-1]:
        assert seg.endswith(".")


def test_segment_hard_splits_a_too_long_sentence():
    # One sentence with no internal boundary, longer than the limit.
    text = "word " * 60  # 300 chars, single "sentence"
    segments = audio_file.segment_text(text.strip(), 50)
    assert len(segments) > 1
    assert all(len(s) <= 50 for s in segments)


def test_render_long_text_multiple_calls_concatenated_duration_matches(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(settings, "TTS_MAX_CHARS_PER_SEGMENT", 40)
    engine = _FakeTTS(frames=80)  # 80 frames @ 16 kHz per call
    text = (
        "First sentence here now. Second sentence here now. "
        "Third sentence here now. Fourth sentence ends it."
    )
    out = tmp_path / "long.wav"
    name, duration = audio_file.render(engine, text, out)

    assert name == "faketts"
    assert engine.calls > 1                                  # multiple synth calls
    expected = (80 * engine.calls) / 16000                   # concatenated frames
    assert abs(duration - expected) < 1e-9
    # Duration is derived by reading the WAV back with the stdlib wave module.
    assert abs(audio_file.wav_duration_seconds(out) - expected) < 1e-9
    # A real, valid RIFF/WAVE file was written.
    head = out.read_bytes()[:12]
    assert head[:4] == b"RIFF" and head[8:12] == b"WAVE"


def test_synthesize_blank_text_raises():
    with pytest.raises(ValueError):
        audio_file.synthesize(_FakeTTS(), "   ")


def test_audio_relpath_shape():
    assert (
        audio_file.audio_relpath(7, 42, OutputMode.SUMMARIZE)
        == "audio/7/42/summarize.wav"
    )


# --------------------------------------------------------------------------- #
# OutputModeController (§10.2)
# --------------------------------------------------------------------------- #
def test_full_text_returns_extracted_verbatim(db_session):
    pc = _make_pc(db_session, extracted_text="The complete body, read aloud.")
    out = OutputModeController.resolve_source_text(
        db_session, pc, OutputMode.FULL_TEXT, Tier.A
    )
    assert out == "The complete body, read aloud."


TEMPLATED_NOTES = (
    "## 1. Risk Event\n"
    "## Definition / Concept\n"
    "A risk event may affect the project.\n\n"
    "## 2. Project Risk Management\n"
    "## Definition / Concept\n"
    "It is a systematic process.\n\n"
    "## 3. Types of Risk\n"
    "## Definition / Concept\n"
    "Risks fall into two camps.\n"
)


def test_full_text_skips_labels_the_heading_above_already_covered(db_session):
    pc = _make_pc(db_session, extracted_text=TEMPLATED_NOTES)
    out = OutputModeController.resolve_source_text(
        db_session, pc, OutputMode.FULL_TEXT, Tier.A
    )
    assert "Definition" not in out
    # The section's own name — the part the listener actually needs — remains,
    # as does every word of the document's content.
    assert "Risk Event." in out
    assert "A risk event may affect the project." in out


def test_the_preference_reaches_narration(db_session):
    """Turning it off must actually restore the labels, or the switch is a lie."""
    pc = _make_pc(db_session, extracted_text=TEMPLATED_NOTES)
    out = OutputModeController.resolve_source_text(
        db_session, pc, OutputMode.FULL_TEXT, Tier.A, skip_redundant_headings=False
    )
    assert "Definition / Concept." in out


def test_label_decisions_are_cached_so_a_rerun_costs_nothing(db_session, monkeypatch):
    """Regenerating audio, or switching voice, must not re-ask the model."""
    from app.services.audio import heading_labels

    calls = []

    def _judge(text, tier):
        calls.append(text)
        return {"definition / concept"}

    monkeypatch.setattr(heading_labels, "labels_to_skip", _judge)

    pc = _make_pc(db_session, extracted_text=TEMPLATED_NOTES)
    first = OutputModeController.resolve_source_text(
        db_session, pc, OutputMode.FULL_TEXT, Tier.A
    )
    second = OutputModeController.resolve_source_text(
        db_session, pc, OutputMode.FULL_TEXT, Tier.A
    )

    assert len(calls) == 1, "the second narration re-asked the model"
    assert first == second
    assert "Definition" not in first


def test_editing_the_text_invalidates_the_cached_decision(db_session, monkeypatch):
    """A verdict must never be applied to content it was not judged against."""
    from app.services.audio import heading_labels

    calls = []

    def _judge(text, tier):
        calls.append(text)
        return set()

    monkeypatch.setattr(heading_labels, "labels_to_skip", _judge)

    pc = _make_pc(db_session, extracted_text=TEMPLATED_NOTES)
    OutputModeController.resolve_source_text(db_session, pc, OutputMode.FULL_TEXT, Tier.A)

    pc.extracted_text = TEMPLATED_NOTES + "\n## 4. More Risk\n## Definition / Concept\nMore.\n"
    db_session.add(pc)
    db_session.commit()
    OutputModeController.resolve_source_text(db_session, pc, OutputMode.FULL_TEXT, Tier.A)

    assert len(calls) == 2, "a stale decision was reused after the text changed"


def test_a_corrupt_cache_costs_a_recomputation_not_the_recording(db_session, monkeypatch):
    from app.services.audio import heading_labels

    monkeypatch.setattr(heading_labels, "labels_to_skip", lambda text, tier: set())

    pc = _make_pc(db_session, extracted_text=TEMPLATED_NOTES)
    pc.narration_labels = "{not json at all"
    db_session.add(pc)
    db_session.commit()

    out = OutputModeController.resolve_source_text(
        db_session, pc, OutputMode.FULL_TEXT, Tier.A
    )
    assert "A risk event may affect the project." in out


def test_narration_preference_never_changes_the_stored_text(db_session):
    """The screen and the download must keep every heading."""
    pc = _make_pc(db_session, extracted_text=TEMPLATED_NOTES)
    OutputModeController.resolve_source_text(
        db_session, pc, OutputMode.FULL_TEXT, Tier.A
    )
    db_session.refresh(pc)
    assert pc.extracted_text == TEMPLATED_NOTES


def test_full_text_blank_raises(db_session):
    pc = _make_pc(db_session, extracted_text="   ")
    with pytest.raises(ValueError):
        OutputModeController.resolve_source_text(
            db_session, pc, OutputMode.FULL_TEXT, Tier.A
        )


def test_summarize_uses_existing_summary_without_regenerating(db_session, monkeypatch):
    monkeypatch.setattr(
        summarize_service, "summarize_text",
        lambda *a, **k: pytest.fail("must not regenerate when summary present"),
    )
    pc = _make_pc(db_session, extracted_text="body", summary="Existing summary.")
    out = OutputModeController.resolve_source_text(
        db_session, pc, OutputMode.SUMMARIZE, Tier.A
    )
    assert out == "Existing summary."


def test_summarize_generates_and_stores_when_absent(db_session, monkeypatch):
    monkeypatch.setattr(
        summarize_service, "summarize_text", lambda text, tier, **kw: "Fresh summary."
    )
    pc = _make_pc(db_session, extracted_text="a fairly long body", summary=None)
    out = OutputModeController.resolve_source_text(
        db_session, pc, OutputMode.SUMMARIZE, Tier.B
    )
    assert out == "Fresh summary."
    assert pc.summary == "Fresh summary."               # stored in the column
    assert pc.status is ProcessingStatus.EXTRACTED       # status NOT changed here


def test_explain_generates_and_stores_on_a_and_b(db_session, monkeypatch):
    monkeypatch.setattr(explain_service, "explain_text", lambda text, tier, **kw: "Plain words.")
    pc = _make_pc(db_session, extracted_text="body", explanation=None)
    out = OutputModeController.resolve_source_text(
        db_session, pc, OutputMode.EXPLAIN, Tier.A
    )
    assert out == "Plain words."
    assert pc.explanation == "Plain words."


def test_explain_uses_existing_explanation(db_session, monkeypatch):
    monkeypatch.setattr(
        explain_service, "explain_text",
        lambda *a, **k: pytest.fail("must not regenerate when explanation present"),
    )
    pc = _make_pc(db_session, extracted_text="body", explanation="Already explained.")
    out = OutputModeController.resolve_source_text(
        db_session, pc, OutputMode.EXPLAIN, Tier.B
    )
    assert out == "Already explained."


def test_explain_raises_on_tier_d(db_session):
    pc = _make_pc(db_session, extracted_text="body")
    for tier in (Tier.D, Tier.BELOW_MIN):
        with pytest.raises(ExplainNotAvailableError):
            OutputModeController.resolve_source_text(
                db_session, pc, OutputMode.EXPLAIN, tier
            )


# --------------------------------------------------------------------------- #
# crud.audio — one-to-one upsert
# --------------------------------------------------------------------------- #
def test_upsert_updates_in_place_within_a_mode(db_session):
    """Re-running the SAME mode replaces that mode's row rather than adding one."""
    pc = _make_pc(db_session, extracted_text="body")
    first = audio_crud.upsert(
        db_session, pc.id,
        output_mode=OutputMode.FULL_TEXT,
        file_path="audio/1/1/full_text.wav",
        duration_seconds=1.0,
        engine="piper",
    )
    assert first.id is not None and first.audio_format == "wav"

    again = audio_crud.upsert(
        db_session, pc.id,
        output_mode=OutputMode.FULL_TEXT,
        file_path="audio/1/1/full_text.wav",
        duration_seconds=3.0,
        engine="kokoro",
    )
    assert again.id == first.id
    assert again.duration_seconds == 3.0 and again.engine == "kokoro"
    assert len(audio_crud.list_for_processed_content(db_session, pc.id)) == 1


def test_each_mode_keeps_its_own_audio(db_session):
    """The three readings coexist.

    They used to overwrite each other: audio was 1:1 with the document, so
    generating a summary reading destroyed the full-text one already there, and
    the UI could only report a single document-level "has audio" — which is why
    finishing one mode marked all three complete.
    """
    pc = _make_pc(db_session, extracted_text="body")
    for mode, seconds in (
        (OutputMode.FULL_TEXT, 1.0),
        (OutputMode.SUMMARIZE, 2.5),
        (OutputMode.EXPLAIN, 4.0),
    ):
        audio_crud.upsert(
            db_session, pc.id,
            output_mode=mode,
            file_path=f"audio/1/1/{mode.value}.wav",
            duration_seconds=seconds,
            engine="kokoro",
        )

    assert len(audio_crud.list_for_processed_content(db_session, pc.id)) == 3

    # Each mode resolves to its own recording.
    for mode, seconds in (
        (OutputMode.FULL_TEXT, 1.0),
        (OutputMode.SUMMARIZE, 2.5),
        (OutputMode.EXPLAIN, 4.0),
    ):
        got = audio_crud.get_by_processed_content(db_session, pc.id, mode)
        assert got.output_mode is mode
        assert got.duration_seconds == seconds
        assert got.file_path.endswith(f"{mode.value}.wav")


# --------------------------------------------------------------------------- #
# Pipeline (fake TTS engine writing a small WAV)
# --------------------------------------------------------------------------- #
def test_full_text_audio_created_and_completed(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "First sentence. Second sentence.")
    _mock_tts(monkeypatch)

    r = client.post(f"/api/files/{fid}/audio", headers=auth, json={"mode": "full_text"})
    assert r.status_code == 200
    assert r.json()["status"] == "GENERATING_AUDIO"      # response reflects in-progress

    assert client.get(f"/api/files/{fid}/status", headers=auth).json()["status"] == "COMPLETED"
    info = client.get(f"/api/files/{fid}/audio/info", headers=auth).json()
    assert info["available"] is True
    assert info["mode"] == "full_text"
    assert info["format"] == "wav"
    assert info["engine"] == "faketts"
    assert info["duration_seconds"] > 0


def test_summarize_audio_generates_summary_then_speaks(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "Body text to be summarized and spoken.")
    _mock_tts(monkeypatch)
    monkeypatch.setattr(summarize_service, "summarize_text", lambda text, tier, **kw: "Generated summary.")

    client.post(f"/api/files/{fid}/audio", headers=auth, json={"mode": "summarize"})

    assert client.get(f"/api/files/{fid}/status", headers=auth).json()["status"] == "COMPLETED"
    detail = _detail(client, auth, fid)
    assert detail["summary"] == "Generated summary."      # generated + stored
    assert detail["explanation"] is None                  # distinct feature untouched
    assert client.get(f"/api/files/{fid}/audio/info", headers=auth).json()["mode"] == "summarize"


def test_generating_a_second_mode_keeps_the_first(client: TestClient, monkeypatch):
    """Both readings survive, on disk and in the API.

    Generating a second mode used to delete the first one's file and overwrite
    the single row, so a full-text reading you had waited minutes for vanished
    the moment you asked for a summary reading.
    """
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "Alpha sentence. Beta sentence.")
    _mock_tts(monkeypatch)
    monkeypatch.setattr(summarize_service, "summarize_text", lambda t, tier, **kw: "A summary.")

    client.post(f"/api/files/{fid}/audio", headers=auth, json={"mode": "full_text"})
    assert {p.name for p in _list_wavs()} == {"full_text.wav"}

    client.post(f"/api/files/{fid}/audio", headers=auth, json={"mode": "summarize"})
    assert {p.name for p in _list_wavs()} == {"full_text.wav", "summarize.wav"}

    info = client.get(f"/api/files/{fid}/audio/info", headers=auth).json()
    assert set(info["by_mode"]) == {"full_text", "summarize"}
    assert info["by_mode"]["full_text"]["available"] is True
    # Explain was never generated, and must not claim to exist.
    assert "explain" not in info["by_mode"]

    # Each mode streams its own recording.
    for mode in ("full_text", "summarize"):
        r = client.get(f"/api/files/{fid}/audio?mode={mode}", headers=auth)
        assert r.status_code == 200
    assert client.get(f"/api/files/{fid}/audio?mode=explain", headers=auth).status_code == 404


def test_tts_failure_is_sanitized(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "Some body text.")
    _mock_tts(monkeypatch, _BoomTTS())

    # The request itself still succeeds (failure happens in the background task).
    assert client.post(
        f"/api/files/{fid}/audio", headers=auth, json={"mode": "full_text"}
    ).status_code == 200

    st = client.get(f"/api/files/{fid}/status", headers=auth).json()
    assert st["status"] == "FAILED"
    assert st["error_message"]
    assert "Traceback" not in st["error_message"]
    assert "secret internal detail" not in st["error_message"]


def test_model_unavailable_surfaces_actionable_message(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "Some body text.")

    class _Unavailable:
        name = "x"
        sample_rate = 16000

        def synthesize(self, text):
            raise ModelUnavailableError(
                "This tier's voice requires Kokoro-82M — run `pip install kokoro soundfile`."
            )

    _mock_tts(monkeypatch, _Unavailable())
    client.post(f"/api/files/{fid}/audio", headers=auth, json={"mode": "full_text"})

    st = client.get(f"/api/files/{fid}/status", headers=auth).json()
    assert st["status"] == "FAILED"
    assert "pip install kokoro" in st["error_message"]  # actionable, surfaced


# --------------------------------------------------------------------------- #
# Endpoints / auth / ownership
# --------------------------------------------------------------------------- #
def test_generate_without_token_401(client: TestClient):
    assert client.post("/api/files/1/audio", json={"mode": "full_text"}).status_code == 401


def test_generate_missing_file_404(client: TestClient):
    auth = _register(client, EMAIL_A)
    assert client.post(
        "/api/files/9999/audio", headers=auth, json={"mode": "full_text"}
    ).status_code == 404


def test_generate_other_users_file_404(client: TestClient, monkeypatch):
    alice = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, alice, "Alice's private body text.")
    bob = _register(client, EMAIL_B)
    assert client.post(
        f"/api/files/{fid}/audio", headers=bob, json={"mode": "full_text"}
    ).status_code == 404


def test_generate_not_ready_returns_409(client: TestClient, monkeypatch):
    # An image still awaiting OCR has no extracted_text → not ready for audio.
    # Extraction chains the OCR pass itself now, so that one hop is stubbed to
    # hold the file mid-pipeline rather than letting it run to completion.
    auth = _register(client, EMAIL_A)
    monkeypatch.setattr(iu_pipeline, "process_file", lambda *a, **k: None)
    fid = _upload(client, auth, "pic.png", _png_bytes()).json()["id"]
    assert _detail(client, auth, fid)["status"] == "PENDING_OCR"
    r = client.post(f"/api/files/{fid}/audio", headers=auth, json={"mode": "full_text"})
    assert r.status_code == 409
    assert "not ready" in r.json()["detail"].lower()


def test_generate_conflict_when_already_running(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "Body text for audio generation.")
    # No-op the background task so the record stays at GENERATING_AUDIO.
    monkeypatch.setattr(audio_routes, "run_audio_generation", lambda *a, **k: None)

    first = client.post(f"/api/files/{fid}/audio", headers=auth, json={"mode": "full_text"})
    assert first.status_code == 200 and first.json()["status"] == "GENERATING_AUDIO"

    second = client.post(f"/api/files/{fid}/audio", headers=auth, json={"mode": "full_text"})
    assert second.status_code == 409
    assert "already running" in second.json()["detail"].lower()


def test_explain_audio_rejected_400_on_tier_d(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "D")
    fid = _extracted_txt(client, auth, "Some content that would need explaining.")
    monkeypatch.setattr(
        tts_factory, "get_tts_engine",
        lambda *a, **k: pytest.fail("Tier D explain must be rejected before TTS"),
    )
    r = client.post(f"/api/files/{fid}/audio", headers=auth, json={"mode": "explain"})
    assert r.status_code == 400
    assert "not available" in r.json()["detail"].lower()
    # The record is untouched — still usable for Full Text / Summarize.
    assert _detail(client, auth, fid)["status"] == "EXTRACTED"


def test_generate_invalid_mode_422(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "Body text.")
    assert client.post(
        f"/api/files/{fid}/audio", headers=auth, json={"mode": "nonsense"}
    ).status_code == 422


# --------------------------------------------------------------------------- #
# Playback (stream, Range) + download
# --------------------------------------------------------------------------- #
def test_stream_serves_wav_owner_only(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "First sentence. Second sentence.")
    _generate(client, auth, monkeypatch, fid)

    r = client.get(f"/api/files/{fid}/audio", headers=auth)
    assert r.status_code == 200
    assert r.headers["content-type"] == "audio/wav"
    assert r.headers.get("accept-ranges") == "bytes"
    assert r.content[:4] == b"RIFF" and r.content[8:12] == b"WAVE"

    bob = _register(client, EMAIL_B)
    assert client.get(f"/api/files/{fid}/audio", headers=bob).status_code == 404


def test_stream_404_when_no_audio_yet(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "Body text, no audio generated.")
    assert client.get(f"/api/files/{fid}/audio", headers=auth).status_code == 404


def test_stream_honors_range_request(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "First sentence. Second sentence.")
    _generate(client, auth, monkeypatch, fid)

    total = len(client.get(f"/api/files/{fid}/audio", headers=auth).content)
    r = client.get(f"/api/files/{fid}/audio", headers={**auth, "Range": "bytes=0-9"})
    assert r.status_code == 206
    assert r.headers["content-range"] == f"bytes 0-9/{total}"
    assert r.headers.get("accept-ranges") == "bytes"
    assert len(r.content) == 10


def test_stream_unsatisfiable_range_416(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "First sentence. Second sentence.")
    _generate(client, auth, monkeypatch, fid)
    r = client.get(f"/api/files/{fid}/audio", headers={**auth, "Range": "bytes=99999999-"})
    assert r.status_code == 416


def test_download_has_attachment_disposition(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "First sentence. Second sentence.")
    _generate(client, auth, monkeypatch, fid)

    r = client.get(f"/api/files/{fid}/audio/download", headers=auth)
    assert r.status_code == 200
    assert r.headers["content-type"] == "audio/wav"
    disposition = r.headers.get("content-disposition", "")
    assert "attachment" in disposition and ".wav" in disposition


def test_download_404_when_no_audio_yet(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "Body text, no audio generated.")
    assert client.get(f"/api/files/{fid}/audio/download", headers=auth).status_code == 404


# --------------------------------------------------------------------------- #
# GET /audio/info — the additive "audio block"
# --------------------------------------------------------------------------- #
def test_audio_info_requires_auth(client: TestClient):
    assert client.get("/api/files/1/audio/info").status_code == 401


def test_audio_info_reports_availability(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "First sentence. Second sentence.")

    before = client.get(f"/api/files/{fid}/audio/info", headers=auth).json()
    assert before == {
        "available": False, "mode": None, "duration_seconds": None,
        "format": None, "engine": None, "by_mode": {},
    }

    _generate(client, auth, monkeypatch, fid)
    after = client.get(f"/api/files/{fid}/audio/info", headers=auth).json()
    assert after["available"] is True
    assert after["mode"] == "full_text" and after["format"] == "wav"
    # Only the mode that was generated appears — the others must not be implied.
    assert set(after["by_mode"]) == {"full_text"}


def test_audio_info_other_users_file_404(client: TestClient, monkeypatch):
    alice = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, alice, "Alice's body text.")
    bob = _register(client, EMAIL_B)
    assert client.get(f"/api/files/{fid}/audio/info", headers=bob).status_code == 404


# --------------------------------------------------------------------------- #
# Muted passages — the reader's own choice, not a judgement
# --------------------------------------------------------------------------- #
MUTABLE = (
    "## Memory Management\n"
    "(Operating System - Finals Preparation)\n\n"
    "Memory is one of the most important resources.\n"
    "A program must be loaded into main memory.\n"
)


def test_a_muted_passage_is_not_spoken(db_session):
    from app.services.audio import narration_prefs

    pc = _make_pc(db_session, extracted_text=MUTABLE)
    narration_prefs.set_muted_lines(pc, ["A program must be loaded into main memory."])
    db_session.add(pc)
    db_session.commit()

    spoken = OutputModeController.resolve_source_text(
        db_session, pc, OutputMode.FULL_TEXT, Tier.A
    )
    assert "A program must be loaded" not in spoken
    assert "Memory is one of the most important resources." in spoken


def test_muting_never_changes_the_stored_text(db_session):
    """The page and the download must still show the whole document."""
    from app.services.audio import narration_prefs

    pc = _make_pc(db_session, extracted_text=MUTABLE)
    narration_prefs.set_muted_lines(pc, ["A program must be loaded into main memory."])
    db_session.add(pc)
    db_session.commit()
    OutputModeController.resolve_source_text(db_session, pc, OutputMode.FULL_TEXT, Tier.A)

    db_session.refresh(pc)
    assert pc.extracted_text == MUTABLE


def test_muting_applies_even_with_cleaner_listening_off(db_session):
    """Turning off the automatic tidying is not a request to hear what you muted."""
    from app.services.audio import narration_prefs

    pc = _make_pc(db_session, extracted_text=MUTABLE)
    narration_prefs.set_muted_lines(pc, ["A program must be loaded into main memory."])
    db_session.add(pc)
    db_session.commit()

    spoken = OutputModeController.resolve_source_text(
        db_session, pc, OutputMode.FULL_TEXT, Tier.A, skip_redundant_headings=False
    )
    assert "A program must be loaded" not in spoken


def test_muted_choices_survive_an_automatic_recompute(db_session):
    """A machine judgement being redone must not quietly un-mute a passage."""
    from app.services.audio import narration_prefs

    pc = _make_pc(db_session, extracted_text=MUTABLE)
    narration_prefs.set_muted_lines(pc, ["A program must be loaded into main memory."])
    narration_prefs.remember_automatic(pc, "some-digest", {"a label"}, {"a line"})
    db_session.add(pc)
    db_session.commit()

    assert narration_prefs.muted_lines(pc) == {"a program must be loaded into main memory."}


def test_setting_muted_lines_replaces_rather_than_appends(db_session):
    from app.services.audio import narration_prefs

    pc = _make_pc(db_session, extracted_text=MUTABLE)
    narration_prefs.set_muted_lines(pc, ["one", "two"])
    stored = narration_prefs.set_muted_lines(pc, ["three"])
    assert stored == {"three"}


def test_muting_endpoint_round_trips(client: TestClient):
    headers = _register(client, "mute@x.com")
    fid = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("notes.txt", MUTABLE.encode(), "text/plain")},
    ).json()["id"]

    r = client.put(
        f"/api/files/{fid}/narration/muted",
        headers=headers,
        json={"lines": ["A program must be loaded into main memory."]},
    )
    assert r.status_code == 200, r.text
    assert r.json()["lines"] == ["a program must be loaded into main memory."]

    got = client.get(f"/api/files/{fid}/narration/muted", headers=headers)
    assert got.json()["lines"] == ["a program must be loaded into main memory."]
    assert got.json()["phrases"] == []


def test_muting_endpoint_round_trips_phrases(client: TestClient):
    headers = _register(client, "mute_phrase@x.com")
    fid = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("notes.txt", MUTABLE.encode(), "text/plain")},
    ).json()["id"]

    r = client.put(
        f"/api/files/{fid}/narration/muted",
        headers=headers,
        json={
            "lines": ["A program must be loaded into main memory."],
            "phrases": ["must be loaded"],
        },
    )
    assert r.status_code == 200, r.text
    assert r.json()["lines"] == ["a program must be loaded into main memory."]
    assert r.json()["phrases"] == ["must be loaded"]

    got = client.get(f"/api/files/{fid}/narration/muted", headers=headers)
    assert got.json()["lines"] == ["a program must be loaded into main memory."]
    assert got.json()["phrases"] == ["must be loaded"]


def test_muting_another_users_file_is_404(client: TestClient):
    alice = _register(client, "alice_mute@x.com")
    fid = client.post(
        "/api/files/upload",
        headers=alice,
        files={"file": ("notes.txt", MUTABLE.encode(), "text/plain")},
    ).json()["id"]
    bob = _register(client, "bob_mute@x.com")

    r = client.put(f"/api/files/{fid}/narration/muted", headers=bob, json={"lines": []})
    assert r.status_code == 404


def test_editing_a_muted_line_drops_its_mute(db_session):
    """Otherwise the mute silently stops applying and the passage returns."""
    from app.services.audio import narration_prefs
    from app.services.content_edit import edit_content

    pc = _make_pc(db_session, extracted_text=MUTABLE)
    narration_prefs.set_muted_lines(pc, ["A program must be loaded into main memory."])
    db_session.add(pc)
    db_session.commit()

    edited = MUTABLE.replace(
        "A program must be loaded into main memory.",
        "A program is loaded into memory before it runs.",
    )
    edit_content(db_session, pc, OutputMode.FULL_TEXT, edited)

    assert narration_prefs.muted_lines(pc) == set()


def test_editing_elsewhere_leaves_other_mutes_alone(db_session):
    """Changing one paragraph must not un-mute a different one."""
    from app.services.audio import narration_prefs
    from app.services.content_edit import edit_content

    pc = _make_pc(db_session, extracted_text=MUTABLE)
    narration_prefs.set_muted_lines(pc, ["A program must be loaded into main memory."])
    db_session.add(pc)
    db_session.commit()

    edited = MUTABLE.replace(
        "Memory is one of the most important resources.",
        "Memory is the most important resource of all.",
    )
    edit_content(db_session, pc, OutputMode.FULL_TEXT, edited)

    assert narration_prefs.muted_lines(pc) == {
        "a program must be loaded into main memory."
    }


def test_pruning_reports_how_many_were_orphaned(db_session):
    from app.services.audio import narration_prefs

    pc = _make_pc(db_session, extracted_text=MUTABLE)
    narration_prefs.set_muted_lines(pc, ["Line one.", "Line two.", "Line three."])
    dropped = narration_prefs.prune_muted_lines(pc, "Line two.\nSomething else.\n")
    assert dropped == 2
    assert narration_prefs.muted_lines(pc) == {"line two."}


def test_pruning_a_document_with_no_mutes_is_a_no_op(db_session):
    from app.services.audio import narration_prefs

    pc = _make_pc(db_session, extracted_text=MUTABLE)
    assert narration_prefs.prune_muted_lines(pc, "Anything at all.") == 0


def test_kokoro_hf_offline_scope_toggles_constants_and_restores(monkeypatch):
    import huggingface_hub.constants as hf_constants
    from app.services.audio.tts import kokoro

    monkeypatch.delenv("HF_HUB_OFFLINE", raising=False)
    monkeypatch.setattr(hf_constants, "HF_HUB_OFFLINE", False)

    with kokoro._hf_offline_scope(True):
        assert hf_constants.HF_HUB_OFFLINE is True
    assert hf_constants.HF_HUB_OFFLINE is False


def test_collect_kokoro_chunks_splits_multi_sentence_timings():
    import numpy as np
    from app.services.audio.tts import kokoro

    def fake_pipeline(_text: str, voice: str = "af_heart"):
        # 24,000 samples @ 24,000 Hz = 1.000s total spanning two sentences
        yield ("First short sentence. Second much longer sentence here.", None, np.ones(24000, dtype=np.float32))

    chunks, timings = kokoro._collect_kokoro_chunks(fake_pipeline, "ignored", "af_heart", 24000)
    assert len(chunks) == 1
    assert len(timings) == 2
    assert timings[0].text == "First short sentence."
    assert timings[1].text == "Second much longer sentence here."
    assert timings[0].start_time == 0.0
    assert timings[0].end_time == timings[1].start_time
    assert timings[1].end_time == 1.0
    assert timings[0].end_time < 0.5  # proportional to sentence length


def test_stream_audio_exposes_range_and_cors_headers(client: TestClient, monkeypatch):
    """Cross-origin <audio crossOrigin='anonymous'> needs CORS + Range headers."""
    auth = _register(client, "cors_audio@example.com")
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "First sentence. Second sentence.")
    _mock_tts(monkeypatch)

    r_gen = client.post(f"/api/files/{fid}/audio", headers=auth, json={"mode": "full_text"})
    assert r_gen.status_code == 200
    assert client.get(f"/api/files/{fid}/status", headers=auth).json()["status"] == "COMPLETED"

    origin = "http://localhost:3000"
    preflight = client.options(
        f"/api/files/{fid}/audio?mode=full_text",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "range",
        },
    )
    assert preflight.status_code == 200
    assert preflight.headers.get("access-control-allow-origin") == origin

    ranged = client.get(
        f"/api/files/{fid}/audio?mode=full_text",
        headers={**auth, "Origin": origin, "Range": "bytes=0-43"},
    )
    assert ranged.status_code == 206
    assert ranged.headers.get("access-control-allow-origin") == origin
    assert ranged.headers.get("accept-ranges") == "bytes"
    assert ranged.headers.get("content-range", "").startswith("bytes 0-43/")
    exposed = {
        h.strip().lower()
        for h in ranged.headers.get("access-control-expose-headers", "").split(",")
        if h.strip()
    }
    assert {"content-range", "accept-ranges", "content-length"}.issubset(exposed)


def test_strip_markdown_for_speech_filters_urls_and_emails_but_keeps_bare_brand_domains():
    from app.services.audio.speech_text import strip_markdown_for_speech

    text = (
        "Go to infobooks.org for classics. "
        "Download at https://example.com/path/to/file?x=1 or www.sample.org/books. "
        "Also try infobooks.org/free-pdf-books/ or mail help@infobooks.org."
    )
    spoken = strip_markdown_for_speech(text)
    assert "infobooks.org" in spoken
    assert "https://" not in spoken
    assert "www.sample.org" not in spoken
    assert "free-pdf-books" not in spoken
    assert "help@" not in spoken


def test_parallel_render_with_timings_order_callback_and_cancel(monkeypatch, tmp_path):
    from app.services import job_progress
    from app.services.audio import audio_file
    from app.services.audio.tts.base import AudioData, ChunkTiming

    class _ParallelFakeEngine:
        name = "kokoro-onnx-cpu"
        sample_rate = 24000

        def parallel_workers(self) -> int:
            return 3

        def synthesize(self, text: str) -> AudioData:
            pcm = b"\x01\x00" * 2400
            return AudioData(
                pcm=pcm,
                sample_rate=self.sample_rate,
                timings=(ChunkTiming(text=text.strip(), start_time=0.0, end_time=0.1),),
            )

    monkeypatch.setattr(
        audio_file,
        "segment_text",
        lambda text, max_chars=500: [s.strip() for s in text.split("|") if s.strip()],
    )
    seen: list[tuple[int, int, str]] = []
    out_wav = tmp_path / "parallel.wav"
    used_name, _dur, timings = audio_file.render_with_timings(
        _ParallelFakeEngine(),
        "Seg 1.|Seg 2.|Seg 3.|Seg 4.",
        out_wav,
        on_segment=lambda _block, chunk_t, idx, total: seen.append(
            (idx, total, str(chunk_t[0]["text"]))
        ),
    )
    assert used_name == "kokoro-onnx-cpu"
    assert out_wav.is_file()
    assert [(i, t) for i, t, _ in seen] == [(1, 4), (2, 4), (3, 4), (4, 4)]
    assert [t["text"] for t in timings] == ["Seg 1.", "Seg 2.", "Seg 3.", "Seg 4."]

    # Cancellation stops cleanly and removes partial output.
    job_id = 99901
    cancel_wav = tmp_path / "cancelled.wav"

    def _on_seg_cancel(_block, _chunk_t, idx, _total) -> None:
        if idx == 1:
            job_progress.request_cancel(job_id)

    try:
        with pytest.raises(job_progress.JobCancelledError):
            audio_file.render_with_timings(
                _ParallelFakeEngine(),
                "One.|Two.|Three.|Four.",
                cancel_wav,
                progress_id=job_id,
                on_segment=_on_seg_cancel,
            )
        assert not cancel_wav.exists()
    finally:
        job_progress.clear(job_id)


def test_lexicon_preview_audio_endpoint_returns_wav(client: TestClient, monkeypatch):
    from app.services.audio import voice_sample
    from app.services.audio.tts.base import AudioData, ChunkTiming

    auth = _register(client, "lexpreview@example.com")

    class _PreviewEngine:
        name = "kokoro-onnx-cpu"
        sample_rate = 24000

        def synthesize(self, text: str) -> AudioData:
            return AudioData(
                pcm=b"\x02\x00" * 4800,
                sample_rate=24000,
                timings=(ChunkTiming(text=text, start_time=0.0, end_time=0.2),),
            )

    monkeypatch.setattr(voice_sample, "_engine_for", lambda voice: _PreviewEngine())
    res = client.post(
        "/api/users/me/lexicon/preview-audio",
        headers=auth,
        json={"text": "FastAPI uses PyTorch"},
    )
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("audio/wav")
    assert res.content[:4] == b"RIFF"
