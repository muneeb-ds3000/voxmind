"""Regression suite for v3.31 adversarial audit hardening across concurrency, security, and search."""

from __future__ import annotations

import io
import threading
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api.routes import files_study
from app.crud import file as file_crud
from app.db.session import get_db
from app.main import app
from app.models.enums import OutputMode
from app.services import job_progress, rag, storage
from app.services.audio import narration_prefs
from app.services.extraction import detector
from app.services.extraction.extractors import docx as docx_extractor
from app.services.provisioning import provisioner


def _signup_and_login(client: TestClient, email: str, password: str = "StrongPass!1") -> dict[str, str]:
    r = client.post(
        "/api/auth/signup",
        json={"name": "Audit Tester", "email": email, "password": password},
    )
    assert r.status_code in (200, 201, 202), r.text
    r_login = client.post(
        "/api/auth/login",
        data={"username": email, "password": password},
    )
    assert r_login.status_code == 200, r_login.text
    return {"Authorization": f"Bearer {r_login.json()['access_token']}"}


def _upload_txt(client: TestClient, headers: dict[str, str], name: str, body: str) -> dict:
    r = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": (name, body.encode("utf-8"), "text/plain")},
    )
    assert r.status_code == 201, r.text
    return r.json()


def test_delete_file_tombstones_active_job_progress(client: TestClient, tmp_path: Path, monkeypatch):
    monkeypatch.setattr("app.core.config.settings.STORAGE_DIR", str(tmp_path))
    headers = _signup_and_login(client, "tombstone@example.com")
    uploaded = _upload_txt(client, headers, "cancel-me.txt", "Some document content.")
    file_id = uploaded["id"]

    db_gen = app.dependency_overrides[get_db]()
    db = next(db_gen)
    try:
        uf = file_crud.get_file_for_user(db, uploaded["user_id"] if "user_id" in uploaded else 1, file_id)
        assert uf is not None and uf.processed_content is not None
        pc_id = uf.processed_content.id
    finally:
        db.close()

    job_progress.start(pc_id, "Generating audio", total=10)
    assert job_progress.is_cancelled(pc_id) is False

    res = client.delete(f"/api/files/{file_id}", headers=headers)
    assert res.status_code == 204
    assert job_progress.is_cancelled(pc_id) is True
    assert job_progress.get(pc_id) is None


def test_merge_narration_labels_preserves_concurrent_keys(client: TestClient, tmp_path: Path, monkeypatch):
    monkeypatch.setattr("app.core.config.settings.STORAGE_DIR", str(tmp_path))
    headers = _signup_and_login(client, "merge-labels@example.com")
    uploaded = _upload_txt(client, headers, "notes.txt", "Line one.\nLine two.\n")
    file_id = uploaded["id"]

    db_gen = app.dependency_overrides[get_db]()
    db = next(db_gen)
    try:
        uf = file_crud.get_file_for_user(db, 1, file_id)
        assert uf is not None and uf.processed_content is not None
        pc = uf.processed_content
        # Simulate user muting line 1 while a study job merges study_pack.
        narration_prefs.save_labels(
            pc, {"muted_lines": [1], "podcast": {"title": "Existing"}}
        )
        db.add(pc)
        db.commit()

        files_study._merge_narration_labels(
            db,
            pc,
            {"study_pack": {"flashcards": [{"front": "Q", "back": "A"}]}},
        )
        db.refresh(pc)
        loaded = narration_prefs.load_labels(pc)
        assert loaded["muted_lines"] == [1]
        assert loaded["podcast"] == {"title": "Existing"}
        assert "study_pack" in loaded
    finally:
        db.close()


def test_restore_full_text_version_reindexes_fts5(client: TestClient, tmp_path: Path, monkeypatch):
    monkeypatch.setattr("app.core.config.settings.STORAGE_DIR", str(tmp_path))
    headers = _signup_and_login(client, "restore-fts@example.com")
    uploaded = _upload_txt(
        client,
        headers,
        "versioned.txt",
        "Initial draft discussing quantum entanglement.",
    )
    file_id = uploaded["id"]

    # Edit full_text (creates version history entry #1 for the initial text)
    r_edit = client.patch(
        f"/api/files/{file_id}/content",
        headers=headers,
        json={"mode": "full_text", "text": "Rewritten draft discussing classical mechanics."},
    )
    assert r_edit.status_code == 200, r_edit.text

    # Confirm versions exist and restore v1 ("quantum entanglement")
    r_vers = client.get(f"/api/files/{file_id}/versions/full_text", headers=headers)
    assert r_vers.status_code == 200, r_vers.text
    turns = r_vers.json()["turns"]
    assert len(turns) >= 1
    first_turn_index = turns[0]["turn_index"]

    r_restore = client.post(
        f"/api/files/{file_id}/versions/full_text/restore/{first_turn_index}",
        headers=headers,
    )
    assert r_restore.status_code == 200, r_restore.text

    # FTS5 search must immediately find the restored term "entanglement".
    r_search = client.get("/api/files/search", params={"q": "entanglement"}, headers=headers)
    assert r_search.status_code == 200, r_search.text
    hits = r_search.json()
    assert any(h["file_id"] == file_id for h in hits), hits


def test_provisioner_begin_download_is_atomic_across_threads(monkeypatch):
    monkeypatch.setattr(provisioner, "_state", None)
    monkeypatch.setattr(provisioner, "_artifact_present", lambda _art: False)

    winners: list[int] = []
    conflicts: list[int] = []
    barrier = threading.Barrier(6)

    def worker(idx: int) -> None:
        barrier.wait()
        try:
            provisioner.begin_fast_mode_download("C")
            winners.append(idx)
        except provisioner.DownloadInProgressError:
            conflicts.append(idx)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert len(winners) == 1
    assert len(conflicts) == 5
    monkeypatch.setattr(provisioner, "_state", None)


