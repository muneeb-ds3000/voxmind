"""Study intelligence and conversational understanding services (VoxMind §12.26).

Provides:
- In-document grounded conversational Q&A ("Ask Document") with slide/section citations
- Interactive flashcards & retention quiz generation (JSON structured output)
- Multi-speaker "Podcast Mode" study dialogue generation (Alex & Jordan)
- Dynamic Mermaid.js concept map & flowchart generation
"""

from __future__ import annotations

import base64
import binascii
import json
import logging
import re
import tempfile
import time
from pathlib import Path
from typing import Any

from app.core.perf import record_perf
from app.core.tiers import Tier, get_active_profile, has_llm
from app.services import rag
from app.services.models import ollama_client, registry
from app.services.models.registry import Engine, Task

logger = logging.getLogger(__name__)

# Fallback study pack when LLM output is unavailable or malformed
DEFAULT_FALLBACK_CARDS = [
    {
        "front": "What is the primary topic of this document?",
        "back": "Review the summary and full text for the main objectives and key findings.",
        "tag": "Overview",
    },
    {
        "front": "Key Definitions & Vocabulary",
        "back": "Refer to the core terminology highlighted throughout the sections.",
        "tag": "Terminology",
    },
]

DEFAULT_FALLBACK_QUIZ = [
    {
        "question": "What is the primary focus of this document?",
        "options": [
            "Comprehensive domain overview and key concepts",
            "Unrelated historical records",
            "Purely fictional anecdotes",
            "General marketing flyer",
        ],
        "correct_index": 0,
        "explanation": "The document provides focused technical or conceptual material across its sections.",
    }
]


STUDY_AI_UNAVAILABLE_MESSAGE = (
    "Interactive Study AI tools require Tier A, B, or C hardware with a local LLM."
)


class StudyAINotAvailableError(RuntimeError):
    """Raised when an interactive Study AI workflow is invoked on Tier D / BELOW_MIN."""


def study_ai_available(tier: Tier | Any) -> bool:
    """True on hardware tiers capable of running local interactive Study AI."""
    tier_enum = getattr(tier, "tier", tier) or Tier.D
    return has_llm(tier_enum)


def _call_llm(
    prompt: str,
    tier: Tier | Any = Tier.A,
    temperature: float = 0.3,
    think: bool = False,
    format: str | dict[str, Any] | None = None,
    num_predict: int | None = None,
) -> str:
    """Internal helper to call the local Ollama understanding model safely."""
    tier_enum = getattr(tier, "tier", tier) or Tier.A
    if not study_ai_available(tier_enum):
        raise StudyAINotAvailableError(STUDY_AI_UNAVAILABLE_MESSAGE)

    try:
        spec = registry.resolve(tier_enum, Task.EXPLAIN)
        model = spec.model
        if not model or spec.engine is not Engine.OLLAMA:
            spec = registry.resolve(tier_enum, Task.SUMMARIZE)
            model = spec.model

        if not model or spec.engine is not Engine.OLLAMA:
            logger.warning("No suitable Ollama model resolved for tier %s", tier_enum)
            return ""

        ollama_client.require_ready(model)
        prof_kwargs = ollama_client.profile_kwargs_for(tier_enum)
        ctx = prof_kwargs.get(
            "num_ctx",
            ollama_client.recommended_num_ctx(model, len(prompt), tier=tier_enum),
        )
        fm_tier = registry.active_fast_mode_tier()
        if fm_tier == "C":
            ctx = min(int(ctx), 8192)
        elif fm_tier == "B":
            ctx = min(int(ctx), 16384)
        kwargs: dict[str, Any] = {
            "temperature": temperature,
            "think": think,
            "num_ctx": ctx,
            "keep_alive": prof_kwargs.get("keep_alive"),
            "num_thread": prof_kwargs.get("num_thread"),
        }
        if format is not None:
            kwargs["format"] = format
        if num_predict is not None:
            kwargs["num_predict"] = num_predict
        return ollama_client.generate_text(model, prompt, **kwargs).strip()
    except StudyAINotAvailableError:
        raise
    except Exception as exc:
        logger.warning("Local LLM call failed in study_intelligence: %s", exc)
        return ""


def _focused_qa_budget(prof: Any, tier_enum: Tier, *, is_collection: bool = False) -> int:
    """Keep Q&A context tightly focused on top reranked RAG chunks across all tiers.

    Prevents Tier A / Tier B GPU from stuffing 30+ tail chunks (~7.5K prompt tokens)
    on single-question turns, cutting prefill latency ~2.5-3x while sharpening precision.
    """
    if is_collection:
        base = (
            prof.collection_chat_chars
            if getattr(prof, "collection_chat_chars", 0) > 0
            else (28000 if tier_enum == Tier.A else 14000)
        )
        fm_tier = registry.active_fast_mode_tier()
        if tier_enum == Tier.C or fm_tier == "C":
            return min(base, 7200)
        if tier_enum == Tier.B and getattr(prof, "gpu_offload", "none") == "none":
            return min(base, 8500)
        if tier_enum == Tier.B or fm_tier == "B":
            return min(base, 11000)
        return min(base, 14000)

    base = (
        prof.anchor_chars
        if getattr(prof, "anchor_chars", 0) > 0
        else (36000 if tier_enum == Tier.A else 20000)
    )
    fm_tier = registry.active_fast_mode_tier()
    if tier_enum == Tier.C or fm_tier == "C":
        return min(base, 6000)
    if tier_enum == Tier.B and getattr(prof, "gpu_offload", "none") == "none":
        return min(base, 7500)
    if tier_enum == Tier.B or fm_tier == "B":
        return min(base, 9500)
    return min(base, 12000)


def answer_document_question(
    doc_text: str,
    question: str,
    history: list[dict[str, str]] | None = None,
    tier: Tier = Tier.A,
    *,
    db: Any = None,
    file_id: int | None = None,
    user_id: int | None = None,
    page_count: int | None = None,
) -> dict[str, Any]:
    """Answer a user question grounded strictly in document text with citations."""
    if not doc_text or not doc_text.strip():
        return {
            "answer": "This document contains no readable text to answer from.",
            "citations": [],
        }

    # Scale document budget by active adaptive RuntimeProfile, using hybrid Porter RAG for long docs.
    tier_enum = getattr(tier, "tier", tier) or Tier.A
    prof = get_active_profile(tier_enum)
    max_chars = _focused_qa_budget(prof, tier_enum, is_collection=False)
    context_text, rag_used, rag_chunks = rag.retrieve_chunks_for_document(
        db,
        file_id=file_id,
        user_id=user_id,
        doc_text=doc_text,
        question=question,
        max_chars=max_chars,
        page_count=page_count,
    )

    conversation_context = ""
    if history:
        turns = []
        for turn in history[-4:]:  # Keep last 4 turns for context
            role = turn.get("role", "user").capitalize()
            content = turn.get("content", "").strip()
            turns.append(f"{role}: {content}")
        conversation_context = "\nRecent Conversation:\n" + "\n".join(turns) + "\n"

    prompt = f"""You are VoxMind Assistant, an intelligent, grounded document companion.
Answer the user's question using ONLY the provided document context below.
If the answer is found in the text, provide a concise, direct, helpful response.
Include specific citations to section headers, pages, or slides where information was found (e.g. "[Slide 4]", "[~Page 12]", or "[Heading: Title]").
If the answer is not mentioned in the context excerpts, politely state that the document does not contain that information.

DOCUMENT CONTEXT:
\"\"\"
{context_text}
\"\"\"
{conversation_context}
USER QUESTION: {question}

RESPONSE:"""

    t0 = time.perf_counter()
    response = _call_llm(prompt, tier=tier)
    record_perf(
        "chat",
        tier=getattr(tier, "value", str(tier)),
        chars=len(prompt),
        rag_used=rag_used,
        rag_chunks=rag_chunks,
        wall_ms=round((time.perf_counter() - t0) * 1000.0, 1),
    )
    answer = (response or "").strip()

    if not answer:
        answer = "I could not find an answer to that question within the document text."

    # Extract bracketed citations like [Slide 3], [~Page 12], or [Section X]
    citations = re.findall(
        r"\[(Slide \d+|~?Page \d+|Heading:\s*[^\]]+|Section:?\s*[^\]]+)\]",
        answer,
    )
    unique_citations = list(dict.fromkeys(citations))

    return {
        "answer": answer,
        "citations": unique_citations,
    }


_TOKEN_JACCARD_RE = re.compile(r"[a-z0-9]+")

STUDY_PACK_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "flashcards": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "front": {"type": "string"},
                    "back": {"type": "string"},
                    "tag": {"type": "string"},
                },
                "required": ["front", "back", "tag"],
            },
        },
        "quiz": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "question": {"type": "string"},
                    "options": {
                        "type": "array",
                        "items": {"type": "string"},
                        "minItems": 4,
                        "maxItems": 4,
                    },
                    "correct_index": {"type": "integer", "minimum": 0, "maximum": 3},
                    "explanation": {"type": "string"},
                },
                "required": ["question", "options", "correct_index", "explanation"],
            },
        },
    },
    "required": ["flashcards", "quiz"],
}


