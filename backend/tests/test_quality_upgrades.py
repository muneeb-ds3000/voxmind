"""Tests for v3.23 Multi-Tier Quality & Speed Upgrades across Tiers A, B, C, and D."""

from __future__ import annotations

import json
from unittest.mock import patch

from sqlalchemy import create_engine, text as sql_text
from sqlalchemy.orm import sessionmaker

from app.core.tiers.detection import HardwareSignals
from app.core.tiers.profile import compute_runtime_profile
from app.core.tiers.tier import Tier
from app.services import rag, study_intelligence
from app.services.models import ollama_client
from app.services.text_understanding import explain, prompts, summarize


# --------------------------------------------------------------------------- #
# 1. Diagram AI: JSON Schema, Adaptive 1-Shot & Deterministic Semantic Repair
# --------------------------------------------------------------------------- #
def test_diagram_uses_json_schema_adaptive_few_shot_and_repairs_2b_defects():
    captured_calls: list[dict] = []

    raw_messy_2b = json.dumps(
        {
            "title": "While Loop",
            "diagram_type": "flowchart",
            "nodes": [
                {"id": "f1", "label": "Loop Scope", "shape": "process", "shape_id": "frame", "color": "mint"},
                {"id": "n1", "label": "Start", "shape": "terminal", "shape_id": "oval", "color": "mint"},
                {
                    "id": "n2",
                    "label": "Initialize Counter Variable Before Entering The Primary Execution Cycle: i = 0",
                    "subtitle": "",
                    "shape": "process",
                    "shape_id": "rectangle",
                    "parent_id": "f1",
                    "color": "blue",
                },
                {"id": "n3", "label": "i < 10?", "shape": "decision", "shape_id": "diamond", "parent_id": "f1", "color": "amber"},
                {"id": "n4", "label": "Run Body", "shape": "process", "shape_id": "box", "parent_id": "f1", "color": "blue"},
                {"id": "n5", "label": "Log Metric", "shape": "process", "shape_id": "box", "color": "slate"},
                {"id": "n6", "label": "End", "shape": "terminal", "shape_id": "end", "color": "coral"},
            ],
            "edges": [
                # Edge mistakenly targets frame f1 instead of child n2
                {"source": "n1", "target": "f1", "label": "begin"},
                {"source": "n2", "target": "n3", "label": "check"},
                # Unlabeled decision branches (common 2B defect)
                {"source": "n3", "target": "n4", "label": "True"},
                {"source": "n3", "target": "n6", "label": ""},
                {"source": "n4", "target": "n3", "label": "repeat"},
                # n5 is an accidental orphan node
            ],
        }
    )

    def fake_llm(prompt: str, **kwargs):
        captured_calls.append({"prompt": prompt, "kwargs": kwargs})
        return raw_messy_2b

    with patch("app.services.study_intelligence._call_llm", side_effect=fake_llm):
        res = study_intelligence.generate_structured_diagram(
            "",
            diagram_type="auto",
            custom_prompt="Draw a while loop flowchart",
            direction="TB",
            tier=Tier.C,
        )

    assert len(captured_calls) == 1
    assert isinstance(captured_calls[0]["kwargs"].get("format"), dict)
    assert "EXAMPLE:" in captured_calls[0]["prompt"]
    assert "For Loop Flow" in captured_calls[0]["prompt"]

    assert res["is_fallback"] is False
    nodes_by_id = {n["id"]: n for n in res["flow"]["nodes"]}
    edges = res["flow"]["edges"]

    # Bare hallucinated shape_ids rescued onto canonical registry IDs
    assert nodes_by_id["f1"]["shape_id"] == "core.frame"
    assert nodes_by_id["n1"]["shape_id"] == "flowchart.terminator"
    assert nodes_by_id["n2"]["shape_id"] == "flowchart.process"
    assert nodes_by_id["n3"]["shape_id"] == "flowchart.decision"
    assert nodes_by_id["n6"]["shape_id"] == "flowchart.terminator"

    # Verbose label split cleanly into concise label + subtitle
    assert len(nodes_by_id["n2"]["label"]) <= 52
    assert "i = 0" in nodes_by_id["n2"]["subtitle"]

    # Frame-targeted edge rerouted to child node n2
    begin_edge = next(e for e in edges if e["source"] == "n1")
    assert begin_edge["target"] == "n2"

    # Unlabeled sibling branch on decision diamond auto-filled as "False"
    cond_to_end = next(e for e in edges if e["source"] == "n3" and e["target"] == "n6")
    assert cond_to_end["label"] == "False"

    # Edgeless 2B output is automatically rescued with sequential edges
    edgeless_raw = json.dumps(
        {
            "title": "Simple Steps",
            "diagram_type": "flowchart",
            "nodes": [
                {"id": "a", "label": "Step 1", "shape": "terminal", "color": "mint"},
                {"id": "b", "label": "Step 2", "shape": "process", "color": "blue"},
                {"id": "c", "label": "Step 3", "shape": "terminal", "color": "coral"},
            ],
            "edges": [],
        }
    )
    with patch("app.services.study_intelligence._call_llm", return_value=edgeless_raw):
        rescued = study_intelligence.generate_structured_diagram("", custom_prompt="steps", tier=Tier.C)
    assert len(rescued["flow"]["edges"]) == 2


