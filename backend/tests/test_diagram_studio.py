"""Unit and integration tests for Diagram Studio (React Flow + Excalidraw persistence & AI generation)."""

from __future__ import annotations

import io
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.tiers import Tier, reset_tier_cache
from app.services.study_intelligence import (
    _sanitize_reconstructed_svg,
    generate_structured_diagram,
)


def _auth(client: TestClient, email: str = "diagram_user@example.com") -> dict[str, str]:
    client.post(
        "/api/auth/signup",
        json={"name": "DiagramUser", "email": email, "password": "supersecret"},
    )
    res = client.post(
        "/api/auth/login",
        data={"username": email, "password": "supersecret"},
    )
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def test_generate_structured_diagram_sanitizes_and_falls_back():
    raw = """```json
    {
      "title": "Decorator Architecture",
      "nodes": [
        {"id": "n1", "label": "Coffee Interface", "subtitle": "+getCost() | +getDescription()", "shape": "class", "color": "blue"},
        {"id": "n2", "label": "PlainCoffee", "subtitle": "Base cost", "shape": "class", "color": "mint"},
        {"id": "n3", "label": "SugarDecorator", "subtitle": "Adds $0.2", "shape": "unknown_shape", "color": "invalid_color"}
      ],
      "edges": [
        {"source": "n2", "target": "n1", "label": "implements", "style": "dashed"},
        {"source": "n3", "target": "n1", "label": "wraps", "style": "solid"},
        {"source": "n1", "target": "n1", "label": "self-loop"},
        {"source": "n1", "target": "missing", "label": "dangling"}
      ]
    }
    ```"""
    with patch("app.services.study_intelligence._call_llm", return_value=raw):
        out = generate_structured_diagram(
            "Decorator Pattern overview",
            diagram_type="class",
            direction="LR",
            tier=Tier.A,
        )

    assert out["is_fallback"] is False
    assert out["title"] == "Decorator Architecture"
    flow = out["flow"]
    assert flow["direction"] == "LR"
    assert len(flow["nodes"]) == 3
    assert flow["nodes"][2]["shape"] == "class"  # invalid shape coerced to class
    assert flow["nodes"][2]["color"] == "slate"
    assert len(flow["edges"]) == 2
    assert flow["edges"][0]["style"] == "dashed"

    # Rich shape_id inference & preservation
    raw_rich = """{
      "title": "Database Architecture",
      "nodes": [
        {"id": "g", "label": "Neo4j Graph", "shape_id": "db.graph_db", "color": "mint"},
        {"id": "q", "label": "Kafka Queue", "shape_id": "db.queue", "color": "amber"}
      ],
      "edges": [{"source": "g", "target": "q", "label": "events"}]
    }"""
    with patch("app.services.study_intelligence._call_llm", return_value=raw_rich):
        rich_out = generate_structured_diagram("Graph & queue pipeline", tier=Tier.A)
    assert rich_out["flow"]["nodes"][0]["shape_id"] == "db.graph_db"
    assert rich_out["flow"]["nodes"][0]["shape"] == "database"
    assert rich_out["flow"]["nodes"][1]["shape_id"] == "db.queue"
    assert rich_out["flow"]["nodes"][1]["shape"] == "database"

    # Malformed LLM text triggers deterministic heading fallback
    with patch("app.services.study_intelligence._call_llm", return_value="not valid json"):
        fallback = generate_structured_diagram(
            "# Topic One\nDetails\n## Topic Two\nMore\n## Topic Three",
            diagram_type="concept",
            tier=Tier.B,
        )
    assert fallback["is_fallback"] is True
    assert len(fallback["flow"]["nodes"]) == 3
    assert len(fallback["flow"]["edges"]) == 2