def _stratified_document_sample(doc_text: str, max_chars: int) -> str:
    """Sample evenly across start, middle, and end of long documents within ``max_chars``.

    Avoids head-truncation bias on Tier B/C devices (where budgets are 6k-12k chars)
    with zero extra LLM calls and <2ms runtime.
    """
    text = (doc_text or "").strip()
    if len(text) <= max_chars or max_chars < 600:
        return text[:max_chars]

    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    if len(paragraphs) <= 4:
        return text[:max_chars]

    # Track the active Markdown heading for every paragraph so middle/tail slices keep context.
    annotated: list[tuple[str, str]] = []
    cur_heading = ""
    for para in paragraphs:
        first_line = para.splitlines()[0].strip()
        if first_line.startswith("#"):
            cur_heading = first_line[:140]
        annotated.append((cur_heading, para))

    bands = 4 if max_chars >= 5000 else 3
    separator = "\n\n[...]\n\n"
    usable_budget = max(400, max_chars - len(separator) * (bands - 1))
    per_band = usable_budget // bands
    n_paras = len(annotated)

    # Anchor band 0 at start, last band near end, intermediate bands evenly distributed.
    band_starts = [0]
    for b in range(1, bands - 1):
        band_starts.append(int((n_paras * b) / bands))
    # Start the tail band far enough back from the end to fill ~per_band chars cleanly.
    tail_idx = n_paras - 1
    tail_acc = 0
    while tail_idx > band_starts[-1] + 1 and tail_acc + len(annotated[tail_idx][1]) < per_band:
        tail_acc += len(annotated[tail_idx][1]) + 2
        tail_idx -= 1
    band_starts.append(tail_idx)

    slices: list[str] = []
    used_indices: set[int] = set()
    for b_idx, start_i in enumerate(band_starts):
        buf: list[str] = []
        buf_len = 0
        heading = annotated[start_i][0]
        if b_idx > 0 and heading and not annotated[start_i][1].startswith("#"):
            buf.append(heading)
            buf_len += len(heading) + 2
        i = start_i
        while i < n_paras and buf_len < per_band:
            if i in used_indices:
                i += 1
                continue
            para = annotated[i][1]
            remaining = per_band - buf_len
            if len(para) <= remaining:
                buf.append(para)
                buf_len += len(para) + 2
                used_indices.add(i)
            elif not buf or buf_len < per_band // 3:
                cut = para.rfind(" ", 0, max(1, remaining))
                piece = para[: cut if cut > remaining // 2 else remaining].strip()
                if piece:
                    buf.append(piece)
                    buf_len += len(piece) + 2
                    used_indices.add(i)
                break
            else:
                break
            i += 1
        if buf:
            slices.append("\n\n".join(buf))

    sampled = separator.join(slices)
    return sampled[:max_chars] if len(sampled) > max_chars else sampled


def _token_jaccard(a: str, b: str) -> float:
    ta = {t for t in _TOKEN_JACCARD_RE.findall((a or "").lower()) if len(t) >= 3}
    tb = {t for t in _TOKEN_JACCARD_RE.findall((b or "").lower()) if len(t) >= 3}
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / max(1, len(ta | tb))


def _sanitize_study_pack(
    parsed_data: dict[str, Any],
    *,
    num_cards: int,
    num_quiz: int,
    avoid_items: list[str] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Validate, clean, and deduplicate flashcards and quiz items (<2ms)."""
    avoid_list = [str(x).strip() for x in (avoid_items or []) if str(x).strip()]

    raw_cards = parsed_data.get("flashcards")
    clean_cards: list[dict[str, Any]] = []
    seen_card_fronts: list[str] = []
    if isinstance(raw_cards, list):
        for entry in raw_cards:
            if not isinstance(entry, dict):
                continue
            front = " ".join(str(entry.get("front") or "").split())[:220]
            back = " ".join(str(entry.get("back") or "").split())[:500]
            tag = " ".join(str(entry.get("tag") or "Key Concept").split())[:48] or "Key Concept"
            if len(front) < 2 or len(back) < 2:
                continue
            if any(_token_jaccard(front, prev) >= 0.72 for prev in seen_card_fronts):
                continue
            if avoid_list and any(_token_jaccard(front, av) >= 0.72 for av in avoid_list):
                continue
            seen_card_fronts.append(front)
            clean_cards.append({"front": front, "back": back, "tag": tag})
            if len(clean_cards) >= num_cards:
                break

    raw_quiz = parsed_data.get("quiz")
    clean_quiz: list[dict[str, Any]] = []
    seen_questions: list[str] = []
    if isinstance(raw_quiz, list):
        for entry in raw_quiz:
            if not isinstance(entry, dict):
                continue
            question = " ".join(str(entry.get("question") or "").split())[:300]
            raw_opts = entry.get("options")
            if len(question) < 4 or not isinstance(raw_opts, list):
                continue
            if any(_token_jaccard(question, prev) >= 0.72 for prev in seen_questions):
                continue
            if avoid_list and any(_token_jaccard(question, av) >= 0.72 for av in avoid_list):
                continue

            try:
                raw_correct = int(entry.get("correct_index", 0))
            except (TypeError, ValueError):
                raw_correct = 0

            # Deduplicate options while tracking the correct answer index faithfully.
            dedup_opts: list[str] = []
            seen_opt_norm: set[str] = set()
            mapped_correct: int | None = None
            for opt_i, opt_val in enumerate(raw_opts):
                opt_text = " ".join(str(opt_val or "").split())[:220]
                if not opt_text:
                    continue
                opt_norm = opt_text.lower()
                if opt_norm in seen_opt_norm:
                    if opt_i == raw_correct and mapped_correct is None:
                        for existing_i, existing in enumerate(dedup_opts):
                            if existing.lower() == opt_norm:
                                mapped_correct = existing_i
                                break
                    continue
                seen_opt_norm.add(opt_norm)
                if opt_i == raw_correct:
                    mapped_correct = len(dedup_opts)
                dedup_opts.append(opt_text)
                if len(dedup_opts) >= 4:
                    break

            if len(dedup_opts) < 2:
                continue
            correct_idx = (
                mapped_correct
                if mapped_correct is not None and 0 <= mapped_correct < len(dedup_opts)
                else 0
            )
            explanation = " ".join(str(entry.get("explanation") or "").split())[:400]
            if not explanation:
                explanation = f"Grounded in the document: {dedup_opts[correct_idx]}."

            seen_questions.append(question)
            clean_quiz.append(
                {
                    "question": question,
                    "options": dedup_opts,
                    "correct_index": correct_idx,
                    "explanation": explanation,
                }
            )
            if len(clean_quiz) >= num_quiz:
                break

    return clean_cards, clean_quiz


def generate_study_pack(
    doc_text: str,
    num_cards: int = 5,
    num_quiz: int = 5,
    avoid_items: list[str] | None = None,
    tier: Tier = Tier.A,
) -> dict[str, Any]:
    """Generate structured study flashcards and a self-test quiz with novelty guarantees."""
    if not doc_text or not doc_text.strip():
        return {
            "flashcards": DEFAULT_FALLBACK_CARDS[:num_cards],
            "quiz": DEFAULT_FALLBACK_QUIZ[:num_quiz],
            "is_fallback": True,
        }

    prof = get_active_profile(tier)
    max_chars = prof.study_pack_chars if prof.study_pack_chars > 0 else (32000 if tier == Tier.A else 16000)
    sampled_text = _stratified_document_sample(doc_text, max_chars)

    avoid_instruction = ""
    if avoid_items and len(avoid_items) > 0:
        formatted = "\n".join(f"- {item}" for item in avoid_items[-15:])
        avoid_instruction = f"""
VARIETY / NON-REPETITION MANDATE:
The learner has already reviewed the following concepts/questions. You MUST NOT repeat or rephrase them.
Explore DIFFERENT aspects, components, diagrams, edge cases, implementation details, or pros/cons:
{formatted}
"""

    prompt = f"""You are an educational AI assistant. Analyze the document excerpts below (sampled across the whole document) and generate a high-yield Study Pack in VALID JSON format.

The JSON MUST have this EXACT structure:
{{
  "flashcards": [
    {{"front": "Specific Question or Key Term", "back": "Clear, concise definition or answer grounded in text", "tag": "Topic Tag"}}
  ],
  "quiz": [
    {{
      "question": "Multiple choice question testing key takeaway?",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correct_index": 0,
      "explanation": "Why the correct option is right according to the text."
    }}
  ]
}}

REQUIREMENTS:
1. Generate EXACTLY {num_cards} distinct flashcards and EXACTLY {num_quiz} distinct quiz questions covering different sections of the document.
2. Each quiz question MUST have 4 distinct, plausible options (no "All of the above" filler, no duplicate options). Ensure correct_index matches the right option (0 to 3).
3. Ground every fact strictly in the document content below.
4. Return ONLY the raw JSON object with no markdown fences or extra text.
{avoid_instruction}
DOCUMENT CONTENT:
\"\"\"
{sampled_text}
\"\"\"
JSON:"""

    t0 = time.perf_counter()
    temp = 0.6 if avoid_items else 0.3
    # Structured GBNF JSON output does not benefit from hidden chain-of-thought
    # tokens (which burned ~1,800 extra tokens / +28s on Gemma 4 12B).
    study_predict = min(2048, max(950, (int(num_cards) + int(num_quiz)) * 165))
    try:
        raw_response = _call_llm(
            prompt,
            tier=tier,
            temperature=temp,
            think=False,
            format=STUDY_PACK_JSON_SCHEMA,
            num_predict=study_predict,
        )
    except TypeError:
        raw_response = _call_llm(prompt, tier=tier, temperature=temp, think=False)
    record_perf(
        "study_pack",
        tier=getattr(tier, "value", str(tier)),
        chars=len(prompt),
        wall_ms=round((time.perf_counter() - t0) * 1000.0, 1),
    )
    cleaned = (raw_response or "").strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
    cleaned = re.sub(r"\s*```$", "", cleaned)

    parsed_data: dict[str, Any] | None = None
    try:
        parsed_data = json.loads(cleaned)
    except Exception:
        # Extract the outermost JSON object if the model wrapped it in commentary.
        match = re.search(r"\{[\s\S]*\}", cleaned)
        if match:
            try:
                parsed_data = json.loads(match.group(0))
            except Exception as exc:
                logger.warning("Failed to parse JSON study pack from LLM: %s", exc)

    if isinstance(parsed_data, dict):
        flashcards, quiz = _sanitize_study_pack(
            parsed_data,
            num_cards=num_cards,
            num_quiz=num_quiz,
            avoid_items=avoid_items,
        )
        if flashcards and quiz:
            return {
                "flashcards": flashcards,
                "quiz": quiz,
                "is_fallback": False,
            }

    return {
        "flashcards": DEFAULT_FALLBACK_CARDS[:num_cards],
        "quiz": DEFAULT_FALLBACK_QUIZ[:num_quiz],
        "is_fallback": True,
    }


VOICE_DUOS = {
    "bella_michael": {
        "Alex": "af_bella",
        "Jordan": "am_michael",
        "name": "Alex & Jordan",
        "desc": "Bella & Michael (Dynamic Co-ed Duo)",
    },
    "heart_adam": {
        "Alex": "af_heart",
        "Jordan": "am_adam",
        "name": "Emma & David",
        "desc": "Heart & Adam (Warm & Articulate)",
    },
    "nicole_sky": {
        "Alex": "af_nicole",
        "Jordan": "af_sky",
        "name": "Nicole & Sky",
        "desc": "Two Female Co-hosts",
    },
    "adam_michael": {
        "Alex": "am_adam",
        "Jordan": "am_michael",
        "name": "Adam & Michael",
        "desc": "Two Male Co-hosts",
    },
}


def extract_document_headings(doc_text: str) -> list[str]:
    """Extract distinct section headings and main topics from the document text."""
    if not doc_text:
        return []
    headings: list[str] = []
    seen: set[str] = set()

    for line in doc_text.splitlines():
        line = line.strip()
        if not line:
            continue
        # Markdown headings (# Heading, ## Heading, ### Heading)
        m = re.match(r"^#{1,4}\s+(.+)$", line)
        if m:
            title = m.group(1).strip()
            title = re.sub(r"[*_`]", "", title).strip()
            if len(title) >= 3 and title.lower() not in seen:
                seen.add(title.lower())
                headings.append(title)
            continue

        # Numbered headings (e.g. Chapter 9, 9.1 Software Evolution)
        m_num = re.match(r"^(?:Chapter\s+\d+|[0-9]+(?:\.[0-9]+)*)\s*[:.-]\s*(.+)$", line, re.IGNORECASE)
        if m_num:
            title = line.strip()
            title = re.sub(r"[*_`]", "", title).strip()
            if len(title) >= 3 and title.lower() not in seen:
                seen.add(title.lower())
                headings.append(title)

    if not headings:
        # Fallback: find lines that look like short titles (< 60 chars)
        for line in doc_text.splitlines():
            line = line.strip()
            if 3 <= len(line) <= 60 and not line.endswith((".", ",", ":", ";")):
                if line.isupper() or line.istitle():
                    clean = re.sub(r"[*_`]", "", line).strip()
                    if clean.lower() not in seen:
                        seen.add(clean.lower())
                        headings.append(clean)
            if len(headings) >= 15:
                break

    return headings[:25]


def generate_podcast_dialogue(
    doc_text: str,
    depth: str = "quick",
    selected_topics: list[str] | None = None,
    duo: str = "bella_michael",
    tier: Tier = Tier.A,
) -> dict[str, Any]:
    """Generate an engaging multi-speaker study discussion script."""
    if not doc_text or not doc_text.strip():
        return {
            "title": "Document Overview",
            "dialogue": [
                {"speaker": "Alex", "line": "Welcome to VoxMind Audio. Today we are looking at this uploaded document."},
                {"speaker": "Jordan", "line": "That's right, Alex. Let's break down the core takeaways."},
            ],
            "full_transcript": "Alex: Welcome to VoxMind Audio.\n\nJordan: That's right, Alex.",
            "duo": duo,
            "depth": depth,
        }

    # Depth-specific prompt tuning, scaled to active device budget
    prof = get_active_profile(tier)
    podcast_budget = prof.podcast_chars if prof.podcast_chars > 0 else 28000
    if depth == "comprehensive":
        truncated_text = doc_text[:podcast_budget]
        turn_directive = "- Aim for 20 to 28 spoken turns.\n- Systematically and deeply cover the ENTIRE document from start to finish: break down every major topic, laws, principles, specific technical terms, practical examples, and core exam takeaways."
        depth_title = "Comprehensive Deep Dive"
    elif depth == "custom" and selected_topics:
        truncated_text = doc_text[:podcast_budget]
        topics_str = ", ".join(f'"{t}"' for t in selected_topics)
        turn_directive = f"- Aim for 14 to 20 spoken turns.\n- The student specifically requested to focus exclusively on these topics/sections: {topics_str}. Thoroughly explain each of these topics, how they connect, and what students must understand for exams."
        depth_title = "Focused Topic Study"
    else:
        truncated_text = doc_text[: min(12000, podcast_budget)]
        turn_directive = "- Aim for 8 to 12 spoken turns.\n- Cover 3 to 4 core high-yield insights, trade-offs, and critical exam takeaways in an engaging, brisk review."
        depth_title = "Quick Catchup"

    prompt = f'''You are a master educational podcast producer like NotebookLM.
Convert the document text below into an engaging, natural two-host study podcast.

Hosts:
- Alex: An energetic, curious host who asks insightful questions, reacts authentically, and keeps listeners engaged.
- Jordan: A knowledgeable, articulate subject-matter expert who explains concepts with simple real-world analogies and clear exam intuition.

Guidelines:
- Start with a warm 1-sentence intro welcoming listeners to the VoxMind Study Podcast ({depth_title}).
{turn_directive}
- Use natural conversational back-and-forth dialogue with lively chemistry, follow-up questions, and illustrative analogies.
- Format every dialogue turn strictly as:
Alex: [Alex's line]
Jordan: [Jordan's line]

DOCUMENT TEXT:
"""
{truncated_text}
"""

PODCAST SCRIPT:'''

    raw_script = _call_llm(prompt, tier=tier, temperature=0.45)
    lines = (raw_script or "").strip().split("\n")

    dialogue: list[dict[str, Any]] = []
    for line in lines:
        line = line.strip()
        if not line or ":" not in line:
            continue
        head, tail = line.split(":", 1)
        head_norm = re.sub(r"^(?:[-*•]+|\d+[.)])\s*", "", head)
        head_norm = re.sub(r"\([^)]*\)", "", head_norm)
        head_norm = re.sub(r"[*_`\[\]\"' ]+", "", head_norm).lower()
        if head_norm in ("alex", "jordan"):
            spk = "Alex" if head_norm == "alex" else "Jordan"
            # Strip trailing emphasis markers left over from formats like `**Alex:**`.
            text_line = re.sub(r"^[*_`\"']+(?=\s|$)", "", tail).strip()
            if text_line:
                dialogue.append({"speaker": spk, "line": text_line})

    if not dialogue:
        dialogue = [
            {"speaker": "Alex", "line": "Welcome to VoxMind Study Podcast. Today we are diving into today's document insights."},
            {"speaker": "Jordan", "line": "The document explores foundational concepts, core architectural principles, and practical implementations."},
            {"speaker": "Alex", "line": "What is the biggest takeaway students and practitioners should remember from this material?"},
            {"speaker": "Jordan", "line": "The primary insight is understanding how the components interact and how changes propagate across the system."},
        ]

    full_transcript = "\n\n".join(f"{d['speaker']}: {d['line']}" for d in dialogue)

    return {
        "title": f"Study Podcast: {depth_title}",
        "dialogue": dialogue,
        "full_transcript": full_transcript,
        "duo": duo,
        "depth": depth,
    }


def synthesize_podcast_audio(
    dialogue: list[dict[str, Any]],
    duo: str = "bella_michael",
    progress_id: int | None = None,
    custom_lexicon: dict[str, str] | None = None,
) -> tuple[Any, list[dict[str, Any]], float]:
    """Synthesize tier-resolved TTS audio for each dialogue turn and concatenate.

    Routes through ``factory.get_tts_engine`` inside ``runtime.load_model`` so
    ``usable_gpu``, ``KOKORO_DEVICE``, and sequential unloading rules apply
    consistently across all tiers.

    Returns ``(AudioData, enriched_dialogue_with_timestamps, duration_seconds)``.
    """
    from app.core.tiers import get_active_profile, get_active_tier, has_llm
    from app.services import job_progress
    from app.services.audio.audio_file import concatenate
    from app.services.audio.speech_text import strip_markdown_for_speech
    from app.services.audio.tts import factory as tts_factory
    from app.services.audio.tts.base import AudioData
    from app.services.models import ollama_client, registry, runtime

    decision = get_active_tier()
    prof = get_active_profile(decision.tier)
    if prof.strict_sequential and has_llm(decision.tier) and prof.model:
        ollama_client.unload_model(prof.model)
    spec = registry.resolve_tts(decision.tier, decision.usable_gpu)
    duo_cfg = VOICE_DUOS.get(duo, VOICE_DUOS["bella_michael"])
    first_voice = duo_cfg.get("Alex", "af_bella")

    parts: list[AudioData] = []
    enriched: list[dict[str, Any]] = []
    current_time = 0.0

    with runtime.load_model(
        spec,
        loader=lambda: tts_factory.get_tts_engine(
            decision.tier, decision.usable_gpu, voice=first_voice
        ),
    ) as engine:
        sample_rate = int(getattr(engine, "sample_rate", 24000) or 24000)
        speakable_turns = [
            (str(turn.get("speaker", "Alex")), str(turn.get("line", "")).strip())
            for turn in dialogue
            if str(turn.get("line", "")).strip()
        ]
        if progress_id is not None:
            job_progress.set_stage(progress_id, "Synthesizing host voices")
            job_progress.configure(
                progress_id,
                "Synthesizing host voices",
                total=max(1, len(speakable_turns)),
            )

        from concurrent.futures import ThreadPoolExecutor
        from app.services.audio import segment_cache

        prepared_turns: list[tuple[str, str, str, str]] = []
        for speaker, line in speakable_turns:
            spoken_line = strip_markdown_for_speech(
                line,
                skip_redundant_headings=False,
                apply_lexicon=True,
                custom_lexicon=custom_lexicon,
            )
            voice = duo_cfg.get(speaker, first_voice)
            prepared_turns.append((speaker, line, spoken_line, voice))

        def _synth_turn(spoken: str, voice: str) -> AudioData:
            if not spoken:
                return AudioData(pcm=b"", sample_rate=sample_rate)
            # Scope segment cache key by voice so Alex and Jordan never collide.
            cache_proxy = type(
                "_VoiceCacheProxy",
                (),
                {
                    "enable_segment_cache": getattr(engine, "enable_segment_cache", False),
                    "name": getattr(engine, "name", "tts"),
                    "_voice": voice,
                    "sample_rate": sample_rate,
                },
            )()
            cached = segment_cache.load_cached_segment(cache_proxy, spoken)
            if cached is not None:
                return cached
            synth_with_v = getattr(engine, "synthesize_with_voice", None)
            if callable(synth_with_v):
                blk = synth_with_v(spoken, voice)
            else:
                if hasattr(engine, "set_voice"):
                    engine.set_voice(voice)
                blk = engine.synthesize(spoken)
            segment_cache.save_cached_segment(cache_proxy, spoken, blk)
            return blk

        probe_workers = getattr(engine, "parallel_workers", None)
        workers = 1
        if callable(probe_workers) and callable(getattr(engine, "synthesize_with_voice", None)):
            try:
                workers = max(1, min(int(probe_workers()), len(prepared_turns)))
            except Exception:
                workers = 1

        turn_audios: list[AudioData] = []
        if workers > 1 and len(prepared_turns) > 1:
            with ThreadPoolExecutor(max_workers=workers) as pool:
                futs = [
                    pool.submit(_synth_turn, spoken, voice)
                    for _spk, _line, spoken, voice in prepared_turns
                ]
                for fut in futs:
                    turn_audios.append(fut.result())
                    if progress_id is not None:
                        job_progress.advance(progress_id)
        else:
            for _spk, _line, spoken, voice in prepared_turns:
                turn_audios.append(_synth_turn(spoken, voice))
                if progress_id is not None:
                    job_progress.advance(progress_id)

        for (speaker, line, spoken_line, _voice), turn_audio in zip(prepared_turns, turn_audios):
            if not spoken_line or not turn_audio.pcm:
                continue
            sr = int(getattr(turn_audio, "sample_rate", sample_rate) or sample_rate)
            sample_rate = sr
            duration = len(turn_audio.pcm) / (sr * 2)  # 16-bit mono = 2 bytes/sample
            start_time = round(current_time, 2)
            end_time = round(current_time + duration, 2)

            silence_audio = AudioData(
                pcm=b"\x00\x00" * int(sr * 0.35),
                sample_rate=sr,
            )
            parts.append(turn_audio)
            parts.append(silence_audio)

            enriched.append({
                "speaker": speaker,
                "line": line,
                "start_time": start_time,
                "end_time": end_time,
            })

            current_time = end_time + 0.35

    if not parts:
        raise ValueError("No audio segments synthesized.")

    combined = concatenate(parts)
    total_duration = round(current_time, 2)
    return combined, enriched, total_duration


def _sanitize_mermaid_diagram(raw: str, *, default_diagram: str) -> str:
    """Strip fences and repair unquoted node literals so Mermaid parses cleanly."""
    cleaned = (raw or "").strip()
    cleaned = re.sub(r"^```(?:mermaid)?\s*", "", cleaned)
    cleaned = re.sub(r"\s*```$", "", cleaned).strip()
    if not cleaned:
        return default_diagram

    if (
        not cleaned.startswith("flowchart")
        and not cleaned.startswith("graph")
        and not cleaned.startswith("mindmap")
        and not cleaned.startswith("sequenceDiagram")
    ):
        cleaned = "flowchart TD\n" + cleaned

    quote_nodes: dict[str, str] = {}

    def _node_for_label(label: str) -> str:
        if label not in quote_nodes:
            quote_nodes[label] = f'Q{len(quote_nodes) + 1}["{label}"]'
        return quote_nodes[label]

    cleaned = re.sub(
        r'^([ \t]*)"([^"\n]+)"([ \t]*(?:--?>|-\.->|==?>|---))',
        lambda m: f"{m.group(1)}{_node_for_label(m.group(2))}{m.group(3)}",
        cleaned,
        flags=re.MULTILINE,
    )
    cleaned = re.sub(
        r'((?:--?>|-\.->|==?>|---)(?:\|[^|\n]*\|)?[ \t]*)"([^"\n]+)"(?=[ \t]*(?:$|;|%%))',
        lambda m: f"{m.group(1)}{_node_for_label(m.group(2))}",
        cleaned,
        flags=re.MULTILINE,
    )
    return cleaned


def generate_mermaid_concept_map(doc_text: str, tier: Tier = Tier.A) -> str:
    """Generate a Mermaid.js diagram capturing the core conceptual architecture or workflow."""
    default_diagram = "flowchart TD\n  Start[Document Input] --> Review[Review Contents]"
    if not doc_text or not doc_text.strip():
        return default_diagram

    prof = get_active_profile(tier)
    max_chars = prof.diagram_chars if prof.diagram_chars > 0 else (24000 if tier == Tier.A else 14000)
    truncated_text = doc_text[:max_chars]

    prompt = f"""You are a software architect and visual information designer.
Read the following document text and construct a clean, valid Mermaid.js diagram (`flowchart TD` or `graph TD`).

Rules:
- Capture the primary entities, process flow, or concept relationships.
- Use valid Mermaid syntax only.
- Node labels with special characters or parentheses MUST use an identifier followed by brackets and double quotes: e.g. A["Node Name (Detail)"], NEVER bare `--> "Label"`.
- Keep it clean, structured, and between 5 and 10 connected nodes.
- Output ONLY the Mermaid diagram code block. Do NOT include markdown code fences (```) or explanatory commentary.

DOCUMENT TEXT:
\"\"\"
{truncated_text}
\"\"\"

MERMAID DIAGRAM:"""

    raw = _call_llm(prompt, tier=tier)
    return _sanitize_mermaid_diagram(raw, default_diagram=default_diagram)


def answer_collection_question(
    *,
    collection_name: str,
    documents: list[dict[str, Any]],
    question: str,
    history: list[dict[str, str]] | None = None,
    tier: Tier = Tier.A,
    db: Any = None,
    user_id: int | None = None,
) -> dict[str, Any]:
    """Answer a question synthesized across documents inside one folder using BM25 RAG."""
    tier_enum = getattr(tier, "tier", tier) or Tier.A
    spec = registry.resolve(tier_enum, Task.EXPLAIN)
    model_name = spec.model or "local-llm"

    prof = get_active_profile(tier_enum)
    max_total_chars = _focused_qa_budget(prof, tier_enum, is_collection=True)
    contexts, rag_used, rag_chunks = rag.retrieve_chunks_for_collection(
        db,
        user_id=user_id,
        documents=documents,
        question=question,
        max_total_chars=max_total_chars,
    )
    if not contexts:
        return {
            "answer": "None of the documents in this folder contain readable text yet.",
            "citations": [],
            "model": model_name,
            "doc_count": 0,
        }

    combined_context = "\n\n".join(c["block"] for c in contexts)
    ctx_by_id = {int(c["file_id"]): c for c in contexts}

    conversation_context = ""
    if history:
        turns = [
            f"{str(t.get('role', 'user')).capitalize()}: {str(t.get('content', '')).strip()}"
            for t in history[-4:]
        ]
        conversation_context = "\nRecent Conversation:\n" + "\n".join(turns) + "\n"

    prompt = f"""You are VoxMind Collection Assistant reviewing the study folder "{collection_name}".
Answer the student's question by synthesizing ONLY the documents provided below.
When referencing facts from a document, cite its exact filename in square brackets like [Lecture1.pdf] or [Lecture1.pdf - Page 3].
If the folder's documents do not cover the question, state that clearly.

FOLDER DOCUMENTS:
\"\"\"
{combined_context}
\"\"\"
{conversation_context}
USER QUESTION: {question}

RESPONSE:"""

    t0 = time.perf_counter()
    answer = (_call_llm(prompt, tier=tier) or "").strip()
    record_perf(
        "collection_chat",
        tier=getattr(tier_enum, "value", str(tier_enum)),
        chars=len(prompt),
        rag_used=rag_used,
        rag_chunks=rag_chunks,
        wall_ms=round((time.perf_counter() - t0) * 1000.0, 1),
    )
    if not answer:
        answer = "Could not synthesize an answer from the documents in this folder."

    citations: list[dict[str, Any]] = []
    seen_ids: set[int] = set()
    for doc in documents:
        fid = int(doc["file_id"])
        fname = str(doc.get("filename") or "")
        if fname and fname.lower() in answer.lower() and fid not in seen_ids:
            seen_ids.add(fid)
            page_m = re.search(
                re.escape(fname) + r"[^\]]*?(?:Page|Slide)\s+(\d+)",
                answer,
                re.IGNORECASE,
            )
            matched_ctx = ctx_by_id.get(fid, {})
            inferred_page = int(page_m.group(1)) if page_m else matched_ctx.get("page_number")
            snippet = matched_ctx.get("snippet") or str(doc.get("text") or "")[:140].strip()
            citations.append(
                {
                    "file_id": fid,
                    "filename": fname,
                    "page_number": inferred_page,
                    "snippet": snippet,
                }
            )

    return {
        "answer": answer,
        "citations": citations,
        "model": model_name,
        "doc_count": len(contexts),
    }


_CODE_FENCE_RE = re.compile(r"```([A-Za-z0-9_+-]*)\n([\s\S]*?)```")
_LEADING_STUDY_HEADING_RE = re.compile(
    r"^\s*(?:#{1,6}\s*)?(?:\*{1,2})?(?:study\s+breakdown|code\s+study\s+breakdown)(?:\*{1,2})?\s*:?\s*$",
    re.IGNORECASE,
)
_INLINE_COMPLEXITY_MATH_RE = re.compile(
    r"\$([^$\n]*?(?:O|Theta|Omega|\\Theta|\\Omega)\s*\([^$\n]*?\))\$"
)


def _clean_code_explanation(raw: str) -> str:
    """Normalize LLM code-study Markdown: drop redundant headings and $O(...)$ wrappers."""
    lines = (raw or "").strip().splitlines()
    while lines and (
        not lines[0].strip() or _LEADING_STUDY_HEADING_RE.match(lines[0].strip())
    ):
        lines.pop(0)

    cleaned = "\n".join(lines).strip()

    def _replace_math(match: re.Match[str]) -> str:
        inner = match.group(1).strip()
        inner = inner.replace(r"\Theta", "Θ").replace(r"\Omega", "Ω")
        inner = inner.replace(r"\log", "log").replace(r"\cdot", "·")
        return f"`{inner}`"

    return _INLINE_COMPLEXITY_MATH_RE.sub(_replace_math, cleaned)


def _build_code_study_context(
    doc_text: str | None,
    target_code: str,
    filename: str | None = None,
    max_chars: int = 4500,
) -> str:
    """Extract document outline plus adjacent prose/code blocks around target_code."""
    if not doc_text or not doc_text.strip():
        return ""

    headings: list[str] = []
    in_fence = False
    for line in doc_text.splitlines():
        s = line.strip()
        if s.startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        m = re.match(r"^(#{1,4})\s+(.+)$", s)
        if m:
            title = re.sub(r"[*_`]", "", m.group(2)).strip()
            if title and title not in headings:
                headings.append(title)
                if len(headings) >= 12:
                    break

    blocks = [
        (m.start(), m.end(), m.group(1) or "", m.group(2).strip())
        for m in _CODE_FENCE_RE.finditer(doc_text)
    ]

    norm_target = re.sub(r"\s+", " ", target_code.strip())
    matched_idx = -1
    for idx, (_s, _e, _lang, body) in enumerate(blocks):
        if target_code.strip() in body or body in target_code.strip():
            matched_idx = idx
            break
    if matched_idx < 0 and norm_target:
        for idx, (_s, _e, _lang, body) in enumerate(blocks):
            norm_body = re.sub(r"\s+", " ", body)
            if norm_target in norm_body or norm_body in norm_target:
                matched_idx = idx
                break

    parts: list[str] = []
    if filename:
        parts.append(f"Document File: {filename}")
    if headings:
        parts.append("Document Topics: " + " > ".join(headings))

    if matched_idx >= 0:
        start_char = blocks[matched_idx][0]
        prev_end = blocks[matched_idx - 1][1] if matched_idx > 0 else 0
        nearby_prose = doc_text[max(prev_end, start_char - 900) : start_char].strip()
        if nearby_prose:
            parts.append("Surrounding Section Context:\n" + nearby_prose[-900:])
        if matched_idx > 0:
            prev_lang, prev_body = blocks[matched_idx - 1][2], blocks[matched_idx - 1][3]
            if prev_body:
                parts.append(
                    f"Preceding Code Snippet ({prev_lang or 'code'}):\n```{prev_lang}\n{prev_body[:1000]}\n```"
                )
        if matched_idx + 1 < len(blocks):
            next_lang, next_body = blocks[matched_idx + 1][2], blocks[matched_idx + 1][3]
            if next_body:
                parts.append(
                    f"Following Code Snippet ({next_lang or 'code'}):\n```{next_lang}\n{next_body[:1000]}\n```"
                )
    else:
        non_empty_intro = re.sub(r"\s+", " ", doc_text[:1200]).strip()
        if non_empty_intro:
            parts.append("Document Excerpt:\n" + non_empty_intro)

    combined = "\n\n".join(parts).strip()
    return combined[:max_chars]


def study_code_block(
    *,
    code: str,
    language: str | None = None,
    action: str = "explain",
    tier: Tier = Tier.A,
    document_context: str | None = None,
    filename: str | None = None,
) -> dict[str, Any]:
    """Generate an interactive CS study explanation or control-flow Mermaid flowchart for a code block."""
    lang = (language or "code").strip() or "code"
    trimmed = (code or "").strip()[:12000]
    if not trimmed:
        raise ValueError("Code snippet cannot be empty.")

    code_budget = get_active_profile(tier).code_study_chars or 4500
    context_text = _build_code_study_context(
        document_context, trimmed, filename=filename, max_chars=code_budget
    )
    context_section = (
        f"\nSURROUNDING DOCUMENT CONTEXT (for topic & multi-snippet continuity):\n{context_text}\n"
        if context_text
        else ""
    )

    if action == "flowchart":
        prompt = f"""You are a CS instructor converting source code into a clean Mermaid `flowchart TD` diagram.
Rules:
- Show the actual execution order: entry point, conditionals/branches (`{{"condition?"}}`), loops, key calls, and return/exit.
- Wrap every node label with quotes inside brackets or braces, e.g. A["Start"], B{{"x > 0?"}}, C["Return result"].
- Keep between 5 and 12 nodes so it fits cleanly on screen.
- Output ONLY raw Mermaid code (`flowchart TD`), no markdown code fences.
{context_section}
Language: {lang}
Code:
{trimmed}

MERMAID FLOWCHART:"""
        raw = _call_llm(prompt, tier=tier, temperature=0.2)
        default_flow = f'flowchart TD\n  Start["Start ({lang})"] --> Exec["Execute block"] --> Done["Return / Exit"]'
        return {
            "action": "flowchart",
            "explanation": None,
            "mermaid": _sanitize_mermaid_diagram(raw, default_diagram=default_flow),
        }

    prompt = f"""You are a senior CS tutor explaining code to a student studying from lecture notes.
{context_section}
Target Snippet ({lang}):
```{lang}
{trimmed}
```

Output concise, consistently structured Markdown following these EXACT rules:
1. Start immediately with ONE short opening paragraph (no greeting like "Hello!" and NO "STUDY BREAKDOWN" title) that states the overarching CS concept, topic, or design pattern this snippet belongs to and how it connects to any preceding or following snippets in the document.
2. Follow with these three exact headings:
### What It Does
1-2 sentences summarizing this snippet's exact role.
### Step-by-Step Execution
Bullet walkthrough of each class, method, or control-flow step.
### Complexity & Pitfalls
Time/space complexity in backticks like `O(1)` or `O(n)` (NEVER LaTeX `$O(1)$`) plus subtle edge cases or common mistakes."""
    raw = _call_llm(prompt, tier=tier, temperature=0.25)
    cleaned = _clean_code_explanation(raw)
    return {
        "action": "explain",
        "explanation": cleaned or "Could not generate an explanation for this code block right now.",
        "mermaid": None,
    }


_VALID_DIAGRAM_SHAPES = {"process", "decision", "database", "terminal", "class", "note"}
_VALID_DIAGRAM_COLORS = {"blue", "mint", "amber", "coral", "purple", "slate"}
_VALID_DIAGRAM_DIRECTIONS = {"TB", "LR"}

_VALID_SHAPE_ID_PREFIXES = (
    "core.",
    "flowchart.",
    "db.",
    "erd.",
    "bpmn.",
    "c4.",
    "dfd.",
    "uml.",
    "net.",
    "sysml.",
    "ui.",
    "basic.",
    "archi.",
    "eip.",
    "cs.",
    "arrow.",
    "excali.",
    "drawio.",
)

_BARE_SHAPE_ID_MAP: dict[str, str] = {
    "box": "flowchart.process",
    "rect": "flowchart.process",
    "rectangle": "flowchart.process",
    "process": "flowchart.process",
    "step": "flowchart.process",
    "action": "flowchart.process",
    "service": "flowchart.process",
    "diamond": "flowchart.decision",
    "decision": "flowchart.decision",
    "condition": "flowchart.decision",
    "branch": "flowchart.decision",
    "gateway": "bpmn.gateway_xor",
    "cylinder": "db.cylinder",
    "database": "db.cylinder",
    "db": "db.cylinder",
    "cache": "db.cylinder",
    "storage": "db.cylinder",
    "oval": "flowchart.terminator",
    "pill": "flowchart.terminator",
    "terminal": "flowchart.terminator",
    "terminator": "flowchart.terminator",
    "start": "flowchart.terminator",
    "end": "flowchart.terminator",
    "frame": "core.frame",
    "container": "core.frame",
    "group": "core.frame",
    "layer": "core.frame",
    "cloud": "net.cloud",
    "user": "c4.person",
    "actor": "uml.actor",
    "client": "flowchart.terminator",
    "table": "erd.table",
    "entity": "erd.entity",
    "class": "uml.class",
    "interface": "uml.interface",
    "component": "uml.component",
    "note": "uml.note",
    "callout": "uml.note",
    "document": "flowchart.document",
    "router": "net.router",
    "load_balancer": "net.load_balancer",
    "loadbalancer": "net.load_balancer",
}

DIAGRAM_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "title": {"type": "string"},
        "diagram_type": {
            "type": "string",
            "enum": ["architecture", "flowchart", "class", "concept", "sequence"],
        },
        "nodes": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "label": {"type": "string"},
                    "subtitle": {"type": "string"},
                    "shape": {
                        "type": "string",
                        "enum": ["process", "decision", "database", "terminal", "class", "note"],
                    },
                    "shape_id": {"type": "string"},
                    "parent_id": {"type": "string"},
                    "color": {
                        "type": "string",
                        "enum": ["blue", "mint", "amber", "coral", "purple", "slate"],
                    },
                },
                "required": ["id", "label", "shape", "color"],
            },
        },
        "edges": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "source": {"type": "string"},
                    "target": {"type": "string"},
                    "label": {"type": "string"},
                    "style": {"type": "string", "enum": ["solid", "dashed"]},
                },
                "required": ["source", "target", "label"],
            },
        },
    },
    "required": ["title", "diagram_type", "nodes", "edges"],
}


