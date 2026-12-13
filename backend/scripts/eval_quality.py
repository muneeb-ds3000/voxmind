"""Offline multi-tier AI quality & latency evaluation harness for VoxMind.

Measures quality and speed across Tiers A (12B), B (4B), C (2B), and D (sumy)
on real test documents (Decorator Design Pattern & The Metamorphosis) plus
structured Diagram, Study Pack, and Hybrid RAG probes.

Usage:
    # Fast deterministic offline checks (Tier D sumy, Hybrid RAG, Diagram/Study repair):
    backend\\.venv\\Scripts\\python.exe backend\\scripts\\eval_quality.py --offline-only

    # Include live local Ollama benchmarks for installed tiers (e.g. A, B, C):
    backend\\.venv\\Scripts\\python.exe backend\\scripts\\eval_quality.py --tiers A,B,C,D
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.core.tiers.tier import Tier  # noqa: E402
from app.services import rag, study_intelligence  # noqa: E402
from app.services.extraction.extractors import pdf as pdf_extractor  # noqa: E402
from app.services.models import ollama_client, registry  # noqa: E402
from app.services.text_understanding import summarize  # noqa: E402

DEFAULT_TEST_DOCS_DIR = Path(r"E:\TECHROBO\FYP\Test Documents")

SYNTHETIC_DECORATOR_DOC = """# Decorator Design Pattern

## Intent
The Decorator pattern attaches additional responsibilities to an object dynamically.
Decorators provide a flexible alternative to subclassing for extending functionality.
Wrapping objects inside decorator layers lets behavior compose at runtime without modifying existing classes.

## Core Components
- Component defines the common interface for wrappers and wrapped objects.
- ConcreteComponent implements the base default behavior.
- BaseDecorator holds a reference to a wrapped Component object and delegates calls.
- ConcreteDecorators override methods to add extra behavior before or after delegation.

## Key Features & Trade-offs
Decorators support the Single Responsibility Principle and Open/Closed Principle.
Multiple wrappers can stack dynamically, such as encryption combined with compression streams.
However, removing a specific wrapper from the middle of a stack is awkward, and initial setup code can look nested.
"""

SYNTHETIC_KAFKA_DOC = """# The Metamorphosis

## Chapter 1
One morning Gregor Samsa wakes in his own bed transformed into a monstrous vermin.
His sister Grete Samsa brings him food while his father forces him back into his room.
The chief clerk from his firm arrives demanding why Gregor missed the early train.

## Chapter 2
Grete takes charge of caring for Gregor and removes furniture from his room so he can crawl freely.
When Gregor clings to a framed picture, his mother faints and his father pelts him with apples, lodging one in his back.

