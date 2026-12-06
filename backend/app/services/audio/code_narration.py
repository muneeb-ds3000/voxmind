"""Summarize programming code blocks for text-to-speech audio narration.

Code syntax is unreadable as audio: reading out brackets, underscores, and variable
assignments produces robotic, unlistenable speech ("def underscore underscore init
open paren self close paren").

Solution B divides code narration across the hardware tiers:
* Tier A & Tier B: A local instruction-following model (Ollama Gemma) produces a
  natural 1-to-2 sentence plain-English spoken explanation of what the code does,
  which is spoken smoothly in place of the code syntax.
* Tier C: Pure deterministic path (no LLM). The audio skips the code with a brief
  cue ("Code block: 15 lines of Python code, skipped for audio.") and automatically
  adds the code block's lines to the reader's muted set, so they appear muted
  on screen with the speaker icon.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re

from app.core.tiers import Tier, has_llm
from app.models.processed_content import ProcessedContent
from app.services.audio import heading_labels, narration_prefs
from app.services.extraction.typography import normalise
from app.services.models import ollama_client

logger = logging.getLogger(__name__)

CODE_BLOCK_RE = re.compile(
    r"```(?P<lang>[A-Za-z0-9_+-]*)[ \t]*\n(?P<code>[\s\S]*?)\n[ \t]*```"
)


def extract_code_blocks(text: str) -> list[tuple[str, str]]:
    """Return all (lang, code) fenced code blocks found in text."""
    if not text or "```" not in text:
        return []
    return [
        (m.group("lang").strip().lower(), m.group("code"))
        for m in CODE_BLOCK_RE.finditer(text)
    ]

PROMPT_TEMPLATE = """You prepare study notes for a text-to-speech audio reader.
Summarize what this programming code does in 1 or 2 plain spoken English sentences.
NEVER read code syntax, symbols, punctuation, or variable names.
Explain its purpose clearly so a listener understands what the code accomplishes.

Code ({lang}):
{code}

Spoken summary:"""


def _load_cache(pc: ProcessedContent | None) -> dict[str, str]:
    if pc is None or not pc.narration_labels:
        return {}
    try:
        data = json.loads(pc.narration_labels)
        if isinstance(data, dict):
            return data.get("code_summaries", {})
    except (ValueError, TypeError):
        pass
    return {}


def _save_cache(pc: ProcessedContent | None, cache: dict[str, str]) -> None:
    if pc is None:
        return
    try:
        data = json.loads(pc.narration_labels) if pc.narration_labels else {}
        if not isinstance(data, dict):
            data = {}
        data["code_summaries"] = cache
        pc.narration_labels = json.dumps(data)
    except Exception:
        logger.debug("Could not cache code summaries in narration_labels", exc_info=True)


def _deterministic_summary(code: str, lang: str, *, tier_c: bool = False) -> str:
    lines = [l for l in code.splitlines() if l.strip()]
    count = len(lines)
    language = lang.capitalize() if lang else "programming"

    # Identify classes or functions defined in the block
    entities: list[str] = []
    for line in lines:
        m = re.search(r"\b(?:class|def|function|interface)\s+([A-Za-z0-9_]+)", line)
        if m and m.group(1) not in entities:
            entities.append(m.group(1))

    if tier_c:
        if entities:
            return f"Code block defining {', '.join(entities[:3])}: {count} lines of {language} code, skipped for audio."
        return f"Code block: {count} lines of {language} code, skipped for audio."

    if entities:
        return f"This code defines {', '.join(entities[:3])} in {language}."
    return f"This is an example code block with {count} lines of {language} code."


def _clean_spoken_summary(raw: str) -> str:
    text = raw.strip()
    # Strip conversational LLM prefixes
    text = re.sub(
        r"^(?:here(?:'s| is) (?:a )?(?:spoken )?summary:?|in summary:?|this code:)\s*",
        "",
        text,
        flags=re.IGNORECASE,
    ).strip()
    # Strip quotes if wrapped
    if (text.startswith('"') and text.endswith('"')) or (text.startswith("'") and text.endswith("'")):
        text = text[1:-1].strip()
    if text and not text.endswith((".", "!", "?")):
        text += "."
    return text


def summarize_code_block(
    code: str,
    lang: str,
    tier: Tier,
    cached: dict[str, str],
    *,
    mode: str = "ai",
) -> str:
    """Return a spoken English sentence explaining what the code accomplishes."""
    if mode == "fast":
        # Never overwrite the raw `code_hash` AI cache with deterministic cues so
        # toggling back to "ai" generates real spoken explanations.
        return _deterministic_summary(code, lang, tier_c=False)

    code_hash = hashlib.sha256(code.strip().encode("utf-8")).hexdigest()
    if code_hash in cached:
        return cached[code_hash]

    if not has_llm(tier):
        summary = _deterministic_summary(code, lang, tier_c=True)
        cached[code_hash] = summary
        return summary

    model = heading_labels.model_for(tier)
    if not model:
        summary = _deterministic_summary(code, lang, tier_c=False)
        cached[code_hash] = summary
        return summary

    try:
        ollama_client.require_ready(model)
        # Limit prompt size for very long code listings
        code_snippet = code.strip()
        if len(code_snippet) > 1500:
            code_snippet = code_snippet[:1500] + "\n# ... (remaining lines truncated)"
        prompt = PROMPT_TEMPLATE.format(lang=lang or "programming", code=code_snippet)
        prof_kwargs = ollama_client.profile_kwargs_for(tier)
        raw_reply = ollama_client.generate_text(
            model,
            prompt,
            temperature=0.2,
            num_ctx=prof_kwargs.get(
                "num_ctx",
                ollama_client.recommended_num_ctx(model, len(prompt), tier=tier),
            ),
            keep_alive=prof_kwargs.get("keep_alive"),
            num_thread=prof_kwargs.get("num_thread"),
        )
        summary = _clean_spoken_summary(raw_reply)
        if not summary:
            summary = _deterministic_summary(code, lang, tier_c=False)
    except Exception:
        logger.info("Ollama code summarization unavailable; falling back to deterministic cue.", exc_info=True)
        return _deterministic_summary(code, lang, tier_c=False)

    cached[code_hash] = summary
    return summary


BATCH_PROMPT_TEMPLATE = """You prepare study notes for a text-to-speech audio reader.
Summarize what each of the {count} code blocks below does in 1 or 2 plain spoken English sentences.
NEVER read code syntax, symbols, punctuation, or variable names.
Return ONLY a valid JSON array of {count} strings in the exact same order, with no markdown fences or extra text.