def _normalize_diagram_shape_id(raw_shape_id: str | None) -> str | None:
    """Preserve valid registry/alias IDs and rescue bare words hallucinated by 2B/4B models."""
    if not raw_shape_id:
        return None
    cleaned = re.sub(r"[^a-zA-Z0-9._-]", "", raw_shape_id).strip(".")[:120]
    if not cleaned:
        return None
    low = cleaned.lower()
    if low.startswith(_VALID_SHAPE_ID_PREFIXES) and "." in low and not low.endswith("."):
        return cleaned
    mapped = _BARE_SHAPE_ID_MAP.get(low)
    if mapped:
        return mapped
    return None


def _split_verbose_node_label(label: str, subtitle: str) -> tuple[str, str]:
    """Keep shape titles crisp (<=48 chars) by moving overflow detail into subtitle."""
    if len(label) <= 52:
        return label, subtitle
    for sep in (": ", " — ", " - ", " ("):
        idx = label.find(sep)
        if 4 <= idx <= 48:
            head = label[:idx].strip()
            tail = label[idx + len(sep) :].strip(" ()")
            merged_sub = f"{tail} | {subtitle}" if (tail and subtitle) else (tail or subtitle)
            return head, merged_sub[:320]
    cut = label.rfind(" ", 12, 48)
    if cut > 12:
        head = label[:cut].strip()
        tail = label[cut:].strip()
        merged_sub = f"{tail} | {subtitle}" if (tail and subtitle) else (tail or subtitle)
        return head, merged_sub[:320]
    return label[:52], subtitle