def test_diagram_studio_endpoints_roundtrip_and_preserve_whiteboard(client: TestClient):
    headers = _auth(client)
    up = client.post(
        "/api/files/upload",
        files={
            "file": (
                "design_patterns.txt",
                io.BytesIO(b"# Decorator\nWraps objects dynamically.\n## Benefits\nFlexible composition."),
                "text/plain",
            )
        },
        headers=headers,
    )
    assert up.status_code == 201
    fid = up.json()["id"]

    # Initial GET returns clean empty state
    init_res = client.get(f"/api/files/{fid}/diagram", headers=headers)
    assert init_res.status_code == 200
    assert init_res.json()["active_engine"] == "flow"
    assert init_res.json()["flow"]["nodes"] == []

    # Manual PUT saves both structured flow nodes and Excalidraw whiteboard elements
    put_payload = {
        "active_engine": "whiteboard",
        "diagram_type": "architecture",
        "title": "My Diagram",
        "flow": {
            "nodes": [
                {
                    "id": "a",
                    "label": "Client",
                    "subtitle": "UI",
                    "shape": "terminal",
                    "color": "blue",
                    "position": {"x": 100, "y": 50},
                }
            ],
            "edges": [],
            "direction": "TB",
        },
        "whiteboard": {
            "elements": [{"id": "rect-1", "type": "rectangle", "x": 10, "y": 20}],
            "app_state": {"viewBackgroundColor": "#ffffff"},
        },
        "ai_generated": False,
    }
    put_res = client.put(f"/api/files/{fid}/diagram", json=put_payload, headers=headers)
    assert put_res.status_code == 200
    assert put_res.json()["active_engine"] == "whiteboard"
    assert len(put_res.json()["whiteboard"]["elements"]) == 1

    # AI generate updates flow while preserving existing whiteboard elements
    mock_ai = '{"title":"AI Flow","nodes":[{"id":"n1","label":"Start","shape":"terminal","color":"blue"},{"id":"n2","label":"Process","shape":"process","color":"mint"}],"edges":[{"source":"n1","target":"n2","label":"next","style":"solid"}]}'
    with patch("app.services.study_intelligence._call_llm", return_value=mock_ai):
        gen_res = client.post(
            f"/api/files/{fid}/diagram/generate",
            json={"diagram_type": "flowchart", "prompt": "Focus on flow", "direction": "TB"},
            headers=headers,
        )
    assert gen_res.status_code == 200
    assert len(gen_res.json()["flow"]["nodes"]) == 2

    after_res = client.get(f"/api/files/{fid}/diagram", headers=headers)
    assert after_res.status_code == 200
    after = after_res.json()
    assert after["ai_generated"] is True
    assert after["flow"]["nodes"][1]["label"] == "Process"
    assert len(after["whiteboard"]["elements"]) == 1  # preserved!


def test_diagram_generate_blocked_on_tier_d_while_manual_save_works(client: TestClient, monkeypatch):
    headers = _auth(client, email="tierd_diagram@example.com")
    up = client.post(
        "/api/files/upload",
        files={"file": ("notes.txt", io.BytesIO(b"Simple notes"), "text/plain")},
        headers=headers,
    )
    fid = up.json()["id"]

    monkeypatch.setattr(settings, "TIER_OVERRIDE", "D")
    reset_tier_cache()
    try:
        # AI generation blocked on Tier D
        gen_res = client.post(
            f"/api/files/{fid}/diagram/generate",
            json={"diagram_type": "architecture"},
            headers=headers,
        )
        assert gen_res.status_code == 400

        # Manual PUT/GET still works offline on Tier D (including empty labels & Draw.io format styles)
        save_res = client.put(
            f"/api/files/{fid}/diagram",
            json={
                "active_engine": "flow",
                "diagram_type": "architecture",
                "title": "Manual Tier D Diagram",
                "flow": {
                    "nodes": [
                        {
                            "id": "n1",
                            "label": "",
                            "shape": "process",
                            "shape_id": "drawio.aws4.folder",
                            "color": "slate",
                            "z_index": 3,
                            "locked": True,
                            "style_props": {"fillColor": "#1e293b", "opacity": 90, "rotation": 45},
                        },
                        {
                            "id": "n2",
                            "label": "Database",
                            "shape": "database",
                            "shape_id": "db.cylinder",
                            "color": "mint",
                        },
                    ],
                    "edges": [
                        {
                            "id": "e1",
                            "source": "n1",
                            "target": "n2",
                            "source_handle": "e-1",
                            "target_handle": "w-3",
                            "label": "reads",
                            "style": "dashed",
                            "edge_type": "step",
                            "z_index": 2,
                            "style_props": {"markerStart": "crow_one", "markerEnd": "crow_zero_many", "strokeWidth": 3},
                        }
                    ],
                    "direction": "TB",
                },
                "whiteboard": {"elements": [], "app_state": {}},
            },
            headers=headers,
        )
        assert save_res.status_code == 200
        saved_flow = save_res.json()["flow"]
        assert saved_flow["nodes"][0]["label"] == ""
        assert saved_flow["nodes"][0]["locked"] is True
        assert saved_flow["nodes"][0]["z_index"] == 3
        assert saved_flow["nodes"][0]["style_props"]["rotation"] == 45
        assert saved_flow["edges"][0]["edge_type"] == "step"
        assert saved_flow["edges"][0]["style_props"]["markerStart"] == "crow_one"
        assert saved_flow["edges"][0]["style_props"]["markerEnd"] == "crow_zero_many"
    finally:
        reset_tier_cache()


