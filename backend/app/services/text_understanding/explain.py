"""Explain (``explain.py``, FR-13) — rewrite in simple, plain language.

Explain is DISTINCT from Summarize: it keeps all the meaning but rewrites the
content in everyday words for someone with no background. Engine per tier (§8.4):

* **Tier A/B/C (LLM):** preprocess → chunk → Ollama LLM with the Explain prompt. For
  multiple chunks each is explained and the results are concatenated in order
  (no reduce step — kept simple per the brief).
* **Tier D / BELOW_MIN:** **not available** — an instruction-following LLM is
  required and extractive ``sumy`` can only pull existing sentences, not rewrite
  them. ``explain_text`` raises ``ExplainNotAvailableError``.

The endpoint blocks unsupported tiers with a 400 before scheduling; the pipeline
also guards it as defense-in-depth. The LLM seam (``ollama_client``) is mockable.
"""

from __future__ import annotations

import logging

from app.core.tiers.tier import Tier
from app.services.models import ollama_client, registry
from app.services.models.registry import Engine, Task
from app.services import job_progress, token_stream
from app.services.text_understanding import chunker, preprocess
from app.services.text_understanding.prompts import EXPLAIN_PROMPT, build_explain_prompt

logger = logging.getLogger(__name__)

# Sanitized, user-facing message when Explain is requested on an unsupported tier.
EXPLAIN_UNAVAILABLE_MESSAGE = "Explain is not available on this device tier."


class ExplainNotAvailableError(RuntimeError):
    """Explain requested on a tier with no instruction-following LLM (Tier C).

    Carries a short, user-facing message (never a stack trace). The endpoint
    surfaces this as a clear rejection; the pipeline records it without failing
    the record (the content stays available for Summarize / Full Text).
    """


def explain_text(
    text: str,
    tier: Tier,
    progress_id: int | None = None,
    profile: str = "intuitive_analogies",
    complexity: str = "beginner",
) -> str:
    """Explain ``text`` for ``tier`` in plain language (Tiers A/B only).

    Raises ``ExplainNotAvailableError`` on Tier C / BELOW_MIN. Result is written
    to ``ProcessedContent.explanation`` by the pipeline.
    """
    spec = registry.resolve(tier, Task.EXPLAIN)
    if spec.engine is not Engine.OLLAMA or not spec.model:
        raise ExplainNotAvailableError(EXPLAIN_UNAVAILABLE_MESSAGE)

    cleaned = preprocess.clean_text(text)
    with chunker.tier_chunk_scope(tier):
        return _explain_llm(cleaned, spec.model, progress_id, profile, complexity, tier=tier)


def _explain_llm(
    text: str,
    model: str,
    progress_id: int | None = None,
    profile: str = "intuitive_analogies",
    complexity: str = "beginner",
    *,
    tier: Tier | None = None,
) -> str:
    chunks = chunker.chunk_text(text)
    ollama_client.require_ready(model)

    # One chunk keeps total=1 (indeterminate UI bar) while recording real
    # elapsed/finished timing so the completion badge displays cleanly.
    if progress_id is not None:
        job_progress.configure(progress_id, "Explaining", total=max(1, len(chunks)))

    parts = []
    total_chunks = len(chunks)
    for chunk_idx, chunk in enumerate(chunks, start=1):
        # Every chunk's output ends up in the result, so all of it streams.
        parts.append(
            _generate(
                model,
                build_explain_prompt(
                    chunk,
                    profile=profile,
                    complexity=complexity,
                    chunk_index=chunk_idx if total_chunks > 1 else None,
                    total_chunks=total_chunks if total_chunks > 1 else None,
                ),
                progress_id,
                tier=tier,
            )
        )
        if progress_id is not None:
            job_progress.advance(progress_id)

    return "\n\n".join(part for part in parts if part).strip()


def _generate(model: str, prompt: str, stream_id: int | None, *, tier: Tier | None = None) -> str:
    """Generate, streaming to any watching client when there is one to watch.

    The returned text is what gets persisted either way; the stream is purely a
    view of it arriving.
    """
    prof_kwargs = ollama_client.profile_kwargs_for(tier)
    ctx = prof_kwargs.get("num_ctx", ollama_client.recommended_num_ctx(model, len(prompt), tier=tier))
    if stream_id is None or not token_stream.is_active(stream_id):
        return ollama_client.generate_text(
            model,
            prompt,
            num_ctx=ctx,
            keep_alive=prof_kwargs.get("keep_alive"),
            num_thread=prof_kwargs.get("num_thread"),
        ).strip()
    return ollama_client.generate_text_streamed(
        model,
        prompt,
        lambda delta: token_stream.publish(stream_id, delta),
        num_ctx=ctx,
        keep_alive=prof_kwargs.get("keep_alive"),
        num_thread=prof_kwargs.get("num_thread"),
    )
