"""Refine an existing Summarize/Explain output (``refine.py``).

The user issues an instruction ("make this shorter", "add more detail on tides",
"restructure as bullet points") and gets back a complete new version. The thread
of instructions is kept so the model has real conversational context and the user
can see what was asked and how the text changed.

Two rules make this safe rather than a drift machine:

**Re-anchor every turn.** The original extracted text is included in every prompt.
Editing only the previous output would put the model in a closed loop, each round
drifting further from the document until it confidently states things the source
never said. The source is the ground truth for facts; the current version is only
the thing being reshaped.

**Replay instructions, not results.** Each earlier result was replaced by the next
one, so the only result that matters is the current version — passed in full.
Earlier turns therefore contribute just their instructions, which keeps the prompt
roughly flat as the conversation grows instead of stacking whole documents. No
lossy "summarize the old turns" step is needed.

Tier A/B only, exactly like Explain (§8.4): ``sumy`` ranks and extracts existing
sentences and cannot follow an instruction at all, so Tier C is refused with the
same honest message rather than given something that silently does nothing.
"""

from __future__ import annotations

import logging
import time

from app.core.config import settings
from app.core.perf import record_perf
from app.core.tiers import Tier, get_active_profile, has_llm
from app.models.enums import OutputMode
from app.services import token_stream
from app.services.models import ollama_client, registry
from app.services.models.errors import ModelUnavailableError
from app.services.models.registry import Task
from app.services.text_understanding.prompts import (
    REFINE_HISTORY_HEADER,
    REFINE_PROMPT,
)

logger = logging.getLogger(__name__)

REFINE_UNAVAILABLE_MESSAGE = (
    "Refining the text needs a language model that this device tier cannot run. "
    "It is available on higher tiers."
)

_TRUNCATION_NOTE = "\n[... source truncated for length ...]"


class RefineNotAvailableError(RuntimeError):
    """Raised when refinement is requested on a tier with no instruction-following
    model (Tier D / BELOW_MIN) — mirrors ``ExplainNotAvailableError``."""


def refine_available(tier: Tier) -> bool:
    """True on tiers with an instruction-following model (A/B/C)."""
    return has_llm(tier)


def refine_text(
    *,
    source: str,
    current: str,
    instruction: str,
    prior_instructions: list[str],
    tier: Tier,
    mode: OutputMode,
    progress_id: int | None = None,
) -> str:
    """Apply ``instruction`` to ``current``, grounded in ``source``.

    ``prior_instructions`` is the thread's earlier instructions, oldest first;
    only the most recent ``REFINE_MAX_HISTORY_TURNS`` are replayed.
    """
    if not refine_available(tier):
        raise RefineNotAvailableError(REFINE_UNAVAILABLE_MESSAGE)

    instruction = (instruction or "").strip()
    if not instruction:
        raise ValueError("An instruction is required to refine the text.")
    if not (current or "").strip():
        raise ValueError("There is no existing text to refine.")

    spec = registry.resolve(tier, Task.SUMMARIZE)  # A/B → the tier's Gemma tag
    if spec.model is None:  # pragma: no cover - guarded by refine_available
        raise RefineNotAvailableError(REFINE_UNAVAILABLE_MESSAGE)

    prompt = build_prompt(
        source=source,
        current=current,
        instruction=instruction,
        prior_instructions=prior_instructions,
        tier=tier,
    )

    logger.info(
        "Refining %s on tier %s (%d prior instructions, prompt %d chars)",
        mode.value,
        tier.value,
        len(prior_instructions),
        len(prompt),
    )

    # Ollama manages its own model residency, so this follows summarize/explain:
    # verify the model is there, then generate. No sequential loader — that is for
    # in-process engines (OCR, TTS), not the local Ollama server.
    t0 = time.perf_counter()
    ollama_client.require_ready(spec.model)
    prof_kwargs = ollama_client.profile_kwargs_for(tier)
    ctx = prof_kwargs.get(
        "num_ctx",
        ollama_client.recommended_num_ctx(spec.model, len(prompt), tier=tier),
    )
    if progress_id is not None and token_stream.is_active(progress_id):
        try:
            result = ollama_client.generate_text_streamed(
                spec.model,
                prompt,
                lambda delta: token_stream.publish(progress_id, delta),
                temperature=0.3,
                num_ctx=ctx,
                keep_alive=prof_kwargs.get("keep_alive"),
                num_thread=prof_kwargs.get("num_thread"),
            ).strip()
        except TypeError:
            result = ollama_client.generate_text_streamed(
                spec.model,
                prompt,
                lambda delta: token_stream.publish(progress_id, delta),
                num_ctx=ctx,
                keep_alive=prof_kwargs.get("keep_alive"),
                num_thread=prof_kwargs.get("num_thread"),
            ).strip()
    else:
        try:
            result = ollama_client.generate_text(
                spec.model,
                prompt,
                temperature=0.3,
                num_ctx=ctx,
                keep_alive=prof_kwargs.get("keep_alive"),
                num_thread=prof_kwargs.get("num_thread"),
            ).strip()
        except TypeError:
            result = ollama_client.generate_text(
                spec.model,
                prompt,
                num_ctx=ctx,
                keep_alive=prof_kwargs.get("keep_alive"),
                num_thread=prof_kwargs.get("num_thread"),
            ).strip()

    record_perf(
        "refine",
        model=spec.model,
        tier=tier.value,
        num_ctx=ctx,
        mode=mode.value,
        chars=len(prompt),
        wall_ms=round((time.perf_counter() - t0) * 1000.0, 1),
    )

    if not result:
        raise ModelUnavailableError(
            "The model returned nothing for that instruction. Please try rephrasing it."
        )
    return result


def build_prompt(
    *,
    source: str,
    current: str,
    instruction: str,
    prior_instructions: list[str],
    tier: Tier | None = None,
) -> str:
    """Assemble the refinement prompt (separated out so it is directly testable)."""
    return REFINE_PROMPT.format(
        source=_anchor(source, tier=tier),
        current=current.strip(),
        history=_history_block(prior_instructions),
        instruction=instruction.strip(),
    )


def _anchor(source: str, tier: Tier | None = None) -> str:
    """The original text, capped cleanly within the adaptive device budget."""
    text = (source or "").strip()
    if not text:
        return "(the original text is unavailable)"
    limit = settings.REFINE_SOURCE_ANCHOR_CHARS
    if limit == 12000 and tier is not None:
        prof_limit = get_active_profile(tier).anchor_chars
        if prof_limit > 0:
            limit = prof_limit
    if len(text) <= limit:
        return text
    return text[:limit].rstrip() + _TRUNCATION_NOTE


def _history_block(prior_instructions: list[str]) -> str:
    """Earlier instructions, oldest first, capped to the most recent N.

    Returns "" for the first turn so the prompt has no empty section.
    """
    kept = [i.strip() for i in prior_instructions if i and i.strip()]
    if not kept:
        return ""

    omitted = 0
    limit = settings.REFINE_MAX_HISTORY_TURNS
    if len(kept) > limit:
        omitted = len(kept) - limit
        kept = kept[-limit:]

    lines = [f"{n}. {text}" for n, text in enumerate(kept, start=omitted + 1)]
    block = REFINE_HISTORY_HEADER + "\n".join(lines) + "\n"
    if omitted:
        block += f"({omitted} earlier instruction(s) omitted.)\n"
    return block + "\n"