{blocks}

JSON array:"""


def _batch_summarize_uncached(
    blocks: list[tuple[str, str]],
    tier: Tier,
    cached: dict[str, str],
) -> None:
    """Populate ``cached`` for >=2 uncached code blocks in one batched LLM call per 8 blocks."""
    if not has_llm(tier):
        return
    model = heading_labels.model_for(tier)
    if not model:
        return

    uncached: list[tuple[str, str, str]] = []
    seen_hashes: set[str] = set()
    for lang, code in blocks:
        code_hash = hashlib.sha256(code.strip().encode("utf-8")).hexdigest()
        if code_hash in cached or code_hash in seen_hashes:
            continue
        seen_hashes.add(code_hash)
        snippet = code.strip()
        if len(snippet) > 1200:
            snippet = snippet[:1200] + "\n# ... (remaining lines truncated)"
        uncached.append((code_hash, lang or "programming", snippet))

    if len(uncached) < 2:
        return

    batch_size = 8
    try:
        ollama_client.require_ready(model)
    except Exception:
        logger.info("Ollama unavailable for batched code narration; individual fallback will handle.", exc_info=True)
        return

    for start in range(0, len(uncached), batch_size):
        chunk = uncached[start : start + batch_size]
        rendered_blocks = "\n\n".join(
            f"Block {idx + 1} ({lang}):\n{snippet}"
            for idx, (_, lang, snippet) in enumerate(chunk)
        )
        prompt = BATCH_PROMPT_TEMPLATE.format(count=len(chunk), blocks=rendered_blocks)
        try:
            prof_kwargs = ollama_client.profile_kwargs_for(tier)
            raw_reply = ollama_client.generate_text(
                model,
                prompt,
                temperature=0.2,
                num_ctx=prof_kwargs.get(
                    "num_ctx",
                    ollama_client.recommended_num_ctx(model, len(prompt), tier=tier),
                ),
                keep_alive=prof_kwargs.get("keep_alive"),
                num_thread=prof_kwargs.get("num_thread"),
            )
            cleaned = re.sub(r"^```(?:json)?\s*", "", raw_reply.strip())
            cleaned = re.sub(r"\s*```$", "", cleaned).strip()
            lbracket = cleaned.find("[")
            rbracket = cleaned.rfind("]")
            if lbracket == -1 or rbracket <= lbracket:
                continue
            parsed = json.loads(cleaned[lbracket : rbracket + 1])
            if not isinstance(parsed, list):
                continue
            for (code_hash, _, _), item in zip(chunk, parsed):
                if isinstance(item, str):
                    spoken = _clean_spoken_summary(item)
                    if spoken:
                        cached[code_hash] = spoken
        except Exception:
            logger.info("Batched code narration parse/call failed; remaining blocks fall back individually.", exc_info=True)


def prepare_code_for_speech(
    text: str | None,
    tier: Tier,
    pc: ProcessedContent | None = None,
    *,
    mode: str = "ai",
) -> str:
    """Replace fenced code blocks with natural spoken descriptions for audio TTS.

    For Tier C (or Tier D), also marks the raw lines of the code block in the
    muted set so they render with the speaker-mute icon in the UI. When
    ``mode == "fast"``, returns deterministic cues immediately without LLM calls
    and without modifying the cached AI summaries.
    """
    if not text or "```" not in text:
        return text or ""

    cached = _load_cache(pc)
    cache_dirty = False
    tier_c_muted_lines: list[str] = []

    blocks = extract_code_blocks(text)
    if mode != "fast" and len(blocks) >= 2:
        before_count = len(cached)
        _batch_summarize_uncached(blocks, tier, cached)
        if len(cached) > before_count:
            cache_dirty = True

    def _replace_block(match: re.Match) -> str:
        nonlocal cache_dirty
        lang = match.group("lang").strip().lower()
        code = match.group("code")
        code_hash = hashlib.sha256(code.strip().encode("utf-8")).hexdigest()
        before_val = cached.get(code_hash)
        summary = summarize_code_block(code, lang, tier, cached, mode=mode)
        if mode != "fast" and cached.get(code_hash) != before_val:
            cache_dirty = True

        if not has_llm(tier):
            for line in code.splitlines():
                l = line.strip()
                if l:
                    tier_c_muted_lines.append(l)

        return f"\n\n{summary}\n\n"

    result = CODE_BLOCK_RE.sub(_replace_block, text)

    if cache_dirty and pc is not None:
        _save_cache(pc, cached)

    if tier_c_muted_lines and pc is not None:
        current_muted = narration_prefs.muted_lines(pc)
        new_muted = current_muted | {normalise(l) for l in tier_c_muted_lines}
        narration_prefs.set_muted_lines(pc, list(new_muted))

    return result
