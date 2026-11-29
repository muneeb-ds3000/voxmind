"""End-to-end tests for Phase 4: /process orchestration + /system/tier.

Reuses the in-memory-SQLite ``client`` fixture (unchanged) and redirects
STORAGE_DIR to a temp dir, mirroring the Document Input tests. The OCR service
and the image-description service are faked, but the OCR **quality check** and
PDF **rasterization** run for real, so routing decisions are exercised genuinely.
TestClient runs BackgroundTasks synchronously, so the final status is settled by
the time the request returns; a follow-up GET reads the outcome.

ORDERING, and it is load-bearing: for images and scanned PDFs the OCR pass is
now chained by extraction itself, so it runs during **upload**. Fakes for
``ocr_service``/``description`` must therefore be installed BEFORE the upload
call, not between upload and ``/process`` — patch late and the upload reaches
the real Ollama models, which is slow, non-deterministic, and not what these
tests mean to exercise. Tests for the REQUIRED path assert the outcome straight
after upload; ``/process`` is only called explicitly by the OPTIONAL
embedded-image tests, which are not chained.
"""

from __future__ import annotations

import io

import fitz  # PyMuPDF
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import settings
from app.core.tiers import reset_tier_cache
from app.services.image_understanding import description
from app.services.models import runtime
from app.services.models.errors import ModelUnavailableError
from app.services.ocr import ocr_service
from app.services.ocr.engines import OCRResult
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


def _upload(client: TestClient, headers, filename: str, content: bytes):
    return client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": (filename, content, "application/octet-stream")},
    )


def _png_bytes() -> bytes:
    img = Image.new("RGB", (16, 16), (200, 30, 30))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _blank_pdf_bytes() -> bytes:
    doc = fitz.open()
    doc.new_page()
    data = doc.tobytes()
    doc.close()
    return data


def _pdf_with_image_bytes() -> bytes:
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 72), "Document text alongside an embedded image. VoxMind.")
    page.insert_image(fitz.Rect(100, 120, 160, 180), stream=_png_bytes())
    data = doc.tobytes()
    doc.close()
    return data


def _detail(client, headers, fid):
    return client.get(f"/api/files/{fid}", headers=headers).json()