_CLASS_INTENT_RE = re.compile(
    r"\b(?:class\s+diagram|uml|interface|inheritance|decorator|factory|observer|strategy|oop|object[- ]oriented)\b",
    re.IGNORECASE,
)
_FLOWCHART_INTENT_RE = re.compile(
    r"\b(?:flowchart|flow\s+chart|loop|while|for\s+loop|if\s+else|algorithm|workflow|decision|steps)\b",
    re.IGNORECASE,
)


def _select_diagram_few_shot(diagram_type: str, custom_prompt: str, doc_text: str) -> str:
    """Return one ~120-token golden JSON example tailored to intent for 2B/4B precision."""
    probe = f"{diagram_type} {custom_prompt} {doc_text[:400]}"
    if diagram_type == "flowchart" or _FLOWCHART_INTENT_RE.search(probe):
        return (
            'EXAMPLE:\n'
            '{"title":"For Loop Flow","diagram_type":"flowchart","nodes":['
            '{"id":"n1","label":"Start","subtitle":"","shape":"terminal","shape_id":"flowchart.terminator","color":"mint"},'
            '{"id":"n2","label":"Init Counter","subtitle":"i = 0","shape":"process","shape_id":"flowchart.process","color":"blue"},'
            '{"id":"n3","label":"i < N?","subtitle":"Check condition","shape":"decision","shape_id":"flowchart.decision","color":"amber"},'
            '{"id":"n4","label":"Run Body & i++","subtitle":"Update counter","shape":"process","shape_id":"flowchart.process","color":"blue"},'
            '{"id":"n5","label":"End","subtitle":"","shape":"terminal","shape_id":"flowchart.terminator","color":"coral"}],'
            '"edges":[{"source":"n1","target":"n2","label":"begin","style":"solid"},'
            '{"source":"n2","target":"n3","label":"check","style":"solid"},'
            '{"source":"n3","target":"n4","label":"True","style":"solid"},'
            '{"source":"n4","target":"n3","label":"repeat","style":"solid"},'
            '{"source":"n3","target":"n5","label":"False","style":"solid"}]}\n'
        )
    if diagram_type == "class" or _CLASS_INTENT_RE.search(probe):
        return (
            'EXAMPLE:\n'
            '{"title":"Decorator Pattern","diagram_type":"class","nodes":['
            '{"id":"n1","label":"Component","subtitle":"+execute()","shape":"class","shape_id":"uml.interface","color":"blue"},'
            '{"id":"n2","label":"ConcreteComponent","subtitle":"+execute()","shape":"class","shape_id":"uml.class","color":"mint"},'
            '{"id":"n3","label":"BaseDecorator","subtitle":"-wrappee | +execute()","shape":"class","shape_id":"uml.class","color":"amber"}],'
            '"edges":[{"source":"n2","target":"n1","label":"implements","style":"dashed"},'
            '{"source":"n3","target":"n1","label":"wraps","style":"solid"}]}\n'
        )
    return (
        'EXAMPLE:\n'
        '{"title":"Web Service Architecture","diagram_type":"architecture","nodes":['
        '{"id":"f1","label":"Backend Layer","subtitle":"","shape":"process","shape_id":"core.frame","color":"mint"},'
        '{"id":"n1","label":"Client App","subtitle":"Web / Mobile","shape":"terminal","shape_id":"flowchart.terminator","color":"blue"},'
        '{"id":"n2","label":"API Service","subtitle":"REST / Auth","shape":"process","shape_id":"flowchart.process","color":"mint","parent_id":"f1"},'
        '{"id":"n3","label":"Primary DB","subtitle":"PostgreSQL","shape":"database","shape_id":"db.cylinder","color":"purple","parent_id":"f1"}],'
        '"edges":[{"source":"n1","target":"n2","label":"HTTPS","style":"solid"},'
        '{"source":"n2","target":"n3","label":"SQL Query","style":"solid"}]}\n'
    )