def test_embedded_media_route_blocks_json_glob_and_sandboxes_svg(
    client: TestClient, tmp_path: Path, monkeypatch
):
    monkeypatch.setattr("app.core.config.settings.STORAGE_DIR", str(tmp_path))
    headers = _signup_and_login(client, "svg-sec@example.com")
    uploaded = _upload_txt(client, headers, "doc.txt", "Document body.")
    file_id = uploaded["id"]

    embed_dir = storage.embedded_dir(1, file_id)
    embed_dir.mkdir(parents=True, exist_ok=True)
    (embed_dir / "positions.json").write_text('{"secret": true}', encoding="utf-8")
    (embed_dir / "img_1.png").write_bytes(b"\x89PNG\r\n\x1a\nfake")
    (embed_dir / "img_2.svg").write_bytes(
        b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect onload="evil()" width="10" height="10"/></svg>'
    )

    # positions.json and glob wildcards must be blocked (404)
    assert client.get(f"/api/files/{file_id}/embedded/positions.json", headers=headers).status_code == 404
    assert client.get(f"/api/files/{file_id}/embedded/img_*", headers=headers).status_code == 404
    assert client.get(f"/api/files/{file_id}/embedded/*", headers=headers).status_code == 404

    # Safe PNG (both explicit & extensionless lookup) must carry nosniff
    r_png = client.get(f"/api/files/{file_id}/embedded/img_1", headers=headers)
    assert r_png.status_code == 200
    assert r_png.headers.get("x-content-type-options") == "nosniff"
    assert r_png.headers.get("content-type") == "image/png"

    # SVG must be sanitized AND served with sandbox CSP + nosniff
    r_svg = client.get(f"/api/files/{file_id}/embedded/img_2.svg", headers=headers)
    assert r_svg.status_code == 200
    assert r_svg.headers.get("x-content-type-options") == "nosniff"
    assert "sandbox" in (r_svg.headers.get("content-security-policy") or "").lower()
    body_lower = r_svg.text.lower()
    assert "<script" not in body_lower
    assert "onload" not in body_lower
    assert "<rect" in body_lower


def test_docx_media_extractor_allowlists_and_sanitizes_svg(tmp_path: Path):
    zip_path = tmp_path / "sample.docx"
    with zipfile.ZipFile(zip_path, "w") as zf:
        zf.writestr("word/media/evil.html", "<html><script>alert(1)</script></html>")
        zf.writestr("word/media/payload.js", "alert(1)")
        zf.writestr(
            "word/media/diagram.svg",
            '<svg><script>bad()</script><circle cx="5" cy="5" r="4" onclick="bad()"/></svg>',
        )
        zf.writestr("word/media/pic.png", b"\x89PNG\r\n\x1a\n1234")

    out_dir = tmp_path / "embedded"
    count = docx_extractor._extract_media(zip_path, out_dir)
    assert count == 2
    saved_files = sorted(p.name for p in out_dir.iterdir())
    assert saved_files == ["img_1.svg", "img_2.png"]
    svg_text = (out_dir / "img_1.svg").read_text(encoding="utf-8").lower()
    assert "<script" not in svg_text
    assert "onclick" not in svg_text
    assert "<circle" in svg_text


def test_detector_rejects_zip_decompression_bomb():
    buf = io.BytesIO()
    # Create a tiny compressed DOCX zip whose uncompressed entries exceed 250 MB.
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        # Three 90 MB zero-filled chunks compress to ~270 KB total.
        blob = b"\x00" * (90 * 1024 * 1024)
        zf.writestr("word/document.xml", blob)
        zf.writestr("word/styles.xml", blob)
        zf.writestr("word/media/big.png", blob)

    with pytest.raises(detector.InvalidFileError, match="uncompressed size"):
        detector.detect("bomb.docx", buf.getvalue())


def test_transcribe_endpoint_enforces_size_limit(client: TestClient, monkeypatch):
    headers = _signup_and_login(client, "stt-cap@example.com")
    monkeypatch.setattr("app.api.routes.system.MAX_TRANSCRIBE_BYTES", 1024)
    r = client.post(
        "/api/system/transcribe",
        headers=headers,
        files={"file": ("huge.wav", b"0" * 2048, "audio/wav")},
    )
    assert r.status_code == 413


def test_login_brute_force_rate_limit(client: TestClient):
    _signup_and_login(client, "brute@example.com", "CorrectPass!1")

    for _ in range(10):
        r = client.post(
            "/api/auth/login",
            data={"username": "brute@example.com", "password": "WrongPassword!"},
        )
        assert r.status_code == 401

    blocked = client.post(
        "/api/auth/login",
        data={"username": "brute@example.com", "password": "CorrectPass!1"},
    )
    assert blocked.status_code == 429
    assert int(blocked.headers.get("retry-after", "0")) >= 1


def test_fts5_first_search_matches_stemmed_indexed_document(
    client: TestClient, tmp_path: Path, monkeypatch
):
    monkeypatch.setattr("app.core.config.settings.STORAGE_DIR", str(tmp_path))
    headers = _signup_and_login(client, "fts-first@example.com")
    uploaded = _upload_txt(
        client,
        headers,
        "patterns.txt",
        "The Decorator architectural pattern attaches dynamic behavior cleanly.",
    )
    file_id = uploaded["id"]

    # Query with plural form ("decorators") — matches via Porter-stemmed FTS5.
    res = client.get("/api/files/search", params={"q": "decorators"}, headers=headers)
    assert res.status_code == 200, res.text
    hits = res.json()
    assert len(hits) == 1
    assert hits[0]["file_id"] == file_id
    assert hits[0]["matched_field"] == "Full Text"
