"""Unit and integration tests for Diagram Studio (React Flow + Excalidraw persistence & AI generation)."""

from __future__ import annotations

import io
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.tiers import Tier, reset_tier_cache
from app.services.study_intelligence import generate_structured_diagram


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


def test_diagram_generate_blocked_on_tier_c_while_manual_save_works(client: TestClient, monkeypatch):
    headers = _auth(client, email="tierc_diagram@example.com")
    up = client.post(
        "/api/files/upload",
        files={"file": ("notes.txt", io.BytesIO(b"Simple notes"), "text/plain")},
        headers=headers,
    )
    fid = up.json()["id"]

    monkeypatch.setattr(settings, "TIER_OVERRIDE", "C")
    reset_tier_cache()
    try:
        # AI generation blocked on Tier C
        gen_res = client.post(
            f"/api/files/{fid}/diagram/generate",
            json={"diagram_type": "architecture"},
            headers=headers,
        )
        assert gen_res.status_code == 400

        # Manual PUT/GET still works offline on Tier C (including empty labels & Draw.io format styles)
        save_res = client.put(
            f"/api/files/{fid}/diagram",
            json={
                "active_engine": "flow",
                "diagram_type": "architecture",
                "title": "Manual Tier C Diagram",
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
