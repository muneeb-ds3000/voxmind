"""Tests for parameterized Summarize & Explain profiles and options."""

import pytest
from app.core.tiers.tier import Tier
from app.services.models import ollama_client
from app.services.text_understanding import explain, prompts, summarize
from app.services.text_understanding.prompts import (
    build_explain_prompt,
    build_summarize_prompt,
)


def test_build_summarize_prompt_profiles():
    text = "Machine learning models require training data."
    
    # 1. Structured Clean
    p_clean = build_summarize_prompt(text, profile="structured_clean", detail_level="balanced")
    assert "Clean, reorganize, and structure" in p_clean
    assert text in p_clean

    # 2. Executive TL;DR
    p_exec = build_summarize_prompt(text, profile="executive_tldr", detail_level="concise")
    assert "Executive Brief" in p_exec
    assert "Length: High compression" in p_exec

    # 3. Comprehensive Study Notes
    p_notes = build_summarize_prompt(text, profile="comprehensive_notes", detail_level="detailed")
    assert "in-depth study and research notes" in p_notes
    assert "Length: Thorough coverage" in p_notes

    # 4. Action Takeaways
    p_action = build_summarize_prompt(text, profile="action_takeaways", format_style="bullets")
    assert "actionable takeaways" in p_action
    assert "headings and concise `-` bullet points" in p_action

    # 5. Q&A Concepts
    p_qa = build_summarize_prompt(text, profile="qa_concepts")
    assert "Question-and-Answer" in p_qa
    assert "### Q:" in p_qa


def test_build_explain_prompt_profiles():
    text = "The AES algorithm uses substitution-permutation networks."

    # 1. Intuitive Everyday Analogies
    p_analogy = build_explain_prompt(text, profile="intuitive_analogies", complexity="beginner")
    assert "everyday analogies" in p_analogy
    assert "no prior background" in p_analogy

    # 2. Step-by-Step Workflow
    p_steps = build_explain_prompt(text, profile="step_by_step", complexity="intermediate")
    assert "step by step" in p_steps
    assert "basic background" in p_steps

    # 3. Technical Deep-Dive
    p_tech = build_explain_prompt(text, profile="technical_deep_dive", complexity="advanced")
    assert "rigorous technical deep dive" in p_tech
    assert "domain specialist" in p_tech

    # 4. Business Impact
    p_biz = build_explain_prompt(text, profile="business_impact", complexity="intermediate")
    assert "business impact" in p_biz


def test_summarize_passes_parameters_to_llm(monkeypatch):
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    captured_prompts = []

    def fake_gen(model, prompt, host=None, **_kwargs):
        captured_prompts.append(prompt)
        return "Executive brief summary result."

    monkeypatch.setattr(ollama_client, "generate_text", fake_gen)

    out = summarize.summarize_text(
        "Important quarterly financial metrics and findings.",
        Tier.B,
        profile="executive_tldr",
        detail_level="concise",
        format_style="bullets",
    )

    assert out == "Executive brief summary result."
    assert len(captured_prompts) == 1
    assert "Executive Brief" in captured_prompts[0]
    assert "High compression" in captured_prompts[0]


def test_explain_passes_parameters_to_llm(monkeypatch):
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    captured_prompts = []

    def fake_gen(model, prompt, host=None, **_kwargs):
        captured_prompts.append(prompt)
        return "Deep dive explanation result."

    monkeypatch.setattr(ollama_client, "generate_text", fake_gen)

    out = explain.explain_text(
        "Quantum computing superposition principles.",
        Tier.A,
        profile="technical_deep_dive",
        complexity="advanced",
    )

    assert out == "Deep dive explanation result."
    assert len(captured_prompts) == 1
    assert "rigorous technical deep dive" in captured_prompts[0]
    assert "domain specialist" in captured_prompts[0]


def test_summarize_format_and_length_word_budgets_are_distinct():
    long_text = " ".join(["word"] * 2000)
    short_p = build_summarize_prompt(long_text, profile="structured_clean", detail_level="concise", format_style="bullets")
    med_p = build_summarize_prompt(long_text, profile="structured_clean", detail_level="balanced", format_style="hybrid")
    deep_p = build_summarize_prompt(long_text, profile="structured_clean", detail_level="detailed", format_style="paragraphs")

    assert "STRICT BULLETS ONLY" in short_p and "Do NOT write multi-sentence prose paragraphs" in short_p
    assert "MIXED BRIEF + BULLETS" in med_p
    assert "STRICT NARRATIVE PROSE ONLY" in deep_p and "Do NOT use bullet points" in deep_p

    b_short = prompts._summary_word_budget(2000, "concise", "structured_clean")
    b_med = prompts._summary_word_budget(2000, "balanced", "structured_clean")
    b_deep = prompts._summary_word_budget(2000, "detailed", "structured_clean")
    assert b_short[1] < b_med[1] < b_deep[1]

    qa_p = build_summarize_prompt(long_text, profile="qa_concepts", format_style="paragraphs")
    assert "STRICT Q&A STRUCTURE" in qa_p
    assert "Do NOT use bullet points" not in qa_p


