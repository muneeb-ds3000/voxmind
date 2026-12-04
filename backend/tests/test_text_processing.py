"""End-to-end tests for the Text Understanding endpoints + pipeline (§12.3).

Reuses the in-memory-SQLite ``client`` fixture (unchanged) and redirects
STORAGE_DIR to a temp dir, mirroring the other processing suites. The LLM is
faked through the ``ollama_client`` seam and the Tier-C extractive path through
``summarize.run_sumy``, so nothing here needs Ollama, Gemma, or sumy/punkt.
TestClient runs BackgroundTasks synchronously, so the final status is settled by
the time the trigger returns; a follow-up GET reads the outcome.
"""

from __future__ import annotations

import io

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image

import app.api.routes.files as files_routes
import app.services.image_understanding.pipeline as iu_pipeline
from app.core.config import settings
from app.models.enums import ProcessingStatus
from app.core.tiers import reset_tier_cache
from app.services.models import ollama_client, runtime
from app.services.models.errors import ModelUnavailableError
from app.services.text_understanding import summarize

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
    img = Image.new("RGB", (16, 16), (200, 30, 30))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _detail(client, headers, fid):
    return client.get(f"/api/files/{fid}", headers=headers).json()


def _mock_llm(monkeypatch, reply: str) -> None:
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(
        ollama_client, "generate_text", lambda model, prompt, host=None, **_kw: reply
    )


# --------------------------------------------------------------------------- #
# Summarize — all tiers (Gemma on A/B, sumy on C)
# --------------------------------------------------------------------------- #
def test_summarize_tier_a_populates_summary(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "VoxMind turns documents into audio offline.")
    _mock_llm(monkeypatch, "A concise summary of VoxMind.")

    r = client.post(f"/api/files/{fid}/summarize", headers=auth)
    assert r.status_code == 200
    assert r.json()["status"] == "SUMMARIZING"      # response reflects in-progress

    detail = _detail(client, auth, fid)
    assert detail["status"] == "EXTRACTED"           # task reverted the status
    assert detail["summary"] == "A concise summary of VoxMind."
    assert detail["explanation"] is None             # distinct feature untouched
    assert detail["error_message"] is None


def test_summarize_tier_d_uses_sumy_not_llm(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "D")
    fid = _extracted_txt(client, auth, "One here. Two here. Three here. Four here.")
    monkeypatch.setattr(
        ollama_client, "generate_text",
        lambda *a, **k: pytest.fail("Tier D summarize must not call the LLM"),
    )
    monkeypatch.setattr(summarize, "run_sumy", lambda text: "One here. Three here.")

    client.post(f"/api/files/{fid}/summarize", headers=auth)
    detail = _detail(client, auth, fid)
    assert detail["status"] == "EXTRACTED"
    assert detail["summary"] == "One here. Three here."


# --------------------------------------------------------------------------- #
# Explain — Tiers A/B/C only
# --------------------------------------------------------------------------- #
def test_explain_tier_b_populates_explanation(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "B")
    fid = _extracted_txt(client, auth, "Photosynthesis is a biochemical process.")
    _mock_llm(monkeypatch, "Plants make their food using sunlight.")

    r = client.post(f"/api/files/{fid}/explain", headers=auth)
    assert r.status_code == 200

    detail = _detail(client, auth, fid)
    assert detail["status"] == "EXTRACTED"
    assert detail["explanation"] == "Plants make their food using sunlight."
    assert detail["summary"] is None                 # distinct feature untouched


def test_explain_tier_d_rejected_400_and_explanation_stays_null(
    client: TestClient, monkeypatch
):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "D")
    fid = _extracted_txt(client, auth, "Some content that would need explaining.")
    monkeypatch.setattr(
        ollama_client, "generate_text",
        lambda *a, **k: pytest.fail("Tier D must not run Explain"),
    )

    r = client.post(f"/api/files/{fid}/explain", headers=auth)
    assert r.status_code == 400
    assert "not available" in r.json()["detail"].lower()
    assert "summarize" in r.json()["detail"].lower()  # points to the alternative

    detail = _detail(client, auth, fid)
    assert detail["explanation"] is None
    assert detail["status"] == "EXTRACTED"            # untouched, still usable


# --------------------------------------------------------------------------- #
# Pipeline / status transitions + concurrency + readiness
# --------------------------------------------------------------------------- #
def test_summarize_conflict_when_already_running(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "B")
    fid = _extracted_txt(client, auth, "Body text for the summarizer to work on.")
    # No-op the background task so the record stays at SUMMARIZING.
    monkeypatch.setattr(files_routes, "run_summarize", lambda *a, **k: None)

    first = client.post(f"/api/files/{fid}/summarize", headers=auth)
    assert first.status_code == 200
    assert first.json()["status"] == "SUMMARIZING"

    second = client.post(f"/api/files/{fid}/summarize", headers=auth)
    assert second.status_code == 409
    assert "already running" in second.json()["detail"].lower()


def _upload_still_awaiting_ocr(client: TestClient, monkeypatch, auth) -> int:
    """An image parked at PENDING_OCR: uploaded, but with no text yet.

    Extraction now chains the OCR pass automatically, so an ordinary upload runs
    to completion (and would reach the real models here). Stubbing that one hop
    holds the file in the mid-pipeline state these readiness checks are about.
    """
    monkeypatch.setattr(iu_pipeline, "process_file", lambda *a, **k: None)
    fid = _upload(client, auth, "pic.png", _png_bytes()).json()["id"]
    assert _detail(client, auth, fid)["status"] == "PENDING_OCR"
    return fid