def _fallback_diagram_graph(
    doc_text: str, direction: str, diagram_type: str = "architecture"
) -> dict[str, Any]:
    """Build a deterministic starter graph from markdown headings or sentences."""
    headings: list[str] = []
    for line in (doc_text or "").splitlines():
        stripped = line.strip()
        m = re.match(r"^#{1,4}\s+(.+)$", stripped)
        if m:
            clean = re.sub(r"[*`]+", "", m.group(1)).strip()
            if clean and clean not in headings:
                headings.append(clean[:80])
        if len(headings) >= 5:
            break

    if len(headings) < 2:
        headings = ["Overview", "Core Concepts", "Key Takeaways"]

    colors = ["blue", "mint", "amber", "purple", "slate"]
    nodes: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    for idx, heading in enumerate(headings):
        shape = "terminal" if idx == 0 else ("note" if idx == len(headings) - 1 else "process")
        node_id = f"n{idx + 1}"
        nodes.append(
            {
                "id": node_id,
                "label": heading,
                "subtitle": "",
                "shape": shape,
                "color": colors[idx % len(colors)],
                "position": None,
            }
        )
        if idx > 0:
            edges.append(
                {
                    "id": f"e{idx}",
                    "source": f"n{idx}",
                    "target": node_id,
                    "label": "",
                    "style": "solid",
                    "edge_type": "smoothstep",
                    "animated": False,
                }
            )

    dt = "architecture" if not diagram_type or diagram_type == "auto" else diagram_type
    return {
        "title": headings[0],
        "diagram_type": dt,
        "flow": {
            "nodes": nodes,
            "edges": edges,
            "direction": direction if direction in _VALID_DIAGRAM_DIRECTIONS else "TB",
        },
        "is_fallback": True,
    }