def test_diagram_tool_nodes_roundtrip_and_recognize_sketch(client: TestClient, monkeypatch):
    headers = _auth(client, email="sketch_diagram@example.com")
    up = client.post(
        "/api/files/upload",
        files={"file": ("arch.txt", io.BytesIO(b"Microservices"), "text/plain")},
        headers=headers,
    )
    fid = up.json()["id"]

    # Roundtrip frame parent_id, freehand custom_svg, image_data, and long text labels
    long_text = "Standalone multi-line diagram annotation " * 6
    put_res = client.put(
        f"/api/files/{fid}/diagram",
        json={
            "active_engine": "flow",
            "diagram_type": "architecture",
            "title": "Unified Canvas",
            "flow": {
                "nodes": [
                    {
                        "id": "frame-1",
                        "label": "Core Frame",
                        "shape": "process",
                        "shape_id": "core.frame",
                        "color": "slate",
                        "width": 380,
                        "height": 260,
                        "z_index": -10,
                    },
                    {
                        "id": "sketch-1",
                        "label": "",
                        "shape": "note",
                        "shape_id": "core.freehand",
                        "color": "slate",
                        "parent_id": "frame-1",
                        "width": 14,
                        "height": 14,
                        "custom_svg": '<path d="M 2 2 L 10 10" />',
                        "custom_viewbox": "0 0 14 14",
                    },
                    {
                        "id": "txt-1",
                        "label": long_text,
                        "shape": "note",
                        "shape_id": "core.text",
                        "color": "slate",
                        "width": 220,
                        "height": 64,
                    },
                    {
                        "id": "img-1",
                        "label": "Icon",
                        "shape": "process",
                        "shape_id": "core.image",
                        "color": "slate",
                        "image_data": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8//8/AwAI/AL+X2nNAAAAAElFTkSuQmCC",
                    },
                ],
                "edges": [],
                "direction": "TB",
            },
            "whiteboard": {"elements": [], "app_state": {}},
        },
        headers=headers,
    )
    assert put_res.status_code == 200
    saved_nodes = put_res.json()["flow"]["nodes"]
    assert saved_nodes[1]["parent_id"] == "frame-1"
    assert saved_nodes[1]["custom_svg"] == '<path d="M 2 2 L 10 10" />'
    assert saved_nodes[1]["width"] == 14
    assert saved_nodes[2]["label"] == long_text
    assert saved_nodes[3]["image_data"].startswith("data:image/png;base64,")

    # 1x1 tiny PNG base64
    valid_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

    monkeypatch.setattr(settings, "TIER_OVERRIDE", "A")
    reset_tier_cache()
    try:
        mock_vision = '{"guessed_name": "Database Cylinder", "search_keywords": ["database", "cylinder"], "suggested_shape_ids": ["db.cylinder", "erd.database"]}'
        with (
            patch("app.services.models.ollama_client.require_ready", return_value=None),
            patch("app.services.models.ollama_client.generate_with_image", return_value=mock_vision),
        ):
            rec_res = client.post(
                f"/api/files/{fid}/diagram/recognize-sketch",
                json={"image_base64": valid_png},
                headers=headers,
            )
        assert rec_res.status_code == 200
        body = rec_res.json()
        assert body["guessed_name"] == "Database Cylinder"
        assert "database" in body["search_keywords"]
        assert "db.cylinder" in body["suggested_shape_ids"]
        assert body["reconstructed_svg"] is None

        # Valid reconstructed_svg passes through, unsafe script/handler gets stripped
        mock_vec = '{"guessed_name": "Right Arrow", "search_keywords": ["arrow"], "suggested_shape_ids": ["arrow.right"], "reconstructed_svg": "<svg viewBox=\\"0 0 100 100\\"><path d=\\"M10 50 L85 50\\" stroke=\\"var(--vm-node-stroke)\\"/></svg>"}'
        with (
            patch("app.services.models.ollama_client.require_ready", return_value=None),
            patch("app.services.models.ollama_client.generate_with_image", return_value=mock_vec),
        ):
            vec_res = client.post(
                f"/api/files/{fid}/diagram/recognize-sketch",
                json={"image_base64": valid_png},
                headers=headers,
            )
        assert vec_res.status_code == 200
        assert '<path d="M10 50 L85 50"' in vec_res.json()["reconstructed_svg"]

        assert _sanitize_reconstructed_svg('<path d="M0 0 L10 10"/><script>alert(1)</script>') is None
        assert _sanitize_reconstructed_svg('<rect width="10" height="10" onload="x()"/>') is None
        assert _sanitize_reconstructed_svg('<foreignObject><div/></foreignObject>') is None

        # Invalid base64 -> 400
        bad_res = client.post(
            f"/api/files/{fid}/diagram/recognize-sketch",
            json={"image_base64": "not-valid-base64-!!!-000000000000000000000"},
            headers=headers,
        )
        assert bad_res.status_code == 400
    finally:
        reset_tier_cache()

    # Tier D blocked cleanly -> 400
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "D")
    reset_tier_cache()
    try:
        tier_d_res = client.post(
            f"/api/files/{fid}/diagram/recognize-sketch",
            json={"image_base64": valid_png},
            headers=headers,
        )
        assert tier_d_res.status_code == 400
    finally:
        reset_tier_cache()