def test_summarize_not_ready_returns_409(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    fid = _upload_still_awaiting_ocr(client, monkeypatch, auth)

    r = client.post(f"/api/files/{fid}/summarize", headers=auth)
    assert r.status_code == 409
    assert "not ready" in r.json()["detail"].lower()


def test_explain_not_ready_returns_409(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")           # so the 409 is about readiness, not tier
    fid = _upload_still_awaiting_ocr(client, monkeypatch, auth)

    r = client.post(f"/api/files/{fid}/explain", headers=auth)
    assert r.status_code == 409
    assert "not ready" in r.json()["detail"].lower()


def test_summarize_llm_error_is_sanitized(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "Body text to summarize.")
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)

    def boom(model, prompt, host=None, **_kwargs):
        raise RuntimeError("Traceback: secret internal detail at line 99")

    monkeypatch.setattr(ollama_client, "generate_text", boom)
    client.post(f"/api/files/{fid}/summarize", headers=auth)

    st = client.get(f"/api/files/{fid}/status", headers=auth).json()
    assert st["status"] == "FAILED"
    assert st["error_message"]
    assert "Traceback" not in st["error_message"]
    assert "secret internal detail" not in st["error_message"]


def test_summarize_model_unavailable_surfaces_actionable(
    client: TestClient, monkeypatch
):
    auth = _register(client, EMAIL_A)
    _force_tier(monkeypatch, "A")
    fid = _extracted_txt(client, auth, "Body text to summarize.")

    def boom(model, host=None):
        raise ModelUnavailableError(
            "Ollama server is not reachable at http://localhost:11434. "
            "Start it with `ollama serve`."
        )

    monkeypatch.setattr(ollama_client, "require_ready", boom)
    client.post(f"/api/files/{fid}/summarize", headers=auth)

    st = client.get(f"/api/files/{fid}/status", headers=auth).json()
    assert st["status"] == "FAILED"
    assert "ollama serve" in st["error_message"]     # actionable, deliberately surfaced


# --------------------------------------------------------------------------- #
# Auth, ownership, and response shape
# --------------------------------------------------------------------------- #
def test_summarize_without_token_401(client: TestClient):
    assert client.post("/api/files/1/summarize").status_code == 401


def test_explain_without_token_401(client: TestClient):
    assert client.post("/api/files/1/explain").status_code == 401


def test_summarize_missing_file_404(client: TestClient):
    auth = _register(client, EMAIL_A)
    assert client.post("/api/files/9999/summarize", headers=auth).status_code == 404


def test_summarize_other_users_file_404(client: TestClient):
    alice = _register(client, EMAIL_A)
    fid = _extracted_txt(client, alice, "Alice's private text body.")
    bob = _register(client, EMAIL_B)
    assert client.post(f"/api/files/{fid}/summarize", headers=bob).status_code == 404


def test_explain_other_users_file_404(client: TestClient):
    alice = _register(client, EMAIL_A)
    fid = _extracted_txt(client, alice, "Alice's private text body.")
    bob = _register(client, EMAIL_B)
    # Ownership (404) is checked before the tier gate — no info leak.
    assert client.post(f"/api/files/{fid}/explain", headers=bob).status_code == 404


def test_file_detail_includes_summary_and_explanation(client: TestClient):
    auth = _register(client, EMAIL_A)
    fid = _extracted_txt(client, auth, "A short document body.")
    detail = _detail(client, auth, fid)
    assert "summary" in detail and "explanation" in detail
    assert detail["summary"] is None and detail["explanation"] is None  # NULL until requested


# --------------------------------------------------------------------------- #
# Regression: a file that already has audio must stay summarizable/explainable.
# --------------------------------------------------------------------------- #
class _FakePc:
    """Minimal stand-in for ProcessedContent — the guard reads only these two."""

    def __init__(self, status):
        self.status = status
        self.extracted_text = "Coastal wind is steady. Tides are predictable."


def test_text_job_allowed_when_a_previous_audio_run_left_it_completed():
    """Generating audio leaves the record COMPLETED, not EXTRACTED.

    The guard used to require EXTRACTED alone, so listening to a file permanently
    blocked summarizing or explaining it afterwards — the endpoint answered "File
    is not ready for text processing" even though nothing was running and the
    text was right there. The audio guard already treats COMPLETED as "at rest";
    the text guard now matches it.
    """
    files_routes._ensure_text_job_allowed(_FakePc(ProcessingStatus.COMPLETED))  # no raise


def test_text_job_allowed_at_rest_in_extracted():
    files_routes._ensure_text_job_allowed(_FakePc(ProcessingStatus.EXTRACTED))  # no raise


def test_text_job_still_rejected_while_one_is_running():
    """Widening to COMPLETED must not weaken the concurrent-job guard."""
    with pytest.raises(HTTPException) as exc:
        files_routes._ensure_text_job_allowed(_FakePc(ProcessingStatus.SUMMARIZING))
    assert exc.value.status_code == 409


@pytest.mark.parametrize(
    "status",
    [ProcessingStatus.UPLOADED, ProcessingStatus.EXTRACTING,
     ProcessingStatus.PENDING_OCR, ProcessingStatus.GENERATING_AUDIO],
)
def test_text_job_rejected_from_states_that_are_not_at_rest(status):
    with pytest.raises(HTTPException) as exc:
        files_routes._ensure_text_job_allowed(_FakePc(status))
    assert exc.value.status_code == 409


def test_text_job_rejected_without_extracted_text():
    pc = _FakePc(ProcessingStatus.EXTRACTED)
    pc.extracted_text = "   "
    with pytest.raises(HTTPException) as exc:
        files_routes._ensure_text_job_allowed(pc)
    assert exc.value.status_code == 409
