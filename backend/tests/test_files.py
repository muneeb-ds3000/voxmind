"""Tests for the Document Input module.

Mirrors the auth test setup: the in-memory SQLite ``client`` fixture from
``conftest.py`` is reused as-is (not modified), ``STORAGE_DIR`` is redirected to
a per-test temp directory, and fixture files are generated programmatically.

FastAPI's TestClient runs BackgroundTasks synchronously once the response is
returned, so by the time ``upload`` returns here, extraction has finished and
assertions on the FINAL status (EXTRACTED / PENDING_OCR / FAILED) are
deterministic — the upload *response body* still reflects the pre-extraction
status it was serialized with.
"""

from __future__ import annotations

import io

import fitz  # PyMuPDF
import pytest
from docx import Document
from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import settings
from app.services import storage

PASSWORD = "supersecret"
EMAIL_A = "alice@example.com"
EMAIL_B = "bob@example.com"


# --------------------------------------------------------------------------- #
# Fixtures & helpers
# --------------------------------------------------------------------------- #
@pytest.fixture(autouse=True)
def _tmp_storage(monkeypatch, tmp_path):
    """Point STORAGE_DIR at an isolated temp dir for every test."""
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path / "storage"))


def _register(client: TestClient, email: str) -> dict[str, str]:
    client.post(
        "/api/auth/signup",
        json={"name": email.split("@")[0], "email": email, "password": PASSWORD},
    )
    token = client.post(
        "/api/auth/login", data={"username": email, "password": PASSWORD}
    ).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture()
def auth(client: TestClient) -> dict[str, str]:
    """Headers for an authenticated user (Alice)."""
    return _register(client, EMAIL_A)


def _upload(client: TestClient, headers, filename: str, content: bytes):
    return client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": (filename, content, "application/octet-stream")},
    )


def _txt_bytes(text: str = "Hello VoxMind. A plain text file.\n") -> bytes:
    return text.encode("utf-8")


def _pdf_bytes(text: str = "Hello VoxMind. A PDF with a real text layer.") -> bytes:
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 72), text)
    data = doc.tobytes()
    doc.close()
    return data


def _blank_pdf_bytes() -> bytes:
    """A PDF with a page but no text — a stand-in for a scanned/image PDF."""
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


def _docx_bytes(text: str = "Hello VoxMind DOCX content.") -> bytes:
    document = Document()
    document.add_paragraph(text)
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


def _png_bytes() -> bytes:
    img = Image.new("RGB", (16, 16), (200, 30, 30))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _me_id(client: TestClient, headers) -> int:
    return client.get("/api/auth/me", headers=headers).json()["id"]


# --------------------------------------------------------------------------- #
# Auth gate
# --------------------------------------------------------------------------- #
def test_upload_without_token_401(client: TestClient):
    r = _upload(client, {}, "note.txt", _txt_bytes())
    assert r.status_code == 401


def test_list_and_detail_without_token_401(client: TestClient):
    assert client.get("/api/files").status_code == 401
    assert client.get("/api/files/1").status_code == 401
    assert client.get("/api/files/1/status").status_code == 401


# --------------------------------------------------------------------------- #
# Digital documents -> EXTRACTED
# --------------------------------------------------------------------------- #
def test_upload_txt_extracted(client: TestClient, auth):
    text = "Hello VoxMind. A plain text file.\n"
    r = _upload(client, auth, "note.txt", _txt_bytes(text))
    assert r.status_code == 201
    body = r.json()
    assert body["file_type"] == "TXT"
    assert body["category"] == "DOCUMENT"
    assert body["status"] == "UPLOADED"  # serialized before the background task
    assert "stored_path" not in body  # never expose disk paths

    fid = body["id"]
    detail = client.get(f"/api/files/{fid}", headers=auth).json()
    assert detail["status"] == "EXTRACTED"
    assert detail["extracted_text"] == text
    assert detail["error_message"] is None


def test_upload_pdf_extracted(client: TestClient, auth):
    r = _upload(client, auth, "paper.pdf", _pdf_bytes())
    assert r.status_code == 201
    fid = r.json()["id"]
    detail = client.get(f"/api/files/{fid}", headers=auth).json()
    assert detail["status"] == "EXTRACTED"
    assert detail["extracted_text"]
    assert "VoxMind" in detail["extracted_text"]


def test_upload_docx_extracted(client: TestClient, auth):
    r = _upload(client, auth, "report.docx", _docx_bytes())
    assert r.status_code == 201
    fid = r.json()["id"]
    detail = client.get(f"/api/files/{fid}", headers=auth).json()
    assert detail["status"] == "EXTRACTED"
    assert "VoxMind" in detail["extracted_text"]