def _extract_json_object(raw: str) -> dict[str, Any] | None:
    if not raw or not raw.strip():
        return None
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw.strip(), flags=re.IGNORECASE).strip()
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        parsed = json.loads(cleaned[start : end + 1])
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


def _sanitize_diagram_graph(
    raw: str,
    *,
    doc_text: str,
    diagram_type: str,
    direction: str,
) -> dict[str, Any]:
    """Validate and normalize structured node/edge JSON output from local AI."""
    dir_norm = direction if direction in _VALID_DIAGRAM_DIRECTIONS else "TB"
    parsed = _extract_json_object(raw)
    if not parsed:
        return _fallback_diagram_graph(doc_text, dir_norm, diagram_type=diagram_type)

    raw_nodes = parsed.get("nodes")
    raw_edges = parsed.get("edges")
    if not isinstance(raw_nodes, list):
        return _fallback_diagram_graph(doc_text, dir_norm, diagram_type=diagram_type)

    nodes: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    id_remap: dict[str, str] = {}
    raw_parents: dict[str, str] = {}

    for idx, entry in enumerate(raw_nodes[:26]):
        if not isinstance(entry, dict):
            continue
        raw_id = str(entry.get("id") or f"n{idx + 1}").strip()
        safe_id = re.sub(r"[^a-zA-Z0-9_-]", "", raw_id)[:48] or f"n{idx + 1}"
        if safe_id in seen_ids:
            safe_id = f"{safe_id}_{idx + 1}"
        seen_ids.add(safe_id)
        if raw_id:
            id_remap[raw_id] = safe_id
        id_remap[safe_id] = safe_id

        raw_label = str(entry.get("label") or "").strip()[:140]
        if not raw_label:
            continue
        raw_subtitle = str(entry.get("subtitle") or "").strip()[:320]
        label, subtitle = _split_verbose_node_label(raw_label, raw_subtitle)
        shape_id = _normalize_diagram_shape_id(str(entry.get("shape_id") or "").strip())

        shape = str(entry.get("shape") or "").strip().lower()
        if shape not in _VALID_DIAGRAM_SHAPES:
            if shape_id:
                sid = shape_id.lower()
                if sid.startswith("db.") or sid == "c4.database":
                    shape = "database"
                elif sid in {"uml.class", "uml.interface", "uml.abstract", "uml.enum", "erd.entity", "erd.weak_entity"}:
                    shape = "class"
                elif "decision" in sid or "gateway" in sid or sid.startswith("erd.relationship") or sid.startswith("erd.weak_relationship"):
                    shape = "decision"
                elif "terminal" in sid or "start" in sid or "end" in sid or "pill" in sid:
                    shape = "terminal"
                elif "note" in sid:
                    shape = "note"
                else:
                    shape = "class" if diagram_type == "class" else "process"
            else:
                shape = "class" if diagram_type == "class" else "process"
        color = str(entry.get("color") or "slate").strip().lower()
        if color not in _VALID_DIAGRAM_COLORS:
            color = "slate"

        raw_parent = str(entry.get("parent_id") or "").strip()
        if raw_parent:
            raw_parents[safe_id] = raw_parent

        node_entry: dict[str, Any] = {
            "id": safe_id,
            "label": label,
            "subtitle": subtitle,
            "shape": shape,
            "color": color,
            "position": None,
        }
        if shape_id:
            node_entry["shape_id"] = shape_id
        if shape_id == "core.frame":
            node_entry["z_index"] = -10
        nodes.append(node_entry)

    if len(nodes) < 2:
        return _fallback_diagram_graph(doc_text, dir_norm, diagram_type=diagram_type)

    valid_node_ids = {n["id"] for n in nodes}
    node_by_id = {n["id"]: n for n in nodes}

    # Resolve valid non-cyclic parent_id references and promote referenced parents to frames
    parent_ids_used: set[str] = set()
    for n in nodes:
        nid = n["id"]
        raw_p = raw_parents.get(nid)
        if not raw_p:
            continue
        mapped_p = id_remap.get(raw_p)
        if not mapped_p or mapped_p == nid or mapped_p not in valid_node_ids:
            continue
        # Guard against cycles
        if id_remap.get(raw_parents.get(mapped_p, ""), "") == nid:
            continue
        n["parent_id"] = mapped_p
        parent_ids_used.add(mapped_p)

    for pid in parent_ids_used:
        pnode = node_by_id.get(pid)
        if pnode is not None:
            pnode["shape_id"] = "core.frame"
            pnode["z_index"] = -10
            pnode.pop("parent_id", None)

    # Ensure frames precede their children
    frame_ids: set[str] = {
        n["id"] for n in nodes if n.get("shape_id") == "core.frame" or n["id"] in parent_ids_used
    }
    children_by_frame: dict[str, list[str]] = {}
    for n in nodes:
        pid = n.get("parent_id")
        if pid and pid in frame_ids:
            children_by_frame.setdefault(pid, []).append(n["id"])

    nodes = [n for n in nodes if n["id"] in frame_ids] + [
        n for n in nodes if n["id"] not in frame_ids
    ]

    edges: list[dict[str, Any]] = []
    seen_edges: set[tuple[str, str, str]] = set()
    if isinstance(raw_edges, list):
        for idx, entry in enumerate(raw_edges[:48]):
            if not isinstance(entry, dict):
                continue
            src = id_remap.get(str(entry.get("source") or "").strip(), "")
            tgt = id_remap.get(str(entry.get("target") or "").strip(), "")
            if not src or not tgt or src == tgt:
                continue
            if src not in valid_node_ids or tgt not in valid_node_ids:
                continue
            # Re-route accidental frame-targeted edges onto concrete child nodes when available.
            if src in frame_ids and children_by_frame.get(src):
                src = children_by_frame[src][-1]
            if tgt in frame_ids and children_by_frame.get(tgt):
                tgt = children_by_frame[tgt][0]
            if src == tgt:
                continue
            label = str(entry.get("label") or "").strip()[:80]
            sig = (src, tgt, label.lower())
            if sig in seen_edges:
                continue
            seen_edges.add(sig)
            edge_style = "dashed" if str(entry.get("style") or "").lower() == "dashed" else "solid"
            edge_type = str(entry.get("edge_type") or "smoothstep").lower()
            if edge_type not in {"smoothstep", "default", "straight", "step"}:
                edge_type = "smoothstep"
            edges.append(
                {
                    "id": f"e{idx + 1}_{src}_{tgt}"[:60],
                    "source": src,
                    "target": tgt,
                    "label": label,
                    "style": edge_style,
                    "edge_type": edge_type,
                    "animated": bool(entry.get("animated", False)),
                }
            )

    # Deterministic semantic repair (<2ms):
    # 1. Label unlabeled outgoing branches of decision diamonds cleanly.
    outgoing_by_src: dict[str, list[dict[str, Any]]] = {}
    for edge in edges:
        outgoing_by_src.setdefault(edge["source"], []).append(edge)
    for n in nodes:
        if n.get("shape") != "decision":
            continue
        outs = outgoing_by_src.get(n["id"], [])
        if len(outs) >= 2 and any(not e["label"] for e in outs):
            existing_low = {e["label"].lower() for e in outs if e["label"]}
            use_bool = bool(existing_low & {"true", "false"})
            defaults = ["True", "False"] if use_bool else ["Yes", "No"]
            used_labels = {e["label"].lower() for e in outs if e["label"]}
            for e in outs:
                if e["label"]:
                    continue
                for cand in defaults:
                    if cand.lower() not in used_labels:
                        e["label"] = cand
                        used_labels.add(cand.lower())
                        break

    # 2. Rescue completely edgeless graphs (2B/4B emitted nodes with zero edges) by linking sequentially.
    non_frame_nodes = [n for n in nodes if n["id"] not in frame_ids]
    if len(non_frame_nodes) >= 2 and len(edges) == 0:
        for i in range(len(non_frame_nodes) - 1):
            src_id = non_frame_nodes[i]["id"]
            tgt_id = non_frame_nodes[i + 1]["id"]
            edges.append(
                {
                    "id": f"e_seq_{i + 1}_{src_id}_{tgt_id}"[:60],
                    "source": src_id,
                    "target": tgt_id,
                    "label": "",
                    "style": "solid",
                    "edge_type": "smoothstep",
                    "animated": False,
                }
            )

    raw_detected_type = str(parsed.get("diagram_type") or "").strip().lower()
    detected_type = (
        raw_detected_type
        if raw_detected_type in {"architecture", "flowchart", "class", "concept", "sequence"}
        else None
    )
    if not detected_type:
        shape_set = {n.get("shape") for n in nodes}
        if "class" in shape_set:
            detected_type = "class"
        elif "decision" in shape_set:
            detected_type = "flowchart"
        elif "database" in shape_set:
            detected_type = "architecture"
        else:
            detected_type = "architecture" if diagram_type == "auto" else diagram_type

    title = str(parsed.get("title") or "").strip()[:100]
    if not title:
        title = nodes[0]["label"]

    return {
        "title": title,
        "diagram_type": detected_type if diagram_type == "auto" else diagram_type,
        "flow": {
            "nodes": nodes,
            "edges": edges,
            "direction": dir_norm,
        },
        "is_fallback": False,
    }