## Chapter 3
The family takes in three lodgers to pay their debts.
Grete plays the violin in the living room; Gregor crawls out enchanted by the music, frightening the lodgers.
Exhausted and rejected by his family, Gregor dies quietly before dawn, and the Samsas take a tram into the countryside.
"""


def _load_documents(docs_dir: Path) -> dict[str, str]:
    docs: dict[str, str] = {}
    targets = {
        "decorator": "Decorator Design Pattern.pdf",
        "kafka": "the-metamorphosis-franz-kafka.pdf",
    }
    for key, fname in targets.items():
        fpath = docs_dir / fname
        if fpath.is_file():
            try:
                res = pdf_extractor.extract(fpath)
                text = (res.text or "").strip()
                if len(text) > 500:
                    docs[key] = text
                    continue
            except Exception as exc:
                print(f"[warn] Could not extract {fpath}: {exc}")
        docs[key] = SYNTHETIC_DECORATOR_DOC if key == "decorator" else SYNTHETIC_KAFKA_DOC
    return docs


def eval_tier_d_extractive(docs: dict[str, str]) -> dict[str, Any]:
    results: dict[str, Any] = {}
    for name, text in docs.items():
        for profile, detail, fmt in (
            ("structured_clean", "balanced", "hybrid"),
            ("executive_tldr", "concise", "bullets"),
            ("action_takeaways", "balanced", "bullets"),
            ("qa_concepts", "balanced", "hybrid"),
        ):
            t0 = time.perf_counter()
            out = summarize.run_sumy(
                text,
                profile=profile,
                detail_level=detail,
                format_style=fmt,
            )
            ms = round((time.perf_counter() - t0) * 1000.0, 1)
            has_structure = (
                ("**Bottom Line:**" in out)
                if profile == "executive_tldr"
                else ("- [ ]" in out)
                if profile == "action_takeaways"
                else ("### Q:" in out and "**A:**" in out)
                if profile == "qa_concepts"
                else ("## " in out or "- " in out)
            )
            results[f"{name}:{profile}"] = {
                "wall_ms": ms,
                "words": len(out.split()),
                "has_expected_structure": has_structure,
            }
    return results


def eval_hybrid_rag(docs: dict[str, str]) -> dict[str, Any]:
    engine = create_engine("sqlite:///:memory:", future=True)
    SessionLocal = sessionmaker(bind=engine)
    db = SessionLocal()
    try:
        rag.ensure_fts_table(db)
        probes = [
            (
                "decorator",
                1,
                "How does wrapping extend behaviors dynamically without subclassing?",
                ("decorator", "wrap", "component"),
            ),
            (
                "kafka",
                2,
                "Who plays the violin and what happens with the apples thrown by the father?",
                ("violin", "apple", "sister"),
            ),
        ]
        report: dict[str, Any] = {}
        for key, fid, question, expected_terms in probes:
            text = docs[key]
            t_idx = time.perf_counter()
            n_chunks = rag.index_document(db, file_id=fid, user_id=1, text=text, commit=True)
            idx_ms = round((time.perf_counter() - t_idx) * 1000.0, 1)

            t_q = time.perf_counter()
            ctx, used_rag, picked = rag.retrieve_chunks_for_document(
                db,
                file_id=fid,
                user_id=1,
                doc_text=text,
                question=question,
                max_chars=6500,
            )
            q_ms = round((time.perf_counter() - t_q) * 1000.0, 1)
            low_ctx = ctx.lower()
            hits = [term for term in expected_terms if term in low_ctx]
            report[key] = {
                "indexed_chunks": n_chunks,
                "index_ms": idx_ms,
                "query_ms": q_ms,
                "rag_used": used_rag,
                "chunks_selected": picked,
                "context_chars": len(ctx),
                "term_recall": round(len(hits) / len(expected_terms), 2),
                "matched_terms": hits,
            }
        return report
    finally:
        db.close()
        engine.dispose()


def _score_diagram_graph(result: dict[str, Any]) -> dict[str, Any]:
    flow = result.get("flow") or {}
    nodes = flow.get("nodes") or []
    edges = flow.get("edges") or []
    frame_ids = {n["id"] for n in nodes if n.get("shape_id") == "core.frame"}
    non_frames = [n for n in nodes if n["id"] not in frame_ids]
    connected: set[str] = set()
    for e in edges:
        connected.add(e["source"])
        connected.add(e["target"])
    orphans = [n["id"] for n in non_frames if n["id"] not in connected and n.get("shape") != "note"]
    decisions = [n["id"] for n in non_frames if n.get("shape") == "decision"]
    unlabeled_decision_edges = 0
    for did in decisions:
        outs = [e for e in edges if e["source"] == did]
        unlabeled_decision_edges += sum(1 for e in outs if not (e.get("label") or "").strip())
    max_label_len = max((len(n.get("label") or "") for n in nodes), default=0)
    return {
        "is_fallback": bool(result.get("is_fallback")),
        "nodes": len(nodes),
        "edges": len(edges),
        "orphan_count": len(orphans),
        "unlabeled_decision_edges": unlabeled_decision_edges,
        "max_label_len": max_label_len,
    }


def eval_live_tier(tier: Tier, docs: dict[str, str]) -> dict[str, Any]:
    spec = registry.resolve(tier, registry.Task.EXPLAIN)
    if not spec.model:
        return {"skipped": "No LLM configured for tier"}
    installed = set(ollama_client.list_models())
    if spec.model not in installed:
        return {"skipped": f"Model {spec.model} not pulled locally"}

    out: dict[str, Any] = {"model": spec.model}

    # 1. Diagram: While/For loop flowchart
    t0 = time.perf_counter()
    diag = study_intelligence.generate_structured_diagram(
        "",
        diagram_type="auto",
        custom_prompt="Draw a flowchart of a while loop concept",
        direction="TB",
        tier=tier,
    )
    out["diagram_loop"] = {
        "wall_ms": round((time.perf_counter() - t0) * 1000.0, 1),
        **_score_diagram_graph(diag),
    }

    # 2. Study Pack on Decorator doc
    t0 = time.perf_counter()
    pack = study_intelligence.generate_study_pack(
        docs["decorator"],
        num_cards=4,
        num_quiz=4,
        tier=tier,
    )
    cards = pack.get("flashcards") or []
    quiz = pack.get("quiz") or []
    valid_4opt = sum(1 for q in quiz if len(q.get("options") or []) == 4)
    out["study_pack"] = {
        "wall_ms": round((time.perf_counter() - t0) * 1000.0, 1),
        "is_fallback": bool(pack.get("is_fallback")),
        "cards": len(cards),
        "quiz": len(quiz),
        "valid_4opt_quiz": valid_4opt,
    }

    # 3. Grounded Q&A on Kafka doc (using focused hybrid RAG)
    t0 = time.perf_counter()
    qa = study_intelligence.answer_document_question(
        docs["kafka"],
        "Name two characters from the novel and explain what happens with the apple.",
        tier=tier,
    )
    ans = (qa.get("answer") or "").lower()
    out["rag_qa"] = {
        "wall_ms": round((time.perf_counter() - t0) * 1000.0, 1),
        "answer_chars": len(qa.get("answer") or ""),
        "citations": len(qa.get("citations") or []),
        "mentions_gregor_and_apple": ("gregor" in ans and "apple" in ans),
    }

    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="VoxMind multi-tier AI quality & speed evaluator")
    parser.add_argument("--docs-dir", type=Path, default=DEFAULT_TEST_DOCS_DIR)
    parser.add_argument("--offline-only", action="store_true", help="Skip live Ollama calls")
    parser.add_argument("--tiers", default="A,B,C,D", help="Comma-separated tiers to evaluate")
    args = parser.parse_args()

    docs = _load_documents(args.docs_dir)
    selected = {t.strip().upper() for t in args.tiers.split(",") if t.strip()}
    report: dict[str, Any] = {
        "docs_loaded": {k: len(v) for k, v in docs.items()},
        "hybrid_rag_offline": eval_hybrid_rag(docs),
    }
    if "D" in selected:
        report["tier_D_extractive"] = eval_tier_d_extractive(docs)

    if not args.offline_only and ollama_client.is_server_reachable():
        tier_map = {"A": Tier.A, "B": Tier.B, "C": Tier.C}
        for key in ("A", "B", "C"):
            if key in selected:
                report[f"tier_{key}_live"] = eval_live_tier(tier_map[key], docs)
    elif not args.offline_only:
        report["live_ollama"] = "skipped (local Ollama server not reachable)"

    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