def test_upload_markdown_strips_syntax(client: TestClient, auth):
    md = b"# Heading\n\nThis is **VoxMind** markdown body.\n"
    r = _upload(client, auth, "notes.md", md)
    assert r.status_code == 201
    fid = r.json()["id"]
    detail = client.get(f"/api/files/{fid}", headers=auth).json()
    assert detail["status"] == "EXTRACTED"
    assert "VoxMind" in detail["extracted_text"]
    assert "**" not in detail["extracted_text"]  # markdown syntax removed
    assert "#" not in detail["extracted_text"]


def test_upload_rtf_extracted(client: TestClient, auth):
    rtf = b"{\\rtf1\\ansi\\deff0 Hello VoxMind RTF body.}"
    r = _upload(client, auth, "memo.rtf", rtf)
    assert r.status_code == 201
    fid = r.json()["id"]
    detail = client.get(f"/api/files/{fid}", headers=auth).json()
    assert detail["status"] == "EXTRACTED"
    assert "VoxMind" in detail["extracted_text"]


def test_pdf_embedded_images_counted(client: TestClient, auth):
    r = _upload(client, auth, "withimg.pdf", _pdf_with_image_bytes())
    assert r.status_code == 201
    fid = r.json()["id"]
    detail = client.get(f"/api/files/{fid}", headers=auth).json()
    assert detail["status"] == "EXTRACTED"
    assert detail["embedded_image_count"] >= 1


# --------------------------------------------------------------------------- #
# Image-based content -> OCR, chained automatically
#
# These no longer rest at PENDING_OCR. That status was previously terminal in
# practice, because the only thing that ever advanced it was a frontend trigger
# that could never fire (it tested the upload response, which is built before
# background extraction runs and so always reads UPLOADED). Every image and
# scanned PDF therefore sat untouched until a user pressed a button. Extraction
# now chains the required OCR pass itself, so these run to completion.
# --------------------------------------------------------------------------- #
def test_upload_png_runs_ocr_without_being_asked(client: TestClient, auth):
    r = _upload(client, auth, "picture.png", _png_bytes())
    assert r.status_code == 201
    assert r.json()["category"] == "IMAGE"
    fid = r.json()["id"]
    detail = client.get(f"/api/files/{fid}", headers=auth).json()
    # A blank test PNG has no text, so the OCR pass ends on the sentinel rather
    # than real content — the point is that it ran at all and left a terminal
    # status instead of parking forever.
    assert detail["status"] != "PENDING_OCR"


def test_scanned_pdf_runs_ocr_without_being_asked(client: TestClient, auth):
    r = _upload(client, auth, "scanned.pdf", _blank_pdf_bytes())
    assert r.status_code == 201
    fid = r.json()["id"]
    detail = client.get(f"/api/files/{fid}", headers=auth).json()
    assert detail["category"] == "SCANNED_PDF"  # reclassified during extraction
    assert detail["status"] != "PENDING_OCR"


# --------------------------------------------------------------------------- #
# Validation failures (reject before persisting anything)
# --------------------------------------------------------------------------- #
def test_unsupported_extension_415_nothing_persisted(client: TestClient, auth):
    r = _upload(client, auth, "malware.exe", b"MZ\x90\x00 garbage")
    assert r.status_code == 415
    assert client.get("/api/files", headers=auth).json() == []


def test_empty_file_400(client: TestClient, auth):
    r = _upload(client, auth, "empty.txt", b"")
    assert r.status_code == 400
    assert client.get("/api/files", headers=auth).json() == []


def test_oversized_file_413(client: TestClient, auth, monkeypatch):
    monkeypatch.setattr(settings, "MAX_UPLOAD_SIZE_MB", 1)
    big = b"A" * (1024 * 1024 + 1)
    r = _upload(client, auth, "big.txt", big)
    assert r.status_code == 413
    assert client.get("/api/files", headers=auth).json() == []


def test_signature_mismatch_400(client: TestClient, auth):
    # A .png that is not actually a PNG -> signature sniff rejects it.
    r = _upload(client, auth, "fake.png", b"this is plainly not a png image")
    assert r.status_code == 400
    assert client.get("/api/files", headers=auth).json() == []