_DOC_CONTEXT_RE = re.compile(
    r"\b(?:this|the|my|uploaded)\s+(?:doc|document|file|pdf|paper|book|novel|story|article|text|chapter|section|slides?|notes?)\b"
    r"|\b(?:based\s+on|from\s+the\s+text|above|chapter\s+\d+|section\s+\d+|author|protagonist|characters?|summarize|summary\s+of)\b",
    re.IGNORECASE,
)
_FILENAME_STOPWORDS = {
    "document",
    "slides",
    "lecture",
    "notes",
    "chapter",
    "paper",
    "article",
    "study",
    "guide",
    "intro",
    "introduction",
    "overview",
    "draft",
    "final",
    "version",
}


def should_use_document_context(
    prompt: str,
    has_doc: bool,
    explicit: bool | None = None,
    filename: str = "",
) -> bool:
    """Decide whether Diagram Studio should inject document text into the prompt."""
    if not has_doc:
        return False
    if explicit is not None:
        return bool(explicit)
    cleaned = (prompt or "").strip()
    if not cleaned:
        return True
    if _DOC_CONTEXT_RE.search(cleaned):
        return True
    stem = Path(filename).stem.lower() if filename else ""
    if stem:
        stem_tokens = {
            tok
            for tok in re.findall(r"[a-z0-9]{5,}", stem)
            if tok not in _FILENAME_STOPWORDS
        }
        prompt_tokens = set(re.findall(r"[a-z0-9]{4,}", cleaned.lower()))
        if stem_tokens & prompt_tokens:
            return True
    return False