# --------------------------------------------------------------------------- #
# Standalone image → OCR / description / sentinel
# --------------------------------------------------------------------------- #
def test_image_with_useful_text_extracts_via_ocr(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    monkeypatch.setattr(
        ocr_service,
        "run_ocr",
        lambda paths, tier, **kw: OCRResult(
            text="This sign clearly reads exit ahead now.",
            avg_confidence=95.0,
            engine="fake",
        ),
    )

    # No /process call: uploading an image is enough, because OCR is chained.
    fid = _upload(client, auth, "pic.png", _png_bytes()).json()["id"]

    detail = _detail(client, auth, fid)
    assert detail["status"] == "EXTRACTED"
    assert detail["extraction_method"] == "OCR"
    assert "exit ahead" in detail["extracted_text"]
    assert detail["error_message"] is None


def test_textless_image_is_described_on_tier_a(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    # OCR yields nothing useful -> A/B fall back to a VLM description.
    monkeypatch.setattr(
        ocr_service, "run_ocr",
        lambda paths, tier, **kw: OCRResult(text="", avg_confidence=None, engine="fake"),
    )
    monkeypatch.setattr(
        description, "describe_image",
        lambda path, tier: "A red square on a white background.",
    )

    fid = _upload(client, auth, "pic.png", _png_bytes()).json()["id"]

    detail = _detail(client, auth, fid)
    assert detail["status"] == "EXTRACTED"
    assert detail["extraction_method"] == "IMAGE_DESCRIPTION"
    assert "red square" in detail["extracted_text"]


def test_textless_image_returns_sentinel_on_tier_c(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "C")
    reset_tier_cache()
    monkeypatch.setattr(
        ocr_service, "run_ocr",
        lambda paths, tier, **kw: OCRResult(text="", engine="fake"),
    )
    monkeypatch.setattr(
        description, "describe_image",
        lambda *a, **k: pytest.fail("Tier C must not call the image model"),
    )

    fid = _upload(client, auth, "pic.png", _png_bytes()).json()["id"]

    detail = _detail(client, auth, fid)
    assert detail["extraction_method"] == "NONE"
    assert detail["extracted_text"] == description.TIER_C_IMAGE_SENTINEL


# --------------------------------------------------------------------------- #
# Scanned PDF → rasterize + OCR (OCR-only)
# --------------------------------------------------------------------------- #
def test_scanned_pdf_extracts_via_ocr(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    # Rasterization runs for real; OCR is faked to return useful text.
    monkeypatch.setattr(
        ocr_service,
        "run_ocr",
        lambda paths, tier, **kw: OCRResult(
            text="Recovered scanned document text with plenty of words here.",
            avg_confidence=88.0,
            engine="fake",
        ),
    )

    fid = _upload(client, auth, "scan.pdf", _blank_pdf_bytes()).json()["id"]

    detail = _detail(client, auth, fid)
    assert detail["category"] == "SCANNED_PDF"  # reclassified during extraction
    assert detail["status"] == "EXTRACTED"
    assert detail["extraction_method"] == "OCR"
    assert "Recovered scanned" in detail["extracted_text"]


def test_scanned_pdf_without_text_records_sentinel(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    monkeypatch.setattr(
        ocr_service, "run_ocr", lambda paths, tier, **kw: OCRResult(text="", engine="fake")
    )

    fid = _upload(client, auth, "scan.pdf", _blank_pdf_bytes()).json()["id"]

    detail = _detail(client, auth, fid)
    assert detail["extraction_method"] == "NONE"
    assert "No readable text could be extracted" in detail["extracted_text"]


# --------------------------------------------------------------------------- #
# Embedded images in a document (A/B) — appended once, idempotent
# --------------------------------------------------------------------------- #
def test_embedded_images_described_once_and_idempotent(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    fid = _upload(client, auth, "withimg.pdf", _pdf_with_image_bytes()).json()["id"]
    pre = _detail(client, auth, fid)
    assert pre["status"] == "EXTRACTED"
    assert pre["embedded_image_count"] >= 1
    assert pre["embedded_images_described"] is False

    monkeypatch.setattr(
        description, "describe_embedded_images", lambda d, tier: ["A small red icon."]
    )
    assert client.post(f"/api/files/{fid}/process", headers=auth).status_code == 200

    detail = _detail(client, auth, fid)
    assert detail["embedded_images_described"] is True
    assert "[Embedded image 1: A small red icon.]" in detail["extracted_text"]
    text_after_first = detail["extracted_text"]

    # A second /process is rejected (already described) -> no double-append.
    assert client.post(f"/api/files/{fid}/process", headers=auth).status_code == 409
    assert _detail(client, auth, fid)["extracted_text"] == text_after_first


def test_embedded_images_rejected_on_tier_c(client: TestClient, monkeypatch):
    """Tier C declines the embedded pass instead of silently settling the guard.

    Running it as a no-op there would leave ``embedded_images_described`` True
    with nothing described (the record would misreport itself), and would block
    the pass for good if the machine later moved up to Tier A/B.
    """
    auth = _register(client, EMAIL_A)
    fid = _upload(client, auth, "withimg.pdf", _pdf_with_image_bytes()).json()["id"]
    assert _detail(client, auth, fid)["embedded_image_count"] >= 1

    monkeypatch.setattr(settings, "TIER_OVERRIDE", "C")
    reset_tier_cache()
    monkeypatch.setattr(
        description,
        "describe_embedded_images",
        lambda *a, **k: pytest.fail("Tier C must not call the image model"),
    )

    resp = client.post(f"/api/files/{fid}/process", headers=auth)
    assert resp.status_code == 400
    assert "Tier C" in resp.json()["detail"]

    # The guard is untouched, so the pass stays available after a tier upgrade.
    detail = _detail(client, auth, fid)
    assert detail["embedded_images_described"] is False
    assert detail["status"] == "EXTRACTED"

    monkeypatch.setattr(settings, "TIER_OVERRIDE", "A")
    reset_tier_cache()
    monkeypatch.setattr(
        description, "describe_embedded_images", lambda d, tier: ["A small red icon."]
    )
    assert client.post(f"/api/files/{fid}/process", headers=auth).status_code == 200
    assert _detail(client, auth, fid)["embedded_images_described"] is True


# --------------------------------------------------------------------------- #
# page_count + freshness stamps (the Result page's header and stale warning)
# --------------------------------------------------------------------------- #
def test_page_count_recorded_for_pdf(client: TestClient):
    auth = _register(client, EMAIL_A)
    fid = _upload(client, auth, "withimg.pdf", _pdf_with_image_bytes()).json()["id"]

    assert _detail(client, auth, fid)["page_count"] == 1
    # Also on the list view, so cards render without fetching each detail.
    listed = client.get("/api/files", headers=auth).json()[0]
    assert listed["page_count"] == 1
    assert listed["embedded_image_count"] >= 1


def test_page_count_is_null_for_pageless_formats(client: TestClient):
    auth = _register(client, EMAIL_A)
    fid = _upload(client, auth, "notes.txt", b"Plain text has no pages.").json()["id"]

    # NULL, not 0 — the UI omits the figure rather than claiming "0 pages".
    assert _detail(client, auth, fid)["page_count"] is None


def test_scanned_pdf_records_rasterized_page_count(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    monkeypatch.setattr(
        ocr_service,
        "run_ocr",
        lambda paths, tier, **kw: OCRResult(
            text="Recovered scanned document text with plenty of words here.",
            avg_confidence=88.0,
            engine="fake",
        ),
    )
    fid = _upload(client, auth, "scan.pdf", _blank_pdf_bytes()).json()["id"]
    client.post(f"/api/files/{fid}/process", headers=auth)

    assert _detail(client, auth, fid)["page_count"] == 1


def test_summary_is_flagged_stale_after_later_image_analysis(
    client: TestClient, monkeypatch
):
    """The comparison the Result page's stale warning is built on."""
    auth = _register(client, EMAIL_A)
    fid = _upload(client, auth, "withimg.pdf", _pdf_with_image_bytes()).json()["id"]

    # 1. Summarize first, while the images are still undescribed.
    monkeypatch.setattr(
        summarize, "summarize_text", lambda text, tier, **kw: "A short summary."
    )
    assert client.post(f"/api/files/{fid}/summarize", headers=auth).status_code == 200

    detail = _detail(client, auth, fid)
    assert detail["summary_generated_at"] is not None
    # Nothing to compare against yet, so nothing is stale.
    assert detail["image_analysis_completed_at"] is None

    # 2. Now analyze the images, which rewrites the text the summary came from.
    monkeypatch.setattr(
        description, "describe_embedded_images", lambda d, tier: ["A red icon."]
    )
    assert client.post(f"/api/files/{fid}/process", headers=auth).status_code == 200

    detail = _detail(client, auth, fid)
    assert detail["image_analysis_completed_at"] is not None
    # The summary now predates the image pass — exactly what the UI warns about.
    assert detail["summary_generated_at"] < detail["image_analysis_completed_at"]

    # 3. Regenerating clears it.
    assert client.post(f"/api/files/{fid}/summarize", headers=auth).status_code == 200
    detail = _detail(client, auth, fid)
    assert detail["summary_generated_at"] > detail["image_analysis_completed_at"]


def test_ocr_outcome_stamps_image_analysis_time(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    monkeypatch.setattr(
        ocr_service,
        "run_ocr",
        lambda paths, tier, **kw: OCRResult(
            text="This sign clearly reads exit ahead now.",
            avg_confidence=95.0,
            engine="fake",
        ),
    )

    fid = _upload(client, auth, "pic.png", _png_bytes()).json()["id"]

    assert _detail(client, auth, fid)["image_analysis_completed_at"] is not None


# --------------------------------------------------------------------------- #
# Failure handling (FR-21): sanitized message, no crash
# --------------------------------------------------------------------------- #
def test_unexpected_error_is_sanitized(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)

    def boom(paths, tier):
        raise RuntimeError("Traceback: secret internal detail at line 42")

    monkeypatch.setattr(ocr_service, "run_ocr", boom)
    # The upload itself still succeeds — the chained OCR fails in the background.
    fid = _upload(client, auth, "pic.png", _png_bytes()).json()["id"]

    st = client.get(f"/api/files/{fid}/status", headers=auth).json()
    assert st["status"] == "FAILED"
    assert st["error_message"]
    assert "Traceback" not in st["error_message"]
    assert "secret internal detail" not in st["error_message"]


def test_model_unavailable_surfaces_actionable_message(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)

    def boom(paths, tier):
        raise ModelUnavailableError(
            "Ollama server is not reachable at http://localhost:11434. "
            "Start it with `ollama serve`."
        )

    monkeypatch.setattr(ocr_service, "run_ocr", boom)
    fid = _upload(client, auth, "pic.png", _png_bytes()).json()["id"]

    st = client.get(f"/api/files/{fid}/status", headers=auth).json()
    assert st["status"] == "FAILED"
    assert "ollama serve" in st["error_message"]  # actionable, deliberately surfaced


# --------------------------------------------------------------------------- #
# Endpoint validity, auth, and per-user isolation
# --------------------------------------------------------------------------- #
def test_process_on_already_extracted_document_is_409(client: TestClient):
    auth = _register(client, EMAIL_A)
    fid = _upload(client, auth, "note.txt", b"Hello VoxMind plain text body.").json()["id"]
    assert _detail(client, auth, fid)["status"] == "EXTRACTED"
    assert client.post(f"/api/files/{fid}/process", headers=auth).status_code == 409


def test_process_without_token_401(client: TestClient):
    assert client.post("/api/files/1/process").status_code == 401


def test_process_other_users_file_404(client: TestClient):
    alice = _register(client, EMAIL_A)
    fid = _upload(client, alice, "pic.png", _png_bytes()).json()["id"]
    bob = _register(client, EMAIL_B)
    assert client.post(f"/api/files/{fid}/process", headers=bob).status_code == 404


def test_process_missing_file_404(client: TestClient):
    auth = _register(client, EMAIL_A)
    assert client.post("/api/files/9999/process", headers=auth).status_code == 404


# --------------------------------------------------------------------------- #
# GET /api/system/tier
# --------------------------------------------------------------------------- #
def test_system_tier_requires_auth(client: TestClient):
    assert client.get("/api/system/tier").status_code == 401


def test_system_tier_returns_tier_and_signals(client: TestClient):
    auth = _register(client, EMAIL_A)
    body = client.get("/api/system/tier", headers=auth).json()
    assert body["tier"] in ("A", "B", "C", "BELOW_MIN")
    assert isinstance(body["usable_gpu"], bool)
    assert "signals" in body and "ram_gb" in body["signals"]


def test_system_tier_respects_override(client: TestClient, monkeypatch):
    auth = _register(client, EMAIL_A)
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "B")
    reset_tier_cache()
    body = client.get("/api/system/tier", headers=auth).json()
    assert body["tier"] == "B"
    assert body["overridden"] is True


def test_list_embedded_images_and_selective_process(client: TestClient, monkeypatch):
    import io
    from pathlib import Path
    from PIL import Image
    from app.services import storage

    auth = _register(client, EMAIL_A)
    fid = _upload(client, auth, "withimg.pdf", _pdf_with_image_bytes()).json()["id"]
    uid = client.get("/api/auth/me", headers=auth).json()["id"]
    emb_dir = storage.embedded_dir(uid, fid)
    emb_dir.mkdir(parents=True, exist_ok=True)
    # Remove any prior image written by fixture and seed controlled img_1..3
    for old in emb_dir.glob("img_*"):
        old.unlink()

    def _make_img(size, color):
        buf = io.BytesIO()
        Image.new("RGB", size, color).save(buf, format="PNG")
        return buf.getvalue()

    img1 = _make_img((40, 40), (255, 0, 0))       # tiny decorative icon
    img2 = _make_img((640, 480), (0, 128, 255))   # genuine large visual
    (emb_dir / "img_1.png").write_bytes(img1)
    (emb_dir / "img_2.png").write_bytes(img2)
    (emb_dir / "img_3.png").write_bytes(img2)     # exact duplicate of img_2

    listed = client.get(f"/api/files/{fid}/embedded", headers=auth)
    assert listed.status_code == 200
    payload = listed.json()
    assert payload["total"] == 3
    assert payload["suggested_count"] == 1
    assert payload["images"][0]["is_likely_decorative"] is True
    assert payload["images"][0]["default_selected"] is False
    assert payload["images"][1]["default_selected"] is True
    assert payload["images"][2]["is_duplicate"] is True
    assert payload["images"][2]["default_selected"] is False

    # Empty selection is rejected without flipping embedded_images_described
    empty_resp = client.post(
        f"/api/files/{fid}/process",
        json={"selected_images": []},
        headers=auth,
    )
    assert empty_resp.status_code == 400

    # Non-existent index selection is rejected cleanly
    missing_resp = client.post(
        f"/api/files/{fid}/process",
        json={"selected_images": [99]},
        headers=auth,
    )
    assert missing_resp.status_code == 400

    called_paths = []
    monkeypatch.setattr(
        description,
        "describe_image",
        lambda path, tier: called_paths.append(Path(path).name) or f"Analyzed {Path(path).name}",
    )

    ok_resp = client.post(
        f"/api/files/{fid}/process",
        json={"selected_images": [2]},
        headers=auth,
    )
    assert ok_resp.status_code == 200
    assert called_paths == ["img_2.png"]

    detail = _detail(client, auth, fid)
    assert detail["embedded_images_described"] is True
    assert "[Embedded image 2: Analyzed img_2.png]" in detail["extracted_text"]
    assert "[Embedded image 1:" not in detail["extracted_text"]
    assert "[Embedded image 3:" not in detail["extracted_text"]


def test_embedded_images_reanalyze_replaces_selection_cleanly(
    client: TestClient, monkeypatch
):
    import io
    from pathlib import Path
    from PIL import Image
    from app.services import storage

    auth = _register(client, EMAIL_A)
    fid = _upload(client, auth, "withimg.pdf", _pdf_with_image_bytes()).json()["id"]
    uid = client.get("/api/auth/me", headers=auth).json()["id"]
    emb_dir = storage.embedded_dir(uid, fid)
    emb_dir.mkdir(parents=True, exist_ok=True)
    for old in emb_dir.glob("img_*"):
        old.unlink()

    def _make_img(color):
        buf = io.BytesIO()
        Image.new("RGB", (640, 480), color).save(buf, format="PNG")
        return buf.getvalue()

    (emb_dir / "img_1.png").write_bytes(_make_img((255, 0, 0)))
    (emb_dir / "img_2.png").write_bytes(_make_img((0, 255, 0)))
    (emb_dir / "img_3.png").write_bytes(_make_img((0, 0, 255)))

    pre_body = _detail(client, auth, fid)["extracted_text"]

    called: list[str] = []
    monkeypatch.setattr(
        description,
        "describe_image",
        lambda path, tier: called.append(Path(path).name) or f"Pass {Path(path).name}",
    )

    first = client.post(
        f"/api/files/{fid}/process",
        json={"selected_images": [1, 2]},
        headers=auth,
    )
    assert first.status_code == 200
    assert called == ["img_1.png", "img_2.png"]

    after_first = _detail(client, auth, fid)
    assert after_first["embedded_images_described"] is True
    assert "[Embedded image 1: Pass img_1.png]" in after_first["extracted_text"]
    assert "[Embedded image 2: Pass img_2.png]" in after_first["extracted_text"]
    assert "[Embedded image 3:" not in after_first["extracted_text"]
    first_stamp = after_first["image_analysis_completed_at"]
    assert first_stamp is not None

    # Without reanalyze=True, a repeat /process still returns 409.
    assert (
        client.post(
            f"/api/files/{fid}/process",
            json={"selected_images": [2, 3]},
            headers=auth,
        ).status_code
        == 409
    )

    # Re-analysis on Tier C is rejected with 400 and leaves existing text intact.
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "C")
    reset_tier_cache()
    tier_c = client.post(
        f"/api/files/{fid}/process",
        json={"selected_images": [2, 3], "reanalyze": True},
        headers=auth,
    )
    assert tier_c.status_code == 400
    assert _detail(client, auth, fid)["extracted_text"] == after_first["extracted_text"]

    # Explicit re-analysis on Tier A strips the old appendix and writes [2, 3].
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "A")
    reset_tier_cache()
    called.clear()
    second = client.post(
        f"/api/files/{fid}/process",
        json={"selected_images": [2, 3], "reanalyze": True},
        headers=auth,
    )
    assert second.status_code == 200
    assert called == ["img_2.png", "img_3.png"]

    after_second = _detail(client, auth, fid)
    assert pre_body.strip() in after_second["extracted_text"]
    assert "[Embedded image 1:" not in after_second["extracted_text"]
    assert "[Embedded image 2: Pass img_2.png]" in after_second["extracted_text"]
    assert "[Embedded image 3: Pass img_3.png]" in after_second["extracted_text"]
    assert after_second["image_analysis_completed_at"] >= first_stamp