# --------------------------------------------------------------------------- #
# Corrupt file -> FAILED with a sanitized message, no crash
# --------------------------------------------------------------------------- #
def test_corrupt_pdf_fails_gracefully(client: TestClient, auth):
    corrupt = b"%PDF-1.4\nthis is not a real pdf body, just garbage\n%%EOF"
    r = _upload(client, auth, "broken.pdf", corrupt)
    assert r.status_code == 201  # passes signature sniff; fails during extraction
    fid = r.json()["id"]

    status = client.get(f"/api/files/{fid}/status", headers=auth).json()
    assert status["status"] == "FAILED"
    assert status["error_message"]  # user-facing, non-empty
    assert "Traceback" not in status["error_message"]  # no internals leaked

    detail = client.get(f"/api/files/{fid}", headers=auth).json()
    assert detail["extracted_text"] is None


# --------------------------------------------------------------------------- #
# Listing, status, delete
# --------------------------------------------------------------------------- #
def test_list_is_reverse_chronological(client: TestClient, auth):
    first = _upload(client, auth, "first.txt", _txt_bytes("first")).json()["id"]
    second = _upload(client, auth, "second.txt", _txt_bytes("second")).json()["id"]
    ids = [item["id"] for item in client.get("/api/files", headers=auth).json()]
    assert ids == [second, first]  # newest first


def test_status_endpoint_reports_extracted(client: TestClient, auth):
    fid = _upload(client, auth, "s.txt", _txt_bytes()).json()["id"]
    status = client.get(f"/api/files/{fid}/status", headers=auth).json()
    assert status["status"] == "EXTRACTED"
    assert status["error_message"] is None


def test_delete_removes_record_and_directory(client: TestClient, auth):
    uid = _me_id(client, auth)
    fid = _upload(client, auth, "del.txt", _txt_bytes("delete me")).json()["id"]

    file_dir = storage.file_dir(uid, fid)
    assert file_dir.exists()

    assert client.delete(f"/api/files/{fid}", headers=auth).status_code == 204
    assert client.get(f"/api/files/{fid}", headers=auth).status_code == 404
    assert not file_dir.exists()


def test_delete_missing_file_404(client: TestClient, auth):
    assert client.delete("/api/files/9999", headers=auth).status_code == 404


# --------------------------------------------------------------------------- #
# Per-user isolation (SRS 2.4.7): another user's file_id -> 404, never 403
# --------------------------------------------------------------------------- #
def test_user_isolation(client: TestClient, auth):
    alice = auth
    fid = _upload(client, alice, "secret.txt", _txt_bytes("alice only")).json()["id"]

    bob = _register(client, EMAIL_B)
    assert client.get("/api/files", headers=bob).json() == []
    assert client.get(f"/api/files/{fid}", headers=bob).status_code == 404
    assert client.get(f"/api/files/{fid}/status", headers=bob).status_code == 404
    assert client.delete(f"/api/files/{fid}", headers=bob).status_code == 404

    # Alice still owns it and the row was not deleted by Bob's attempt.
    assert client.get(f"/api/files/{fid}", headers=alice).status_code == 200


def test_create_sample_file_creates_and_extracts_markdown(client: TestClient, auth):
    r = client.post("/api/files/sample", headers=auth)
    assert r.status_code == 201
    body = r.json()
    assert body["original_filename"] == "VoxMind_Interactive_Guide.md"
    assert body["file_type"] == "MARKDOWN"

    detail = client.get(f"/api/files/{body['id']}", headers=auth).json()
    assert detail["status"] == "EXTRACTED"
    assert "Welcome to VoxMind" in (detail["extracted_text"] or "")
    assert "| Tier | Target Hardware |" in (detail["extracted_text"] or "")


def test_openapi_schema_renders_and_exposes_summarize_request(client: TestClient):
    r = client.get("/openapi.json")
    assert r.status_code == 200, r.text
    schema = r.json()
    summarize_op = schema["paths"]["/api/files/{file_id}/summarize"]["post"]
    assert "requestBody" in summarize_op


def test_summarize_endpoint_forwards_request_options(client: TestClient, auth, monkeypatch):
    from app.services.text_understanding import summarize as summarize_service

    seen: dict = {}

    def fake_summarize(text, tier, **kwargs):
        seen.update(kwargs)
        return "Executive brief summary."

    monkeypatch.setattr(summarize_service, "summarize_text", fake_summarize)
    fid = _upload(client, auth, "opts.txt", _txt_bytes("Quarter 1 metrics report.")).json()["id"]
    r = client.post(
        f"/api/files/{fid}/summarize",
        headers=auth,
        json={"profile": "executive_tldr", "detail_level": "concise", "format_style": "bullets"},
    )
    assert r.status_code == 200, r.text
    assert seen["profile"] == "executive_tldr"
    assert seen["detail_level"] == "concise"
    assert seen["format_style"] == "bullets"