def test_multi_diagram_crud_legacy_sync_and_standalone_sketch(client: TestClient, monkeypatch):
    headers_a = _auth(client, email="diagrams_a@example.com")
    headers_b = _auth(client, email="diagrams_b@example.com")

    # Upload a document and save a legacy diagram via PUT /api/files/{fid}/diagram
    up = client.post(
        "/api/files/upload",
        files={"file": ("legacy_doc.txt", io.BytesIO(b"Architecture overview"), "text/plain")},
        headers=headers_a,
    )
    fid = up.json()["id"]
    client.put(
        f"/api/files/{fid}/diagram",
        json={
            "active_engine": "flow",
            "diagram_type": "architecture",
            "title": "Legacy Synced Diagram",
            "flow": {
                "nodes": [
                    {
                        "id": "n1",
                        "label": "API",
                        "shape": "process",
                        "color": "blue",
                        "position": {"x": 10, "y": 20},
                    }
                ],
                "edges": [],
                "direction": "TB",
            },
            "whiteboard": {"elements": [], "app_state": {}},
        },
        headers=headers_a,
    )

    # Create a second diagram linked to the SAME document + a standalone diagram
    res_linked2 = client.post(
        "/api/diagrams",
        json={
            "title": "Database ERD v2",
            "file_id": fid,
            "diagram_type": "architecture",
            "state": {
                "active_engine": "flow",
                "diagram_type": "architecture",
                "title": "Database ERD v2",
                "flow": {
                    "nodes": [
                        {"id": "db1", "label": "Users", "shape": "database", "color": "mint", "position": {"x": 0, "y": 0}},
                        {"id": "db2", "label": "Orders", "shape": "database", "color": "amber", "position": {"x": 200, "y": 0}},
                    ],
                    "edges": [{"id": "e1", "source": "db1", "target": "db2", "style": "solid"}],
                    "direction": "LR",
                },
                "whiteboard": {"elements": [], "app_state": {}},
            },
        },
        headers=headers_a,
    )
    assert res_linked2.status_code == 201
    linked2_id = res_linked2.json()["id"]
    assert res_linked2.json()["node_count"] == 2
    assert len(res_linked2.json()["preview_nodes"]) == 2

    res_standalone = client.post(
        "/api/diagrams",
        json={
            "title": "Standalone Flowchart",
            "diagram_type": "flowchart",
            "state": {
                "active_engine": "flow",
                "diagram_type": "flowchart",
                "title": "Standalone Flowchart",
                "flow": {"nodes": [], "edges": [], "direction": "TB"},
                "whiteboard": {"elements": [], "app_state": {}},
            },
        },
        headers=headers_a,
    )
    assert res_standalone.status_code == 201
    standalone_id = res_standalone.json()["id"]
    assert res_standalone.json()["file_id"] is None

    # List filters: all, linked, standalone, search query q
    all_rows = client.get("/api/diagrams", headers=headers_a).json()
    assert len(all_rows) >= 3
    standalone_rows = client.get("/api/diagrams?scope=standalone", headers=headers_a).json()
    assert any(r["id"] == standalone_id for r in standalone_rows)
    assert all(r["file_id"] is None for r in standalone_rows)

    q_rows = client.get("/api/diagrams?q=Database", headers=headers_a).json()
    assert len(q_rows) == 1
    assert q_rows[0]["id"] == linked2_id

    # Cross-user isolation -> 404
    assert client.get(f"/api/diagrams/{linked2_id}", headers=headers_b).status_code == 404

    # Update + duplicate + delete
    upd = client.put(
        f"/api/diagrams/{standalone_id}",
        json={"title": "Renamed Flowchart"},
        headers=headers_a,
    )
    assert upd.status_code == 200
    assert upd.json()["title"] == "Renamed Flowchart"

    dup = client.post(f"/api/diagrams/{linked2_id}/duplicate", headers=headers_a)
    assert dup.status_code == 201
    assert "Copy" in dup.json()["title"]

    assert client.delete(f"/api/diagrams/{standalone_id}", headers=headers_a).status_code == 204
    assert client.get(f"/api/diagrams/{standalone_id}", headers=headers_a).status_code == 404

    # Standalone /api/diagrams/recognize-sketch works without file_id
    valid_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "A")
    reset_tier_cache()
    try:
        with (
            patch("app.services.models.ollama_client.require_ready", return_value=None),
            patch(
                "app.services.models.ollama_client.generate_with_image",
                return_value='{"guessed_name": "Right Arrow", "search_keywords": ["arrow"], "suggested_shape_ids": ["arrow.right"]}',
            ),
        ):
            rec = client.post(
                "/api/diagrams/recognize-sketch",
                json={"image_base64": valid_png},
                headers=headers_a,
            )
        assert rec.status_code == 200
        assert rec.json()["guessed_name"] == "Right Arrow"
    finally:
        reset_tier_cache()


