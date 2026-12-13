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
import time

from app.core.perf import record_perf
from app.core.tiers.tier import Tier
from app.services.models import ollama_client, registry
from app.services.models.registry import Engine, Task
from app.services import checkpoints, job_progress, token_stream
from app.services.text_understanding import chunker, preprocess
from app.services.text_understanding.prompts import (
    EXPLAIN_PROMPT,
    build_document_outline_anchor,
    build_explain_prompt,
)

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


def _estimate_tokens(text: str) -> int:
    if not text:
        return 0
    return max(len(text) // 4 + 1, int(len(text.split()) * 1.32))


def _explain_num_predict(chunk: str, *, num_ctx: int, prompt: str) -> int:
    """Safe bounded output token cap per Explain chunk (prevents runaway loops)."""
    prompt_toks = _estimate_tokens(prompt)
    avail = max(512, int(num_ctx or 8192) - prompt_toks - 128)
    raw = max(1024, min(6144, round(len(chunk.split()) * 3.2)))
    return min(raw, avail)


def _extract_continuity_tail(previous_output: str, max_chars: int = 260) -> str:
    """Extract the last heading + final 1-2 lines (~60 tokens) for seamless multi-chunk Explain."""
    text = (previous_output or "").strip()
    if not text:
        return ""
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    if not lines:
        return ""
    last_heading = ""
    for ln in reversed(lines):
        if ln.startswith("#"):
            last_heading = ln[:90]
            break
    body_lines = [ln for ln in lines if not ln.startswith("#")]
    tail_body = " ".join(body_lines[-2:]) if body_lines else lines[-1]
    if len(tail_body) > max_chars - (len(last_heading) + 2 if last_heading else 0):
        avail = max(80, max_chars - (len(last_heading) + 2 if last_heading else 0))
        tail_body = "..." + tail_body[-avail:].lstrip()
    return f"{last_heading}\n{tail_body}".strip() if last_heading else tail_body[:max_chars]


def _explain_llm(
    text: str,
    model: str,
    progress_id: int | None = None,
    profile: str = "intuitive_analogies",
    complexity: str = "beginner",
    *,
    tier: Tier | None = None,
) -> str:
    t0 = time.perf_counter()
    chunks = chunker.chunk_text(text)
    ollama_client.require_ready(model)
    prof_kwargs = ollama_client.profile_kwargs_for(tier)
    resolved_ctx = prof_kwargs.get("num_ctx") or ollama_client.num_ctx_for_model(model)

    # One chunk keeps total=1 (indeterminate UI bar) while recording real
    # elapsed/finished timing so the completion badge displays cleanly.
    if progress_id is not None:
        job_progress.configure(progress_id, "Explaining", total=max(1, len(chunks)))

    parts: list[str] = []
    total_chunks = len(chunks)
    outline_anchor = build_document_outline_anchor(text) if total_chunks > 1 else ""
    import hashlib as _hashlib

    cp_hash = (
        checkpoints.compute_params_hash(
            "explain",
            model,
            profile,
            complexity,
            total_chunks,
            _hashlib.sha256(text.encode("utf-8", errors="ignore")).hexdigest()[:16],
        )
        if total_chunks > 1
        else ""
    )
    saved_cp = (
        checkpoints.load_checkpoints(progress_id, "explain", cp_hash)
        if total_chunks > 1
        else {}
    )
    for chunk_idx, chunk in enumerate(chunks, start=1):
        job_progress.raise_if_cancelled(progress_id)
        # Every chunk's output ends up in the result, so all of it streams.
        if (
            chunk_idx > 1
            and progress_id is not None
            and any(parts)
            and token_stream.is_active(progress_id)
        ):
            token_stream.publish(progress_id, "\n\n")
        if total_chunks > 1 and chunk_idx in saved_cp:
            resumed = saved_cp[chunk_idx]
            parts.append(resumed)
            if progress_id is not None and token_stream.is_active(progress_id):
                token_stream.publish(progress_id, resumed)
            if progress_id is not None:
                job_progress.advance(progress_id)
            continue
        prev_tail = _extract_continuity_tail(parts[-1]) if (chunk_idx > 1 and parts) else ""
        chunk_prompt = build_explain_prompt(
            chunk,
            profile=profile,
            complexity=complexity,
            chunk_index=chunk_idx if total_chunks > 1 else None,
            total_chunks=total_chunks if total_chunks > 1 else None,
            outline_anchor=outline_anchor or None,
            previous_tail=prev_tail or None,
        )
        chunk_ctx = prof_kwargs.get(
            "num_ctx",
            ollama_client.recommended_num_ctx(model, len(chunk_prompt), tier=tier),
        )
        part_out = _generate(
            model,
            chunk_prompt,
            progress_id,
            tier=tier,
            num_predict=_explain_num_predict(
                chunk, num_ctx=chunk_ctx, prompt=chunk_prompt
            ),
        )
        parts.append(part_out)
        if total_chunks > 1:
            checkpoints.save_checkpoint(progress_id, "explain", cp_hash, chunk_idx, part_out)
        if progress_id is not None:
            job_progress.advance(progress_id)

    if total_chunks > 1:
        checkpoints.clear_checkpoints(progress_id, "explain")

    record_perf(
        "explain",
        model=model,
        tier=tier.value if tier else None,
        num_ctx=resolved_ctx,
        chunks=total_chunks,
        chars=len(text),
        wall_ms=round((time.perf_counter() - t0) * 1000.0, 1),
    )
    return "\n\n".join(part for part in parts if part).strip()


def _generate(
    model: str,
    prompt: str,
    stream_id: int | None,
    *,
    tier: Tier | None = None,
    num_predict: int | None = None,
) -> str:
    """Generate, streaming to any watching client when there is one to watch.

    The returned text is what gets persisted either way; the stream is purely a
    view of it arriving.
    """
    prof_kwargs = ollama_client.profile_kwargs_for(tier)
    ctx = prof_kwargs.get("num_ctx", ollama_client.recommended_num_ctx(model, len(prompt), tier=tier))
    if stream_id is None or not token_stream.is_active(stream_id):
        kwargs: dict[str, object] = {
            "temperature": 0.4,
            "num_ctx": ctx,
            "keep_alive": prof_kwargs.get("keep_alive"),
            "num_thread": prof_kwargs.get("num_thread"),
        }
        if num_predict is not None:
            kwargs["num_predict"] = num_predict
        try:
            return ollama_client.generate_text(model, prompt, **kwargs).strip()
        except TypeError:
            return ollama_client.generate_text(
                model,
                prompt,
                num_ctx=ctx,
                keep_alive=prof_kwargs.get("keep_alive"),
                num_thread=prof_kwargs.get("num_thread"),
            ).strip()
    s_kwargs: dict[str, object] = {
        "temperature": 0.4,
        "num_ctx": ctx,
        "keep_alive": prof_kwargs.get("keep_alive"),
        "num_thread": prof_kwargs.get("num_thread"),
    }
    if num_predict is not None:
        s_kwargs["num_predict"] = num_predict
    try:
        return ollama_client.generate_text_streamed(
            model,
            prompt,
            lambda delta: token_stream.publish(stream_id, delta),
            **s_kwargs,
        )
    except TypeError:
        return ollama_client.generate_text_streamed(
            model,
            prompt,
            lambda delta: token_stream.publish(stream_id, delta),
            num_ctx=ctx,
            keep_alive=prof_kwargs.get("keep_alive"),
            num_thread=prof_kwargs.get("num_thread"),
        )
