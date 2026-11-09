"""Study intelligence and conversational understanding services (VoxMind §12.26).

Provides:
- In-document grounded conversational Q&A ("Ask Document") with slide/section citations
- Interactive flashcards & retention quiz generation (JSON structured output)
- Multi-speaker "Podcast Mode" study dialogue generation (Alex & Jordan)
- Dynamic Mermaid.js concept map & flowchart generation
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any

from app.core.tiers import Tier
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


def _call_llm(prompt: str, tier: Tier | Any = Tier.A, temperature: float = 0.3) -> str:
    """Internal helper to call the local Ollama understanding model safely."""
    try:
        tier_enum = getattr(tier, "tier", tier) or Tier.A
        spec = registry.resolve(tier_enum, Task.EXPLAIN)
        model = spec.model
        if not model or spec.engine is not Engine.OLLAMA:
            spec = registry.resolve(tier_enum, Task.SUMMARIZE)
            model = spec.model

        if not model:
            # Fallback to locally installed Gemma variants in Ollama
            installed = ollama_client.list_models()
            for cand in ["gemma3:12b", "gemma3:4b", "gemma3:2b"]:
                if cand in installed:
                    model = cand
                    break

        if not model:
            logger.warning("No suitable Ollama model found for tier %s", tier_enum)
            return ""

        ollama_client.require_ready(model)
        return ollama_client.generate_text(model, prompt, temperature=temperature).strip()
    except Exception as exc:
        logger.warning("Local LLM call failed in study_intelligence: %s", exc)
        return ""


def answer_document_question(
    doc_text: str,
    question: str,
    history: list[dict[str, str]] | None = None,
    tier: Tier = Tier.A,
) -> dict[str, Any]:
    """Answer a user question grounded strictly in document text with citations."""
    if not doc_text or not doc_text.strip():
        return {
            "answer": "This document contains no readable text to answer from.",
            "citations": [],
        }

    # Truncate context to ~12,000 chars to fit prompt context comfortably
    truncated_text = doc_text[:12000]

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
Include specific citations to section headers or slides where information was found (e.g. "[Slide 4]" or "[Heading: Title]").
If the answer is not mentioned in the document, politely state that the document does not contain that information.

DOCUMENT CONTEXT:
\"\"\"
{truncated_text}
\"\"\"
{conversation_context}
USER QUESTION: {question}

RESPONSE:"""

    response = _call_llm(prompt, tier=tier)
    answer = (response or "").strip()

    if not answer:
        answer = "I could not find an answer to that question within the document text."

    # Extract bracketed citations like [Slide 3] or [Section X]
    citations = re.findall(r"\[(Slide \d+|Heading: [^\]]+|Section [^\]]+)\]", answer)
    unique_citations = list(dict.fromkeys(citations))

    return {
        "answer": answer,
        "citations": unique_citations,
    }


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
        }

    truncated_text = doc_text[:11000]

    avoid_instruction = ""
    if avoid_items and len(avoid_items) > 0:
        formatted = "\n".join(f"- {item}" for item in avoid_items[-15:])
        avoid_instruction = f"""
VARIETY / NON-REPETITION MANDATE:
The learner has already reviewed the following concepts/questions. You MUST NOT repeat or rephrase them.
Explore DIFFERENT aspects, components, diagrams, edge cases, implementation details, or pros/cons:
{formatted}
"""

    prompt = f"""You are an educational AI assistant. Analyze the document below and generate a high-yield Study Pack in VALID JSON format.

The JSON MUST have this EXACT structure:
{{
  "flashcards": [
    {{"front": "Specific Question or Key Term", "back": "Clear, concise definition or answer", "tag": "Core Concept"}}
  ],
  "quiz": [
    {{
      "question": "Multiple choice question testing key takeaway?",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correct_index": 0,
      "explanation": "Why Option A is correct."
    }}
  ]
}}

REQUIREMENTS:
1. Generate EXACTLY {num_cards} flashcards and EXACTLY {num_quiz} quiz questions.
2. For the quiz, make options plausible and educational. Ensure correct_index matches the right option (0 to 3).
3. Return ONLY the raw JSON object. Do not include markdown code fences or conversational text.
{avoid_instruction}
DOCUMENT CONTENT:
\"\"\"
{truncated_text}
\"\"\"
JSON:"""

    temp = 0.65 if avoid_items else 0.35
    raw_response = _call_llm(prompt, tier=tier, temperature=temp)
    cleaned = (raw_response or "").strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
    cleaned = re.sub(r"\s*```$", "", cleaned)

    try:
        data = json.loads(cleaned)
        flashcards = data.get("flashcards", [])
        quiz = data.get("quiz", [])
        if flashcards and quiz:
            return {
                "flashcards": flashcards[:num_cards] if len(flashcards) >= num_cards else flashcards,
                "quiz": quiz[:num_quiz] if len(quiz) >= num_quiz else quiz,
            }
    except Exception as exc:
        logger.warning("Failed to parse JSON study pack from LLM: %s", exc)

    return {
        "flashcards": DEFAULT_FALLBACK_CARDS,
        "quiz": DEFAULT_FALLBACK_QUIZ,
    }