# --------------------------------------------------------------------------- #
# 2. Study Pack: Stratified Full-Doc Sampling, JSON Schema & Validator
# --------------------------------------------------------------------------- #
def test_stratified_document_sample_covers_head_middle_and_tail():
    sections = [
        f"## Section {i}\n" + (f"Unique concept token_{i} explained clearly in detail. " * 25)
        for i in range(1, 25)
    ]
    long_doc = "\n\n".join(sections)
    assert len(long_doc) > 25000

    sampled = study_intelligence._stratified_document_sample(long_doc, 6000)
    assert len(sampled) <= 6000
    assert "token_1" in sampled
    assert any(f"token_{k}" in sampled for k in range(10, 16))
    assert any(f"token_{k}" in sampled for k in range(21, 25))


def test_study_pack_passes_schema_and_sanitizes_duplicates_and_options():
    captured_kwargs: list[dict] = []
    noisy_2b_pack = json.dumps(
        {
            "flashcards": [
                {"front": "What is Decorator Pattern?", "back": "Wraps objects dynamically.", "tag": "Design"},
                {"front": "What is the Decorator Pattern?", "back": "Duplicate card.", "tag": "Design"},
                {"front": "Already Seen Topic", "back": "Should be filtered by avoid_items.", "tag": "Old"},
                {"front": "Open/Closed Principle", "back": "Open for extension, closed for modification.", "tag": "SOLID"},
                {"front": "", "back": "Empty front should drop", "tag": "Bad"},
            ],
            "quiz": [
                {
                    "question": "Why use decorators over subclassing?",
                    "options": ["Runtime composition", "Runtime composition", "Static linking", "Global state", "Compile macros"],
                    "correct_index": 1,
                    "explanation": "",
                },
                {
                    "question": "Why use decorators over subclassing?",
                    "options": ["A", "B", "C", "D"],
                    "correct_index": 0,
                    "explanation": "Duplicate question.",
                },
            ],
        }
    )

    def fake_llm(prompt: str, **kwargs):
        captured_kwargs.append(kwargs)
        return noisy_2b_pack

    with patch("app.services.study_intelligence._call_llm", side_effect=fake_llm):
        res = study_intelligence.generate_study_pack(
            "Decorator pattern notes across multiple sections.",
            num_cards=5,
            num_quiz=5,
            avoid_items=["Already Seen Topic"],
            tier=Tier.B,
        )

    assert isinstance(captured_kwargs[0].get("format"), dict)
    assert res["is_fallback"] is False
    # Duplicate card, avoid_item card, and empty-front card removed
    fronts = [c["front"] for c in res["flashcards"]]
    assert len(fronts) == 2
    assert "Open/Closed Principle" in fronts
    # Duplicate quiz removed, duplicate option collapsed, correct_index remapped cleanly, explanation backfilled
    assert len(res["quiz"]) == 1
    q0 = res["quiz"][0]
    assert len(q0["options"]) == 4
    assert len({o.lower() for o in q0["options"]}) == 4
    assert q0["options"][q0["correct_index"]] == "Runtime composition"
    assert q0["explanation"]