def test_sanitize_diagram_graph_preserves_frames_and_parent_ids():
    from app.services.study_intelligence import _sanitize_diagram_graph

    raw = """{
      "title": "3-Layer E-Commerce System",
      "nodes": [
        {"id": "c1", "label": "Web App", "shape": "terminal", "color": "blue", "parent_id": "f1"},
        {"id": "c2", "label": "Order API", "shape": "process", "color": "mint", "parent_id": "f2"},
        {"id": "c3", "label": "Postgres DB", "shape": "database", "shape_id": "db.cylinder", "color": "purple", "parent_id": "f3"},
        {"id": "f1", "label": "Front End", "shape": "process", "shape_id": "core.frame", "color": "blue"},
        {"id": "f2", "label": "Core Architecture", "shape": "process", "shape_id": "core.frame", "color": "mint"},
        {"id": "f3", "label": "Storage", "shape": "process", "color": "purple"},
        {"id": "bad", "label": "Orphan Check", "shape": "process", "parent_id": "nonexistent"}
      ],
      "edges": [
        {"source": "c1", "target": "c2", "label": "HTTPS"},
        {"source": "c2", "target": "c3", "label": "SQL"}
      ]
    }"""
    res = _sanitize_diagram_graph(
        raw, doc_text="E-Commerce", diagram_type="architecture", direction="TB"
    )
    nodes = res["flow"]["nodes"]
    # Parent frames must precede children, even when listed later in model output
    first_three_ids = [n["id"] for n in nodes[:3]]
    assert set(first_three_ids) == {"f1", "f2", "f3"}
    for fnode in nodes[:3]:
        assert fnode["shape_id"] == "core.frame"
        assert fnode["z_index"] == -10

    by_id = {n["id"]: n for n in nodes}
    assert by_id["c1"]["parent_id"] == "f1"
    assert by_id["c2"]["parent_id"] == "f2"
    assert by_id["c3"]["parent_id"] == "f3"
    assert "parent_id" not in by_id["bad"]
    assert len(res["flow"]["edges"]) == 2