def generate_structured_diagram(
    doc_text: str,
    *,
    diagram_type: str = "auto",
    custom_prompt: str = "",
    direction: str = "TB",
    tier: Tier = Tier.A,
) -> dict[str, Any]:
    """Generate a rich structured node-and-edge diagram graph using local AI."""
    t0 = time.perf_counter()
    dir_norm = direction if direction in _VALID_DIAGRAM_DIRECTIONS else "TB"
    has_doc = bool(doc_text and doc_text.strip())
    has_prompt = bool(custom_prompt and custom_prompt.strip())
    if not has_doc and not has_prompt:
        return _fallback_diagram_graph("", dir_norm, diagram_type=diagram_type)

    type_guidance = {
        "auto": (
            'Pick best "diagram_type" ("architecture", "flowchart", "class", "concept", or "sequence") '
            'and semantic shape_id values (e.g. db.cylinder, c4.database, flowchart.decision, '
            'flowchart.terminator, uml.class, uml.interface, erd.table, bpmn.task_user, core.frame).'
        ),
        "flowchart": (
            'Process flowchart: "terminal" for Start/End, "decision" with "Yes"/"No" edges, "process" for steps.'
        ),
        "architecture": (
            'System architecture: "process" for services, "database" for stores/caches, "terminal" for clients, "note" for callouts.'
        ),
        "class": (
            'UML class diagram: shape "class", concise members in subtitle separated by " | ", "dashed" for implements/depends, "solid" for extends/wraps.'
        ),
        "concept": (
            'Concept map: "terminal" for core topic, "process" for sub-concepts, "note" for examples/formulas.'
        ),
        "sequence": (
            'Interaction sequence flow with numbered edge labels ("1. Request", "2. Validate", "3. Respond").'
        ),
    }.get(diagram_type, "Create a clear structured diagram.")

    prof = get_active_profile(tier)
    max_chars = prof.diagram_chars if prof.diagram_chars > 0 else (24000 if tier == Tier.A else 14000)
    sampled_text = _stratified_document_sample(doc_text, max_chars) if has_doc else ""
    trimmed_request = custom_prompt.strip()[:1200] if has_prompt else ""
    if has_prompt and has_doc:
        focus_clause = (
            "\nUSER REQUEST & DOCUMENT GROUNDING POLICY:\n"
            f'User Request: "{trimmed_request}"\n'
            "- Obey exact layers, frames, and components from User Request; ground in DOCUMENT TEXT when relevant, ignore unrelated document facts.\n"
        )
    elif has_prompt:
        focus_clause = f"\nUSER REQUEST:\n{trimmed_request}\n"
    else:
        focus_clause = ""

    doc_section = (
        f'\nDOCUMENT TEXT:\n"""\n{sampled_text}\n"""\n'
        if has_doc
        else ""
    )
    few_shot = _select_diagram_few_shot(diagram_type, trimmed_request, sampled_text)

    prompt = f"""Senior visual diagram designer: output ONLY one strict JSON object matching the schema below.

STYLE: {type_guidance}
{focus_clause}
JSON SCHEMA:
{{
  "title": "Short Title",
  "diagram_type": "architecture | flowchart | class | concept | sequence",
  "nodes": [
    {{
      "id": "n1",
      "label": "Short Label (2-5 words)",
      "subtitle": "Detail or `a | b`",
      "shape": "process | decision | database | terminal | class | note",
      "shape_id": "core.frame | flowchart.process | flowchart.decision | flowchart.terminator | flowchart.document | db.cylinder | erd.table | erd.entity | bpmn.start | bpmn.task_user | bpmn.gateway_xor | c4.person | c4.system | c4.container | c4.database | uml.class | uml.interface | uml.actor | uml.component | net.router | net.load_balancer | sysml.block",
      "parent_id": "optional core.frame node id",
      "color": "blue | mint | amber | coral | purple | slate"
    }}
  ],
  "edges": [{{"source": "n1", "target": "n2", "label": "relationship", "style": "solid | dashed"}}]
}}
RULES:
- Keep every node label crisp (2-5 words); put extra details in subtitle.
- If layers/frames/containers are requested, list parent nodes first with shape_id="core.frame", shape="process", set child parent_id="<frame_id>", and connect component edges only between child nodes.
- Give every decision node at least 2 clearly labeled outgoing branches (e.g. "True"/"False" or "Yes"/"No").
- Use db.cylinder/c4.database for databases/caches (dfd.datastore_gs only for DFDs).
- Include 5-14 connected nodes (plus frames), group by color, and ensure every edge source/target matches a node id.
{few_shot}{doc_section}
JSON:"""

    try:
        raw = _call_llm(prompt, tier=tier, temperature=0.25, format=DIAGRAM_JSON_SCHEMA)
    except TypeError:
        try:
            raw = _call_llm(prompt, tier=tier, temperature=0.25, format="json")
        except TypeError:
            raw = _call_llm(prompt, tier=tier, temperature=0.25)
    result = _sanitize_diagram_graph(
        raw,
        doc_text=doc_text if has_doc else custom_prompt,
        diagram_type=diagram_type,
        direction=dir_norm,
    )
    record_perf(
        "diagram",
        tier=getattr(tier, "value", str(tier)),
        use_doc_context=has_doc,
        prompt_chars=len(trimmed_request),
        doc_chars=len(sampled_text),
        is_fallback=bool(result.get("is_fallback")),
        wall_ms=round((time.perf_counter() - t0) * 1000.0, 1),
    )
    return result


_SKETCH_RECOGNIZE_PROMPT = """Identify the hand-drawn diagram shape or technical symbol in this black-and-white sketch.
Reply with ONLY a single valid JSON object (no markdown fences, no prose):
{
  "guessed_name": "Short Human Shape Name (1-4 words)",
  "search_keywords": ["keyword1", "keyword2", "keyword3"],
  "suggested_shape_ids": ["id1", "id2"],
  "reconstructed_svg": "<path d='...' fill='none' stroke='var(--vm-node-stroke)' stroke-width='2.5'/>"
}

Choose from or match against these canonical VoxMind shape IDs when applicable:
arrow.right, arrow.left, arrow.up, arrow.down, arrow.bidirectional, arrow.filled_right, arrow.block_right, arrow.curved_right, arrow.bent_right, arrow.uturn, arrow.cycle,
basic.square_rect, basic.rounded_rect, basic.circle, basic.ellipse, basic.triangle, basic.pentagon, basic.hexagon, basic.octagon, basic.star, basic.cube, basic.cross, basic.callout, basic.cloud, basic.folder,
flowchart.process, flowchart.decision, flowchart.terminator, flowchart.document, flowchart.data, flowchart.preparation, flowchart.subprocess, flowchart.delay,
db.cylinder, db.disk_storage, erd.table, erd.entity, erd.attribute, erd.relationship,
bpmn.start, bpmn.intermediate, bpmn.end, bpmn.task, bpmn.gateway_xor, bpmn.gateway_and, bpmn.data_store,
c4.person, c4.system, c4.container, c4.database,
dfd.process_gs, dfd.datastore_gs,
uml.class, uml.interface, uml.actor, uml.use_case, uml.component, uml.node, uml.package,
cs.array, cs.linked_node, cs.tree_node, cs.stack, cs.queue, cs.hash_table, cs.neural_layer,
net.router, net.switch, net.firewall, net.load_balancer, net.server, net.cloud, net.k8s_pod,
ui.browser, ui.mobile, ui.button_primary, sysml.block.

Only include "reconstructed_svg" if the sketch is a custom geometric symbol that does not fit any canonical ID above; keep primitives inside a 0 0 100 100 viewBox using stroke="var(--vm-node-stroke)" and fill="none" or fill="var(--vm-node-fill)". Otherwise omit or set "reconstructed_svg" to null.

JSON:"""

_ALLOWED_SVG_TAGS = frozenset({
    "path",
    "rect",
    "circle",
    "ellipse",
    "line",
    "polygon",
    "polyline",
    "g",
})


def _sanitize_reconstructed_svg(raw: Any) -> str | None:
    """Validate and clean model-generated inner SVG markup inside a 0..100 box."""
    if not isinstance(raw, str):
        return None
    cleaned = raw.strip()
    if not cleaned or len(cleaned) > 7500:
        return None
    # Strip outer <svg ...>...</svg> wrapper if the model emitted one
    cleaned = re.sub(r"^\s*<svg\b[^>]*>", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"</svg>\s*$", "", cleaned, flags=re.IGNORECASE).strip()
    if not cleaned:
        return None
    # Reject active content / external references
    low = cleaned.lower()
    if any(
        bad in low
        for bad in (
            "<script",
            "<foreignobject",
            "<iframe",
            "<image",
            "<use",
            "javascript:",
            "data:text/html",
            "href=",
        )
    ):
        return None
    if re.search(r"\bon[a-z]+\s*=", low):
        return None

    tags = re.findall(r"<\s*/?\s*([a-zA-Z0-9:-]+)", cleaned)
    if not tags or any(tag.lower() not in _ALLOWED_SVG_TAGS for tag in tags):
        return None
    return cleaned


def recognize_diagram_sketch(
    image_base64: str,
    *,
    tier: Tier = Tier.A,
) -> dict[str, Any]:
    """Identify a rough hand-drawn sketch using the local Ollama vision model."""
    spec = registry.resolve(tier, Task.IMAGE_DESCRIPTION)
    if spec.engine is not Engine.OLLAMA or not spec.model:
        raise ValueError("Local vision model unavailable on this hardware tier.")

    raw_b64 = (image_base64 or "").strip()
    if raw_b64.startswith("data:") and "," in raw_b64:
        raw_b64 = raw_b64.split(",", 1)[1].strip()
    try:
        img_bytes = base64.b64decode(raw_b64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Invalid base64 image payload.") from exc

    if not img_bytes or len(img_bytes) > 1_200_000:
        raise ValueError("Sketch image must be between 1 byte and 1.2 MB.")

    ollama_client.require_ready(spec.model)

    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tf:
            tf.write(img_bytes)
            tmp_path = Path(tf.name)
        try:
            raw_resp = ollama_client.generate_with_image(
                spec.model,
                _SKETCH_RECOGNIZE_PROMPT,
                tmp_path,
                temperature=0.25,
            ).strip()
        except TypeError:
            raw_resp = ollama_client.generate_with_image(
                spec.model,
                _SKETCH_RECOGNIZE_PROMPT,
                tmp_path,
            ).strip()
    finally:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass

    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_resp, flags=re.IGNORECASE).strip()
    m = re.search(r"\{[\s\S]*\}", cleaned)
    parsed: dict[str, Any] = {}
    if m:
        try:
            candidate = json.loads(m.group(0))
            if isinstance(candidate, dict):
                parsed = candidate
        except json.JSONDecodeError:
            parsed = {}

    guessed_name = str(parsed.get("guessed_name") or "").strip()[:100]
    if not guessed_name:
        fallback_words = [
            w for w in re.findall(r"[A-Za-z0-9][A-Za-z0-9_-]*", cleaned) if len(w) > 1
        ]
        guessed_name = " ".join(fallback_words[:4]).title() or "Custom Shape"

    raw_kw = parsed.get("search_keywords")
    keywords: list[str] = []
    if isinstance(raw_kw, list):
        for item in raw_kw:
            kw = str(item).strip().lower()
            if kw and kw not in keywords:
                keywords.append(kw[:40])
            if len(keywords) >= 6:
                break
    if not keywords:
        for w in re.findall(r"[a-z0-9]{2,}", guessed_name.lower()):
            if w not in keywords:
                keywords.append(w)
            if len(keywords) >= 6:
                break

    raw_ids = parsed.get("suggested_shape_ids")
    shape_ids: list[str] = []
    if isinstance(raw_ids, list):
        for item in raw_ids:
            sid = str(item).strip()
            if sid and len(sid) <= 100 and sid not in shape_ids:
                shape_ids.append(sid)
            if len(shape_ids) >= 6:
                break

    reconstructed_svg = _sanitize_reconstructed_svg(parsed.get("reconstructed_svg"))

    return {
        "guessed_name": guessed_name,
        "search_keywords": keywords,
        "suggested_shape_ids": shape_ids,
        "reconstructed_svg": reconstructed_svg,
    }