# --------------------------------------------------------------------------- #
# 3. Summarize & Explain Continuity + Tier D Sectioned MMR Extractive Sumy
# --------------------------------------------------------------------------- #
def test_outline_anchor_and_explain_continuity_tail_injected_on_multichunk(monkeypatch):
    doc = (
        "# Chapter 1: Introduction\n"
        + ("Gregor wakes up transformed into a giant insect in his bedroom. " * 20)
        + "\n\n## Chapter 2: Family Conflict\n"
        + ("His sister Grete feeds him while his father throws apples across the hall. " * 20)
    )
    outline = prompts.build_document_outline_anchor(doc)
    assert "Chapter 1: Introduction" in outline
    assert "Chapter 2: Family Conflict" in outline

    seen_explain_prompts: list[str] = []

    def fake_gen(model: str, prompt: str, **kwargs):
        seen_explain_prompts.append(prompt)
        idx = len(seen_explain_prompts)
        return f"## Part {idx} Explained\nThis explains event number {idx} clearly for beginners."

    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(ollama_client, "generate_text", fake_gen)
    monkeypatch.setattr(
        "app.services.text_understanding.chunker.chunk_text",
        lambda t: [t[: len(t) // 2], t[len(t) // 2 :]],
    )

    out = explain.explain_text(doc, tier=Tier.B, profile="intuitive_analogies", complexity="beginner")
    assert "Part 1 Explained" in out and "Part 2 Explained" in out
    assert len(seen_explain_prompts) == 2
    assert "Document structure overview:" in seen_explain_prompts[0]
    assert "Previously explained" not in seen_explain_prompts[0]
    assert "Previously explained" in seen_explain_prompts[1]
    assert "Part 1 Explained" in seen_explain_prompts[1]


def test_tier_d_sumy_sectioned_mmr_and_profile_formatting():
    doc = (
        "# Network Security Basics\n"
        "Firewalls inspect incoming and outgoing network traffic against strict security rules. "
        "Firewalls inspect incoming and outgoing traffic using strict security rules to block threats. "
        "Encryption protects sensitive payloads from eavesdropping over public links. "
        "Administrators must rotate TLS certificates before expiration to avoid outages.\n\n"
        "## Incident Response\n"
        "Teams should isolate compromised hosts immediately after detecting anomalous lateral movement. "
        "Preserving immutable audit logs ensures root-cause forensics remain reliable. "
        "Post-incident reviews turn failure lessons into permanent automated guardrails."
    )

    tldr = summarize.run_sumy(doc, profile="executive_tldr", detail_level="concise", format_style="bullets")
    assert tldr.startswith("**Bottom Line:**")
    assert "## Key Findings" in tldr

    checklist = summarize.run_sumy(doc, profile="action_takeaways", detail_level="balanced", format_style="bullets")
    assert "## Network Security Basics" in checklist
    assert "## Incident Response" in checklist
    assert "- [ ] " in checklist

    qa = summarize.run_sumy(doc, profile="qa_concepts", detail_level="balanced", format_style="hybrid")
    assert "### Q:" in qa and "**A:**" in qa

    bullets = summarize.run_sumy(doc, profile="structured_clean", detail_level="detailed", format_style="bullets")
    assert "## Network Security Basics" in bullets
    assert "## Incident Response" in bullets
    assert "\n- " in bullets
    # MMR deduplication drops the near-duplicate second firewall sentence
    assert bullets.lower().count("firewalls inspect incoming") == 1


# --------------------------------------------------------------------------- #
# 4. Hybrid Porter FTS5 RAG, Auto-Upgrade, Reranker & Focused CPU Budget
# --------------------------------------------------------------------------- #
def test_rag_upgrades_legacy_fts5_to_porter_and_matches_inflected_stems():
    engine = create_engine("sqlite:///:memory:", future=True)
    SessionLocal = sessionmaker(bind=engine)
    db = SessionLocal()
    try:
        # Simulate an older v3.17-v3.22 database with non-porter unicode61 FTS5 table.
        db.execute(
            sql_text(
                """
                CREATE VIRTUAL TABLE document_chunks_fts USING fts5(
                    file_id UNINDEXED,
                    user_id UNINDEXED,
                    chunk_index UNINDEXED,
                    page_hint UNINDEXED,
                    heading,
                    content,
                    tokenize = 'unicode61 remove_diacritics 2'
                )
                """
            )
        )
        db.commit()

        assert rag.ensure_fts_table(db) is True
        ddl = db.execute(
            sql_text("SELECT sql FROM sqlite_master WHERE type='table' AND name='document_chunks_fts'")
        ).scalar()
        assert "porter" in str(ddl).lower()

        # Long document where the answer sits deep in the middle with inflected wording ("wrapped", "extends")
        filler = "\n\n".join(
            f"## Background Chapter {i}\n" + ("Unrelated historical software notes and dates. " * 22)
            for i in range(1, 14)
        )
        target = (
            "\n\n## Dynamic Wrapper Mechanism\n"
            "A ConcreteDecorator wrapped the base component and dynamically extends its runtime behavior "
            "without altering the original subclass hierarchy.\n\n"
            "Multiple stacked wrappers delegate work cleanly from outer layers to the core object.\n\n"
        )
        doc_text = filler + target + filler

        ctx, used_rag, n_chunks = rag.retrieve_chunks_for_document(
            db,
            file_id=77,
            user_id=1,
            doc_text=doc_text,
            question="How does wrapping extend behaviors dynamically?",
            max_chars=4000,
        )
        assert used_rag is True
        assert n_chunks >= 1
        assert "ConcreteDecorator" in ctx
        assert "Dynamic Wrapper Mechanism" in ctx
    finally:
        db.close()
        engine.dispose()


def test_focused_qa_budget_trims_tier_b_cpu_and_tier_c_while_preserving_tier_a():
    gpu_sig = HardwareSignals(
        ram_bytes=16 * 1024**3,
        vram_bytes=16 * 1024**3,
        usable_gpu=True,
        cpu_cores_physical=6,
        has_avx2=True,
    )
    laptop_sig = HardwareSignals(
        ram_bytes=16 * 1024**3,
        vram_bytes=0,
        usable_gpu=False,
        cpu_cores_physical=4,
        has_avx2=True,
    )
    prof_a = compute_runtime_profile(gpu_sig, Tier.A)
    prof_b_cpu = compute_runtime_profile(laptop_sig, Tier.B)
    prof_c_cpu = compute_runtime_profile(laptop_sig, Tier.C)

    assert study_intelligence._focused_qa_budget(prof_a, Tier.A) <= 12000
    assert study_intelligence._focused_qa_budget(prof_a, Tier.A, is_collection=True) <= 14000
    assert study_intelligence._focused_qa_budget(prof_b_cpu, Tier.B) <= 7500
    assert study_intelligence._focused_qa_budget(prof_c_cpu, Tier.C) <= 6000
