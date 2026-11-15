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


def _call_llm(
    prompt: str,
    tier: Tier | Any = Tier.A,
    temperature: float = 0.3,
    think: bool = False,
) -> str:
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
            for cand in [
                "gemma4:12b",
                "qwen3.5:4b",
                "qwen3.5:9b",
                "gemma3:12b",
                "gemma3:4b",
            ]:
                if cand in installed:
                    model = cand
                    break

        if not model:
            logger.warning("No suitable Ollama model found for tier %s", tier_enum)
            return ""

        ollama_client.require_ready(model)
        if think:
            return ollama_client.generate_text(
                model, prompt, temperature=temperature, think=True
            ).strip()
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

    # Scale document budget by tier context window while keeping latency predictable.
    max_chars = 36000 if tier == Tier.A else 20000
    truncated_text = doc_text[:max_chars]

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
    citations = re.findall(
        r"\[(Slide \d+|Page \d+|Heading:\s*[^\]]+|Section:?\s*[^\]]+)\]",
        answer,
    )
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

    max_chars = 32000 if tier == Tier.A else 16000
    truncated_text = doc_text[:max_chars]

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
4. Keep your reasoning brief and direct; emit the valid JSON immediately once planned.
{avoid_instruction}
DOCUMENT CONTENT:
\"\"\"
{truncated_text}
\"\"\"
JSON:"""

    temp = 0.65 if avoid_items else 0.35
    raw_response = _call_llm(prompt, tier=tier, temperature=temp, think=True)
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

    # Depth-specific prompt tuning
    if depth == "comprehensive":
        truncated_text = doc_text[:28000]
        turn_directive = "- Aim for 20 to 28 spoken turns.\n- Systematically and deeply cover the ENTIRE document from start to finish: break down every major topic, laws, principles, specific technical terms, practical examples, and core exam takeaways."
        depth_title = "Comprehensive Deep Dive"
    elif depth == "custom" and selected_topics:
        truncated_text = doc_text[:28000]
        topics_str = ", ".join(f'"{t}"' for t in selected_topics)
        turn_directive = f"- Aim for 14 to 20 spoken turns.\n- The student specifically requested to focus exclusively on these topics/sections: {topics_str}. Thoroughly explain each of these topics, how they connect, and what students must understand for exams."
        depth_title = "Focused Topic Study"
    else:
        truncated_text = doc_text[:12000]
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
) -> tuple[Any, list[dict[str, Any]], float]:
    """Synthesize Kokoro audio for each dialogue turn and concatenate into a single audio block.
    
    Returns (AudioData, enriched_dialogue_with_timestamps, duration_seconds).
    """
    from app.services.audio.tts.base import AudioData
    from app.services.audio.tts.kokoro import KokoroEngine
    from app.services.audio.audio_file import concatenate

    duo_cfg = VOICE_DUOS.get(duo, VOICE_DUOS["bella_michael"])
    engine = KokoroEngine(voice=duo_cfg.get("Alex", "af_bella"))

    sample_rate = engine.sample_rate
    silence_frames = int(sample_rate * 0.35)  # 350ms natural conversational pause
    silence_bytes = b"\x00\x00" * silence_frames
    silence_audio = AudioData(pcm=silence_bytes, sample_rate=sample_rate)

    parts: list[AudioData] = []
    enriched: list[dict[str, Any]] = []
    current_time = 0.0

    for turn in dialogue:
        speaker = turn.get("speaker", "Alex")
        line = turn.get("line", "").strip()
        if not line:
            continue

        from app.services.audio.speech_text import strip_markdown_for_speech

        spoken_line = strip_markdown_for_speech(
            line, skip_redundant_headings=False, apply_lexicon=True
        )
        if not spoken_line:
            continue
        voice = duo_cfg.get(speaker, "af_bella")
        engine.set_voice(voice)
        turn_audio = engine.synthesize(spoken_line)

        duration = len(turn_audio.pcm) / (sample_rate * 2)  # 16-bit mono = 2 bytes/sample
        start_time = round(current_time, 2)
        end_time = round(current_time + duration, 2)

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


def generate_mermaid_concept_map(doc_text: str, tier: Tier = Tier.A) -> str:
    """Generate a Mermaid.js diagram capturing the core conceptual architecture or workflow."""
    if not doc_text or not doc_text.strip():
        return "flowchart TD\n  Start[Document Input] --> Review[Review Contents]"

    max_chars = 24000 if tier == Tier.A else 14000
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
    cleaned = (raw or "").strip()
    cleaned = re.sub(r"^```(?:mermaid)?\s*", "", cleaned)
    cleaned = re.sub(r"\s*```$", "", cleaned).strip()

    if not cleaned.startswith("flowchart") and not cleaned.startswith("graph") and not cleaned.startswith("mindmap"):
        cleaned = "flowchart TD\n" + cleaned

    # Repair bare quoted literals emitted instead of node IDs (e.g. A --> "Label").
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
