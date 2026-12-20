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


def test_selective_thinking_disabled_for_study_pack_and_fast_paths(monkeypatch):
    """think=False is passed across all Study AI tasks (including Study Pack JSON) to eliminate hidden reasoning stalls."""
    from app.services import study_intelligence

    monkeypatch.setattr(
        "app.core.tiers.profile.get_active_profile",
        lambda tier=None: __import__(
            "app.core.tiers.profile", fromlist=["compute_runtime_profile"]
        ).compute_runtime_profile(
            __import__(
                "app.core.tiers.detection", fromlist=["HardwareSignals"]
            ).HardwareSignals(
                ram_bytes=16 * 1024**3,
                cpu_cores_physical=6,
                has_avx2=True,
                usable_gpu=True,
                vram_bytes=16 * 1024**3,
            ),
            tier or Tier.A,
        ),
    )

    with patch("app.services.study_intelligence._call_llm", return_value="{}") as mock_llm:
        generate_study_pack("OS synchronization text", tier=Tier.A)
        assert mock_llm.call_args.kwargs.get("think") is False
        assert (mock_llm.call_args.kwargs.get("num_predict") or 0) <= 2000

    with patch("app.services.study_intelligence._call_llm", return_value="{}") as mock_llm:
        generate_study_pack("OS synchronization text", tier=Tier.B)
        assert mock_llm.call_args.kwargs.get("think") is False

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

    def fake_gen(model, prompt, temperature=None, think=False, **_kwargs):
        seen.append({"model": model, "think": think})
        return "ok"

    monkeypatch.setattr(ollama_client, "is_server_reachable", lambda *a, **k: True)
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(ollama_client, "generate_text", fake_gen)

    study_intelligence._call_llm("fast prompt", tier=Tier.A, think=False)
    study_intelligence._call_llm("deep prompt", tier=Tier.A, think=True)

    assert seen[0] == {"model": settings.OLLAMA_MODEL_TIER_A, "think": False}
    assert seen[1] == {"model": settings.OLLAMA_MODEL_TIER_A, "think": True}


def test_answer_document_question_matches_section_colon_and_page_citations():
    mock_reply = "Decorators compose at runtime [Section: 3. Structure] and shown in [Page 2]."
    with patch("app.services.study_intelligence._call_llm", return_value=mock_reply):
        res = answer_document_question("Sample architecture text", "How do they compose?", tier=Tier.B)
        assert "Section: 3. Structure" in res["citations"]
        assert "Page 2" in res["citations"]


def test_generate_podcast_dialogue_handles_markdown_speaker_variants():
    mock_script = """**Alex:** Welcome back!
- **Jordan (Guest):** Thanks, excited to unpack CSS selectors.
1. [Alex]: Let's jump right into specificity."""
    with patch("app.services.study_intelligence._call_llm", return_value=mock_script):
        res = generate_podcast_dialogue("CSS specificity rules.", tier=Tier.B)
        assert len(res["dialogue"]) == 3
        assert [t["speaker"] for t in res["dialogue"]] == ["Alex", "Jordan", "Alex"]
        assert res["dialogue"][0]["line"] == "Welcome back!"
        assert res["dialogue"][1]["line"] == "Thanks, excited to unpack CSS selectors."


def test_generate_mermaid_concept_map_repairs_bare_quoted_nodes():
    mock_mermaid = 'flowchart TD\n  "Coffee Order" -->|"add milk"| "Total: $2.70"\n  "Total: $2.70" --> Receipt'
    with patch("app.services.study_intelligence._call_llm", return_value=mock_mermaid):
        res = generate_mermaid_concept_map("Coffee decorator billing flow.", tier=Tier.B)
        assert 'Q1["Coffee Order"]' in res
        assert 'Q2["Total: $2.70"]' in res
        assert '-->|"add milk"| Q2["Total: $2.70"]' in res


def test_synthesize_podcast_audio_strips_markdown_for_speech(monkeypatch):
    from app.services import study_intelligence
    from app.services.audio.tts.base import AudioData
    from app.services.models import runtime

    runtime.reset_runtime()
    spoken_inputs: list[str] = []

    class _FakeKokoro:
        sample_rate = 24000

        def __init__(self, voice=None, device="cpu"):
            self.voice = voice
            self.device = device

        def set_voice(self, voice):
            self.voice = voice

        def synthesize(self, text):
            spoken_inputs.append(text)
            return AudioData(pcm=b"\x00\x01" * 4800, sample_rate=24000)

    monkeypatch.setattr(
        "app.services.audio.tts.factory.get_tts_engine",
        lambda *_args, voice=None, **_kwargs: _FakeKokoro(voice=voice),
    )
    try:
        audio_bytes, timeline, _ = study_intelligence.synthesize_podcast_audio(
            [{"speaker": "Alex", "line": "Use `CoffeeDecorator` for **runtime** extensions."}]
        )
        assert audio_bytes
        assert len(timeline) == 1
        assert "`" not in spoken_inputs[0]
        assert "**" not in spoken_inputs[0]
        assert "CoffeeDecorator" in spoken_inputs[0]
    finally:
        runtime.reset_runtime()


def test_code_study_uses_document_context_and_cleans_output():
    from app.services import study_intelligence

    doc = """# Decorator Design Pattern

## 1. Component Interface
```python
class Coffee:
    def get_cost(self):
        pass
```

## 2. Decorator Base
```python
class CoffeeDecorator(Coffee):
    def __init__(self, coffee):
        self.coffee = coffee
```

## 3. Concrete Decorator
```python
class MilkDecorator(CoffeeDecorator):
    def get_cost(self):
        return self.coffee.get_cost() + 0.5
```"""
    seen_prompts: list[str] = []

    def fake_llm(prompt, **_kwargs):
        seen_prompts.append(prompt)
        return (
            "STUDY BREAKDOWN\n\n"
            "This belongs to the **Decorator Design Pattern**.\n\n"
            "### Complexity & Pitfalls\n"
            "- Time: $O(1)$ per wrapper call."
        )

    with patch("app.services.study_intelligence._call_llm", side_effect=fake_llm):
        res = study_intelligence.study_code_block(
            code="class CoffeeDecorator(Coffee):\n    def __init__(self, coffee):\n        self.coffee = coffee",
            language="python",
            action="explain",
            tier=Tier.A,
            document_context=doc,
            filename="DecoratorPattern.pdf",
        )

    assert len(seen_prompts) == 1
    prompt = seen_prompts[0]
    assert "DecoratorPattern.pdf" in prompt
    assert "Decorator Design Pattern" in prompt
    assert "class Coffee:" in prompt
    assert "class MilkDecorator" in prompt
    assert not res["explanation"].startswith("STUDY BREAKDOWN")
    assert "$O(1)$" not in res["explanation"]
    assert "`O(1)`" in res["explanation"]