def test_auto_and_standalone_prompt_diagram_generation(client: TestClient, monkeypatch):
    captured_prompts: list[str] = []

    def fake_llm(prompt: str, *, tier=Tier.A, temperature=0.25):
        captured_prompts.append(prompt)
        return """{
          "title": "Checkout State Machine",
          "diagram_type": "flowchart",
          "nodes": [
            {"id": "s1", "label": "Cart Review", "shape": "terminal", "color": "blue"},
            {"id": "d1", "label": "Payment Valid?", "shape": "decision", "color": "amber"},
            {"id": "p1", "label": "Confirm Order", "shape": "process", "color": "mint"}
          ],
          "edges": [
            {"source": "s1", "target": "d1", "label": "submit"},
            {"source": "d1", "target": "p1", "label": "Yes"}
          ]
        }"""

    # Standalone prompt-only call works even with empty doc_text
    with patch("app.services.study_intelligence._call_llm", side_effect=fake_llm):
        out = generate_structured_diagram(
            "",
            diagram_type="auto",
            custom_prompt="Draw a checkout approval flowchart",
            direction="TB",
            tier=Tier.A,
        )
    assert out["is_fallback"] is False
    assert out["diagram_type"] == "flowchart"
    assert len(out["flow"]["nodes"]) == 3
    assert "DOCUMENT TEXT" not in captured_prompts[-1]

    # Hybrid file + prompt mode instructs independent or document-grounded adherence
    with patch("app.services.study_intelligence._call_llm", side_effect=fake_llm):
        hybrid = generate_structured_diagram(
            "Operating systems manage CPU scheduling and virtual memory.",
            diagram_type="auto",
            custom_prompt="Draw an e-commerce checkout flow",
            direction="LR",
            tier=Tier.A,
        )
    assert hybrid["diagram_type"] == "flowchart"
    assert "USER REQUEST & DOCUMENT GROUNDING POLICY" in captured_prompts[-1]

    # Endpoint POST /api/diagrams/generate validates empty prompts and respects Tier gate
    headers = _auth(client, email="standalone_ai@example.com")
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "A")
    reset_tier_cache()
    try:
        bad = client.post(
            "/api/diagrams/generate",
            json={"diagram_type": "auto", "prompt": "   ", "direction": "TB"},
            headers=headers,
        )
        assert bad.status_code == 400

        with patch("app.services.study_intelligence._call_llm", side_effect=fake_llm):
            ok = client.post(
                "/api/diagrams/generate",
                json={
                    "diagram_type": "auto",
                    "prompt": "Draw a checkout flowchart",
                    "direction": "TB",
                },
                headers=headers,
            )
        assert ok.status_code == 200
        assert ok.json()["diagram_type"] == "flowchart"
        assert len(ok.json()["flow"]["nodes"]) == 3

        monkeypatch.setattr(settings, "TIER_OVERRIDE", "C")
        reset_tier_cache()
        with patch("app.services.study_intelligence._call_llm", side_effect=fake_llm):
            ok_c = client.post(
                "/api/diagrams/generate",
                json={"diagram_type": "auto", "prompt": "Draw a checkout flowchart"},
                headers=headers,
            )
        assert ok_c.status_code == 200

        monkeypatch.setattr(settings, "TIER_OVERRIDE", "D")
        reset_tier_cache()
        blocked = client.post(
            "/api/diagrams/generate",
            json={"diagram_type": "auto", "prompt": "Draw a checkout flowchart"},
            headers=headers,
        )
        assert blocked.status_code == 400
    finally:
        reset_tier_cache()

