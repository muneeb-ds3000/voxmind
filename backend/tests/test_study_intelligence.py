"""Tests for Study Intelligence service (app/services/study_intelligence.py)."""

from __future__ import annotations

from unittest.mock import patch

from app.core.tiers import Tier
from app.services.study_intelligence import (
    answer_document_question,
    generate_mermaid_concept_map,
    generate_podcast_dialogue,
    generate_study_pack,
)


def test_answer_document_question_with_citations():
    mock_llm_response = "Deadlock requires 4 conditions as shown in [Slide 4]. Mutual exclusion is key."
    with patch("app.services.study_intelligence._call_llm", return_value=mock_llm_response):
        res = answer_document_question("Sample deadlock text", "What are the conditions?", tier=Tier.A)
        assert "Deadlock requires 4 conditions" in res["answer"]
        assert "Slide 4" in res["citations"]


def test_answer_empty_document():
    res = answer_document_question("", "What is this?", tier=Tier.A)
    assert "no readable text" in res["answer"].lower()
    assert res["citations"] == []


def test_generate_study_pack_json_parsing():
    mock_json = """{
      "flashcards": [
        {"front": "Semaphore", "back": "A synchronization variable", "tag": "OS"}
      ],
      "quiz": [
        {
          "question": "What is a semaphore?",
          "options": ["Variable", "Thread", "CPU", "Disk"],
          "correct_index": 0,
          "explanation": "It controls access to shared resources."
        }
      ]
    }"""
    with patch("app.services.study_intelligence._call_llm", return_value=mock_json):
        res = generate_study_pack("OS synchronization text", tier=Tier.A)
        assert len(res["flashcards"]) == 1
        assert res["flashcards"][0]["front"] == "Semaphore"
        assert len(res["quiz"]) == 1
        assert res["quiz"][0]["correct_index"] == 0


def test_generate_study_pack_fallback_on_invalid_json():
    with patch("app.services.study_intelligence._call_llm", return_value="Not valid json"):
        res = generate_study_pack("Some text", tier=Tier.A)
        assert len(res["flashcards"]) >= 1
        assert len(res["quiz"]) >= 1


def test_generate_podcast_dialogue_parsing():
    mock_script = """Alex: Welcome to today's breakdown!
Jordan: Thanks Alex, today we're discussing operating system deadlocks.
Alex: What causes a deadlock in practice?
Jordan: It happens when threads wait on each other in a circular chain."""

    with patch("app.services.study_intelligence._call_llm", return_value=mock_script):
        res = generate_podcast_dialogue("Deadlock text", tier=Tier.A)
        assert len(res["dialogue"]) == 4
        assert res["dialogue"][0]["speaker"] == "Alex"
        assert res["dialogue"][1]["speaker"] == "Jordan"
        assert "Alex: Welcome to today's breakdown!" in res["full_transcript"]


def test_generate_mermaid_concept_map():
    mock_mermaid = "flowchart TD\n  A[Process 1] --> B[Resource Mutex]\n  B --> C[Process 2]"
    with patch("app.services.study_intelligence._call_llm", return_value=mock_mermaid):
        res = generate_mermaid_concept_map("OS text", tier=Tier.A)
        assert "flowchart TD" in res
        assert "Process 1" in res


def test_selective_thinking_enabled_only_for_study_pack():
    """think=True is passed ONLY by generate_study_pack; all other paths leave think=False."""
    from app.services import study_intelligence

    with patch("app.services.study_intelligence._call_llm", return_value="{}") as mock_llm:
        generate_study_pack("OS synchronization text", tier=Tier.A)
        assert mock_llm.call_args.kwargs.get("think") is True

    with patch("app.services.study_intelligence._call_llm", return_value="Answer") as mock_llm:
        study_intelligence.answer_document_question("Doc text", "What is X?", tier=Tier.A)
        assert mock_llm.call_args.kwargs.get("think", False) is False

    with patch(
        "app.services.study_intelligence._call_llm",
        return_value="Alex: Hi\nJordan: Hello",
    ) as mock_llm:
        generate_podcast_dialogue("Deadlock text", tier=Tier.A)
        assert mock_llm.call_args.kwargs.get("think", False) is False

    with patch(
        "app.services.study_intelligence._call_llm",
        return_value="flowchart TD\n  A --> B",
    ) as mock_llm:
        generate_mermaid_concept_map("OS text", tier=Tier.A)
        assert mock_llm.call_args.kwargs.get("think", False) is False


def test_call_llm_forwards_think_to_ollama_client(monkeypatch):
    from app.core.config import settings
    from app.services import study_intelligence
    from app.services.models import ollama_client

    seen: list[dict] = []

    def fake_gen(model, prompt, temperature=None, think=False):
        seen.append({"model": model, "think": think})
        return "ok"

    monkeypatch.setattr(ollama_client, "is_server_reachable", lambda *a, **k: True)
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(ollama_client, "generate_text", fake_gen)

    study_intelligence._call_llm("fast prompt", tier=Tier.A, think=False)
    study_intelligence._call_llm("deep prompt", tier=Tier.A, think=True)

    assert seen[0] == {"model": settings.OLLAMA_MODEL_TIER_A, "think": False}
    assert seen[1] == {"model": settings.OLLAMA_MODEL_TIER_A, "think": True}
