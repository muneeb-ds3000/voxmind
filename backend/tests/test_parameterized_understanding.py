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