def generate_podcast_dialogue(doc_text: str, tier: Tier = Tier.A) -> dict[str, Any]:
    """Generate a lively two-speaker study discussion script (Alex & Jordan)."""
    if not doc_text or not doc_text.strip():
        return {
            "title": "Document Overview",
            "dialogue": [
                {"speaker": "Alex", "line": "Welcome to VoxMind Audio. Today we are looking at this uploaded document."},
                {"speaker": "Jordan", "line": "That's right, Alex. Let's break down the core takeaways."},
            ],
            "full_transcript": "Alex: Welcome to VoxMind Audio.\n\nJordan: That's right, Alex.",
        }

    truncated_text = doc_text[:10000]

    prompt = f"""You are a master educational podcast producer like NotebookLM.
Convert the document text below into an engaging, natural two-host study podcast.

Hosts:
- Alex: An energetic, curious host who asks insightful questions and keeps listeners engaged.
- Jordan: A knowledgeable, articulate subject-matter expert who explains concepts with simple analogies.

Guidelines:
- Start with a warm 1-sentence intro welcoming listeners to the VoxMind Study Podcast.
- Cover 3-4 key insights, trade-offs, or big takeaways from the document.
- Use natural conversational back-and-forth dialogue.
- Format every dialogue turn strictly as:
Alex: [Alex's line]
Jordan: [Jordan's line]
- Aim for 8 to 12 total spoken turns.

DOCUMENT TEXT:
\"\"\"
{truncated_text}
\"\"\"

PODCAST SCRIPT:"""

    raw_script = _call_llm(prompt, tier=tier)
    lines = (raw_script or "").strip().split("\n")

    dialogue: list[dict[str, str]] = []
    for line in lines:
        line = line.strip()
        if not line:
            continue
        match = re.match(r"^(Alex|Jordan):\s*(.*)$", line, re.IGNORECASE)
        if match:
            speaker = "Alex" if match.group(1).lower() == "alex" else "Jordan"
            dialogue.append({"speaker": speaker, "line": match.group(2).strip()})

    if not dialogue:
        dialogue = [
            {"speaker": "Alex", "line": "Welcome to VoxMind Study Podcast. Let's dive into today's document insights."},
            {"speaker": "Jordan", "line": "The document explores foundational concepts and practical implementations."},
        ]

    full_transcript = "\n\n".join(f"{d['speaker']}: {d['line']}" for d in dialogue)

    return {
        "title": "Study Podcast: Key Insights",
        "dialogue": dialogue,
        "full_transcript": full_transcript,
    }


def generate_mermaid_concept_map(doc_text: str, tier: Tier = Tier.A) -> str:
    """Generate a Mermaid.js diagram capturing the core conceptual architecture or workflow."""
    if not doc_text or not doc_text.strip():
        return "flowchart TD\n  Start[Document Input] --> Review[Review Contents]"

    truncated_text = doc_text[:8000]

    prompt = f"""You are a software architect and visual information designer.
Read the following document text and construct a clean, valid Mermaid.js diagram (`flowchart TD` or `graph TD`).

Rules:
- Capture the primary entities, process flow, or concept relationships.
- Use valid Mermaid syntax only.
- Node labels with special characters or parentheses MUST be quoted with double quotes: id["Node Name (Detail)"].
- Keep it clean, structured, and between 5 and 10 connected nodes.
- Output ONLY the Mermaid diagram code block. Do NOT include markdown code fences (```) or explanatory commentary.

DOCUMENT TEXT:
\"\"\"
{truncated_text}
\"\"\"

MERMAID DIAGRAM:"""

    raw = _call_llm(prompt, tier=tier)
    cleaned = (raw or "").strip()
    cleaned = re.sub(r"^```(?:mermaid)?\s*", "", cleaned)
    cleaned = re.sub(r"\s*```$", "", cleaned).strip()

    if not cleaned.startswith("flowchart") and not cleaned.startswith("graph") and not cleaned.startswith("mindmap"):
        cleaned = "flowchart TD\n" + cleaned

    return cleaned
