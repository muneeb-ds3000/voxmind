"""Inline selection AI rewrite service (``rewrite.py``).

Rewrites a highlighted excerpt in place — for example to fix OCR artifacts,
simplify dense phrasing, shorten wordiness, or expand with clearer examples —
while anchoring on the full document source and immediate surrounding lines so
the rewritten snippet drops cleanly back into the document without drifting off
topic or altering factual meaning.
"""

from __future__ import annotations

import logging
import re

from app.core.tiers.tier import Tier
from app.models.enums import OutputMode
from app.services.models import ollama_client, registry
from app.services.models.errors import ModelUnavailableError
from app.services.models.registry import Task
from app.services.text_understanding.refine import (
    REFINE_UNAVAILABLE_MESSAGE,
    _anchor,
    refine_available,
)

logger = logging.getLogger(__name__)

_MODE_LABEL = {
    OutputMode.FULL_TEXT: "extracted study document",
    OutputMode.SUMMARIZE: "document summary",
    OutputMode.EXPLAIN: "plain-language explanation",
}


def build_rewrite_prompt(
    *,
    source: str,
    selection: str,
    instruction: str,
    mode: OutputMode,
    tier: Tier | None = None,
    context_before: str | None = None,
    context_after: str | None = None,
) -> str:
    """Assemble a tightly scoped prompt for rewriting a selected excerpt."""
    before = (context_before or "").strip()
    after = (context_after or "").strip()
    neighbor_lines: list[str] = []
    if before:
        neighbor_lines.append(f"TEXT IMMEDIATELY BEFORE SELECTION:\n{before}")
    if after:
        neighbor_lines.append(f"TEXT IMMEDIATELY AFTER SELECTION:\n{after}")
    neighbors = "\n\n".join(neighbor_lines)
    if neighbors:
        neighbors = f"\n{neighbors}\n"

    return (
        f"You are editing a selected excerpt from a {_MODE_LABEL[mode]}.\n"
        "Rewrite ONLY the SELECTED EXCERPT according to the USER INSTRUCTION.\n"
        "Strict rules:\n"
        "1. Return ONLY the rewritten replacement text with no preamble, explanation, "
        "or surrounding quotation marks.\n"
        "2. Stay factually faithful to the ORIGINAL DOCUMENT SOURCE and fit seamlessly "
        "with the surrounding text.\n"
        "3. Preserve existing Markdown structure (headings, lists, code formatting, bold) "
        "unless the instruction specifically asks to change formatting.\n\n"
        "ORIGINAL DOCUMENT SOURCE:\n"
        f"{_anchor(source, tier=tier)}\n"
        f"{neighbors}\n"
        "SELECTED EXCERPT TO REWRITE:\n"
        f"<<<\n{selection.strip()}\n>>>\n\n"
        f"USER INSTRUCTION: {instruction.strip()}\n\n"
        "REWRITTEN EXCERPT:"
    )


def _clean_model_output(raw: str, original: str) -> str:
    """Strip common wrapper delimiters a chat model might add around a snippet."""
    cleaned = (raw or "").strip()
    if cleaned.startswith("<<<") and cleaned.endswith(">>>"):
        cleaned = cleaned[3:-3].strip()
    # Strip enclosing markdown code fences only if the original was not fenced.
    if not original.strip().startswith("```"):
        fence = re.match(r"^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n```$", cleaned)
        if fence:
            cleaned = fence.group(1).strip()
    # Strip symmetric quote wrappers if the original itself wasn't quoted.
    if (
        len(cleaned) >= 2
        and cleaned[0] == cleaned[-1]
        and cleaned[0] in ('"', "'")
        and not (original.strip().startswith(cleaned[0]) and original.strip().endswith(cleaned[0]))
    ):
        cleaned = cleaned[1:-1].strip()
    return cleaned


def rewrite_selection(
    *,
    source: str,
    selection: str,
    instruction: str,
    mode: OutputMode,
    tier: Tier,
    context_before: str | None = None,
    context_after: str | None = None,
) -> str:
    """Rewrite ``selection`` using the tier's local instruction-following model."""
    from app.services.text_understanding.refine import RefineNotAvailableError

    if not refine_available(tier):
        raise RefineNotAvailableError(REFINE_UNAVAILABLE_MESSAGE)

    cleaned_selection = (selection or "").strip()
    cleaned_instruction = (instruction or "").strip()
    if not cleaned_selection:
        raise ValueError("Select a non-empty passage to rewrite.")
    if not cleaned_instruction:
        raise ValueError("An instruction is required to rewrite the selection.")

    spec = registry.resolve(tier, Task.SUMMARIZE)
    if spec.model is None:  # pragma: no cover - guarded by refine_available
        raise RefineNotAvailableError(REFINE_UNAVAILABLE_MESSAGE)

    prompt = build_rewrite_prompt(
        source=source,
        selection=cleaned_selection,
        instruction=cleaned_instruction,
        mode=mode,
        tier=tier,
        context_before=context_before,
        context_after=context_after,
    )

    logger.info(
        "Rewriting %d-char %s selection on tier %s",
        len(cleaned_selection),
        mode.value,
        tier.value,
    )

    ollama_client.require_ready(spec.model)
    prof_kwargs = ollama_client.profile_kwargs_for(tier)
    raw = ollama_client.generate_text(
        spec.model,
        prompt,
        temperature=0.25,
        num_ctx=prof_kwargs.get(
            "num_ctx",
            ollama_client.recommended_num_ctx(spec.model, len(prompt), tier=tier),
        ),
        keep_alive=prof_kwargs.get("keep_alive"),
        num_thread=prof_kwargs.get("num_thread"),
    )
    rewritten = _clean_model_output(raw, cleaned_selection)
    if not rewritten:
        raise ModelUnavailableError(
            "The model returned an empty rewrite. Please try a clearer instruction."
        )
    return rewritten