def test_multichunk_summarize_preserves_style_length_and_format_in_combine(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "TEXT_MAX_CHUNK_CHARS", 120)
    monkeypatch.setattr(settings, "TEXT_CHUNK_OVERLAP_CHARS", 0)
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    captured: list[str] = []

    def fake_gen(model, prompt, host=None, **_kwargs):
        captured.append(prompt)
        if "partial summaries" in prompt.lower():
            return "Paragraph style synthesis."
        return "Partial chunk note."

    monkeypatch.setattr(ollama_client, "generate_text", fake_gen)
    long_doc = ("Gregor Samsa woke up to find himself transformed into a giant insect. " * 8).strip()
    out = summarize.summarize_text(
        long_doc,
        Tier.A,
        profile="executive_tldr",
        detail_level="concise",
        format_style="paragraphs",
    )

    assert out == "Paragraph style synthesis."
    combine_calls = [p for p in captured if "partial summaries" in p.lower()]
    assert len(combine_calls) == 1
    assert "Executive Brief" in combine_calls[0]
    assert "Length: High compression" in combine_calls[0]
    assert "STRICT NARRATIVE PROSE ONLY" in combine_calls[0]


def test_explain_profiles_use_distinct_structures():
    text = "Kafka wrote The Metamorphosis about alienation inside a family."
    analogy = build_explain_prompt(text, profile="intuitive_analogies", complexity="beginner")
    steps = build_explain_prompt(text, profile="step_by_step", complexity="intermediate")
    deep = build_explain_prompt(text, profile="technical_deep_dive", complexity="advanced")

    assert "> **Analogy:**" in analogy
    assert "### Step 1:" in steps and "Quick Flow Summary" in steps
    assert "| Term / Concept |" in deep
    assert "Format in Markdown using `##` headings and `-` bullet points" not in steps


def test_run_explain_allows_tier_c_and_blocks_tier_d(monkeypatch):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session
    from app.crud import file as file_crud
    from app.models.enums import FileCategory, FileType, ProcessingStatus
    from app.models.user import User
    from app.services.text_understanding import pipeline

    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    from app.db.base import Base
    Base.metadata.create_all(engine)

    with Session(engine, expire_on_commit=False) as db:
        user = User(name="TierC User", email="tierc@example.com", hashed_password="x", is_verified=True)
        db.add(user)
        db.flush()
        uf = file_crud.create_file_record(
            db,
            user_id=user.id,
            original_filename="notes.txt",
            stored_path="uploads/1/1/original.txt",
            mime_type="text/plain",
            size_bytes=20,
            category=FileCategory.DOCUMENT,
            file_type=FileType.TXT,
        )
        pc = uf.processed_content
        pc.status = ProcessingStatus.EXTRACTED
        pc.extracted_text = "Sample document text for tier C explain."
        db.commit()
        pc_id = pc.id

    class _FakeTier:
        def __init__(self, tier):
            self.tier = tier

    monkeypatch.setattr(pipeline, "get_active_tier", lambda: _FakeTier(Tier.C))
    monkeypatch.setattr(pipeline.explain_service, "explain_text", lambda *a, **k: "Tier C explanation.")
    pipeline.run_explain(engine, pc_id, {"profile": "step_by_step", "complexity": "beginner"})

    with Session(engine) as db:
        pc = file_crud.get_processed_content(db, pc_id)
        assert pc.explanation == "Tier C explanation."
        assert pc.status is ProcessingStatus.EXTRACTED

    monkeypatch.setattr(pipeline, "get_active_tier", lambda: _FakeTier(Tier.D))
    pipeline.run_explain(engine, pc_id, {"profile": "step_by_step", "complexity": "beginner"})

    with Session(engine) as db:
        pc = file_crud.get_processed_content(db, pc_id)
        assert pc.error_message == explain.EXPLAIN_UNAVAILABLE_MESSAGE
