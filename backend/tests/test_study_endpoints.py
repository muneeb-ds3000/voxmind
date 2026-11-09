"""Integration tests for study intelligence, cross-document search, and telemetry endpoints."""

from __future__ import annotations

import io
from unittest.mock import patch
from fastapi.testclient import TestClient

from app.main import app

PASSWORD = "supersecret"
EMAIL = "study_user@example.com"


def _auth(client: TestClient) -> dict[str, str]:
    client.post(
        "/api/auth/signup",
        json={"name": "StudyUser", "email": EMAIL, "password": PASSWORD},
    )
    res = client.post(
        "/api/auth/login", data={"username": EMAIL, "password": PASSWORD}
    )
    token = res.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_system_telemetry_and_benchmark(client: TestClient):
    headers = _auth(client)

    # Telemetry endpoint
    res = client.get("/api/system/telemetry", headers=headers)
    assert res.status_code == 200
    data = res.json()
    assert "RTX 5060 Ti" in data["gpu_device"]
    assert "Air-Gapped" in data["offline_status"]
    assert "Kokoro" in data["tts_engine"]
    assert "gemma3:12b" in data["active_models"]

    # Benchmark export CSV endpoint
    bench_res = client.get("/api/system/benchmark-export", headers=headers)
    assert bench_res.status_code == 200
    assert "text/csv" in bench_res.headers["content-type"]
    assert "File ID,Original Filename" in bench_res.text


def test_study_endpoints_and_search(client: TestClient):
    headers = _auth(client)

    # 1. Upload a text document
    content = b"Operating System Deadlocks: Occur when multiple processes wait for resources. Condition 1 is Mutual Exclusion [Slide 4]."
    upload_res = client.post(
        "/api/files/upload",
        files={"file": ("deadlock_lecture.txt", io.BytesIO(content), "text/plain")},
        headers=headers,
    )
    assert upload_res.status_code == 201
    file_id = upload_res.json()["id"]

    # 2. Test Cross-Document Search
    search_res = client.get("/api/files/search?q=deadlock", headers=headers)
    assert search_res.status_code == 200
    results = search_res.json()
    assert len(results) >= 1
    assert results[0]["file_id"] == file_id

    # 3. Test In-Document Chat with Citation
    mock_chat = "Mutual Exclusion is required as noted in [Slide 4]."
    with patch("app.services.study_intelligence._call_llm", return_value=mock_chat):
        chat_res = client.post(
            f"/api/files/{file_id}/chat",
            json={"message": "What is Condition 1?"},
            headers=headers,
        )
        assert chat_res.status_code == 200
        assert "Slide 4" in chat_res.json()["citations"]

    # 4. Test Study Pack Generation & Retrieval
    mock_json = """{
      "flashcards": [{"front": "Deadlock", "back": "Resource waiting cycle", "tag": "OS"}],
      "quiz": [{"question": "What is deadlock?", "options": ["Cycle", "Thread", "Lock", "CPU"], "correct_index": 0, "explanation": "A cycle."}]
    }"""
    with patch("app.services.study_intelligence._call_llm", return_value=mock_json):
        pack_res = client.post(f"/api/files/{file_id}/study-pack", headers=headers)
        assert pack_res.status_code == 200
        assert len(pack_res.json()["flashcards"]) == 1

        # Retrieval from cache
        get_pack = client.get(f"/api/files/{file_id}/study-pack", headers=headers)
        assert get_pack.status_code == 200
        assert get_pack.json()["flashcards"][0]["front"] == "Deadlock"

    # 5. Test Podcast Generation
    mock_podcast = "Alex: Welcome to the show!\nJordan: Thanks Alex, deadlocks are fascinating."
    with patch("app.services.study_intelligence._call_llm", return_value=mock_podcast):
        pod_res = client.post(f"/api/files/{file_id}/podcast", headers=headers)
        assert pod_res.status_code == 200
        assert len(pod_res.json()["dialogue"]) == 2
        assert pod_res.json()["dialogue"][0]["speaker"] == "Alex"

    # 6. Test Concept Map (Mermaid) Generation
    mock_mermaid = "flowchart TD\n  P1[Process 1] --> R1[Resource]"
    with patch("app.services.study_intelligence._call_llm", return_value=mock_mermaid):
        map_res = client.post(f"/api/files/{file_id}/concept-map", headers=headers)
        assert map_res.status_code == 200
        assert "flowchart TD" in map_res.json()["mermaid"]

    # 7. Test Raw File Retrieval (Split View) with Header Auth
    raw_res = client.get(f"/api/files/{file_id}/raw", headers=headers)
    assert raw_res.status_code == 200
    assert b"Operating System Deadlocks" in raw_res.content

    # 8. Test Raw File Retrieval with Query Param Auth (Iframe compatible)
    token = headers["Authorization"].split()[1]
    raw_query_res = client.get(f"/api/files/{file_id}/raw?token={token}")
    assert raw_query_res.status_code == 200
    assert b"Operating System Deadlocks" in raw_query_res.content

    # 9. Test Raw File Retrieval with Unicode En-Dash Filename (RFC 5987 / RFC 6266)
    unicode_doc = b"Software Evolution: Lehman's laws of software evolution."
    doc_res = client.post(
        "/api/files/upload",
        files={
            "file": (
                "Chapter 9 \u2013 Software Evolution.txt",
                io.BytesIO(unicode_doc),
                "text/plain",
            )
        },
        headers=headers,
    )
    assert doc_res.status_code == 201
    doc_id = doc_res.json()["id"]

    unicode_res = client.get(f"/api/files/{doc_id}/raw", headers=headers)
    assert unicode_res.status_code == 200
    assert "filename*=UTF-8''" in unicode_res.headers.get("content-disposition", "")

    # 10. Test Raw File Download
    download_res = client.get(f"/api/files/{doc_id}/raw?download=true", headers=headers)
    assert download_res.status_code == 200
    assert "attachment;" in download_res.headers.get("content-disposition", "")
    assert "filename*=UTF-8''" in download_res.headers.get("content-disposition", "")

    # 10. Test Raw File Download
    download_res = client.get(f"/api/files/{file_id}/raw?download=true", headers=headers)
    assert download_res.status_code == 200
    assert "attachment;" in download_res.headers.get("content-disposition", "")
    assert "filename*=UTF-8''" in download_res.headers.get("content-disposition", "")
