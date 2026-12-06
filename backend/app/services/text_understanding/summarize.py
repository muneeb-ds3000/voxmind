"""Summarize (``summarize.py``, FR-12) — condense to the key points.

Summarize is DISTINCT from Explain: it removes unimportant detail and keeps only
the key points; it does not rewrite in plain language. Engine per tier (§8.3):

* **Tier A/B (LLM):** preprocess → chunk → Gemma. One chunk = one call; multiple
  chunks = **map-reduce** (summarize each chunk, then one combine call folds the
  partial summaries into a single coherent summary).
* **Tier C (extractive):** preprocess → ``sumy`` sentence-ranking on the full
  text (no chunking, no model). ``sumy`` can only pull existing sentences, which
  is exactly why Explain is not offered on Tier C.

Gemma runs in the out-of-process Ollama server (no in-process model to load/free
here). Both the LLM seam (``ollama_client``) and the extractive seam
(``run_sumy``) are mockable, so tests need neither Ollama nor sumy/punkt.
"""

from __future__ import annotations

import logging
import time
from typing import Any

from app.core.config import settings
from app.core.perf import record_perf
from app.core.tiers.tier import Tier
from app.services.models import ollama_client, registry
from app.services.models.registry import Engine, Task
from app.services import job_progress, token_stream
from app.services.text_understanding import chunker, preprocess
from app.services.text_understanding.prompts import (
    build_combine_summary_prompt,
    build_summarize_prompt,
)

logger = logging.getLogger(__name__)


def summarize_text(
    text: str,
    tier: Tier,
    progress_id: int | None = None,
    profile: str = "structured_clean",
    detail_level: str = "balanced",
    format_style: str = "hybrid",
) -> str:
    """Summarize ``text`` for ``tier`` (LLM on A/B, extractive ``sumy`` on C).

    Preprocesses first (FR-10), then routes by the resolved engine. Result is
    written to ``ProcessedContent.summary`` by the pipeline.

    ``progress_id`` is the ``ProcessedContent`` id to report step progress under
    (§5.14). Optional so this stays a pure function for callers that just want
    text — and progress is only ever reported when the work has countable steps.
    """
    cleaned = preprocess.clean_text(text)
    spec = registry.resolve(tier, Task.SUMMARIZE)

    if spec.engine is Engine.OLLAMA and spec.model:
        with chunker.tier_chunk_scope(tier):
            return _summarize_llm(cleaned, spec.model, progress_id, profile, detail_level, format_style, tier=tier)
    # Engine.SUMY (Tier D / BELOW_MIN) — extractive, no model weights.
    if progress_id is not None:
        job_progress.configure(progress_id, "Summarizing", total=1)
    summary = _summarize_extractive(cleaned)
    if progress_id is not None:
        job_progress.advance(progress_id)
    return summary


# --------------------------------------------------------------------------- #
# LLM path (Tiers A/B) — map-reduce over chunks
# --------------------------------------------------------------------------- #
def _estimate_tokens(text: str) -> int:
    """Conservative upper-bound token estimate for Ollama truncation safety."""
    if not text:
        return 0
    return max(len(text) // 3, int(len(text.split()) * 1.45))


def _combine_payload_budget(num_ctx: int) -> int:
    """Safe partial-summary token budget staying below Ollama's ~num_ctx/2 input cap."""
    ctx = max(4096, int(num_ctx or 8192))
    cap = 6400 if ctx <= 16384 else 12800
    total_limit = min(int(ctx * 0.40), cap)
    return max(800, total_limit - 450)


def _trim_partial_to_tokens(text: str, max_tokens: int) -> str:
    """Trim an oversized intermediate summary cleanly at a boundary as a last resort."""
    max_chars = max(300, max_tokens * 3)
    if len(text) <= max_chars:
        return text
    cut = text.rfind("\n", 0, max_chars)
    if cut < max_chars // 2:
        cut = text.rfind(" ", 0, max_chars)
    if cut < max_chars // 2:
        cut = max_chars
    return text[:cut].rstrip() + "\n[... trimmed to fit context budget ...]"


def _partition_partials(partials: list[str], budget_tokens: int) -> list[list[str]]:
    """Group consecutive partials so each group fits ``budget_tokens``."""
    groups: list[list[str]] = []
    current: list[str] = []
    cur_tokens = 0
    for item in partials:
        item_toks = _estimate_tokens(item)
        if not current:
            current = [item]
            cur_tokens = item_toks
            continue
        if cur_tokens + item_toks + 4 <= budget_tokens:
            current.append(item)
            cur_tokens += item_toks + 4
        else:
            # Ensure progress when an adjacent pair exceeds the budget alone.
            if len(current) == 1 and cur_tokens + item_toks + 4 > budget_tokens:
                half_budget = max(350, (budget_tokens - 16) // 2)
                groups.append(
                    [
                        _trim_partial_to_tokens(current[0], half_budget),
                        _trim_partial_to_tokens(item, half_budget),
                    ]
                )
                current = []
                cur_tokens = 0
            else:
                groups.append(current)
                current = [item]
                cur_tokens = item_toks
    if current:
        groups.append(current)
    return groups


def _call_generate_text(
    model: str,
    prompt: str,
    *,
    num_ctx: int,
    keep_alive: Any,
    num_thread: Any,
    temperature: float,
) -> str:
    try:
        return ollama_client.generate_text(
            model,
            prompt,
            temperature=temperature,
            num_ctx=num_ctx,
            keep_alive=keep_alive,
            num_thread=num_thread,
        ).strip()
    except TypeError:
        return ollama_client.generate_text(
            model,
            prompt,
            num_ctx=num_ctx,
            keep_alive=keep_alive,
            num_thread=num_thread,
        ).strip()


def _summarize_llm(
    text: str,
    model: str,
    progress_id: int | None = None,
    profile: str = "structured_clean",
    detail_level: str = "balanced",
    format_style: str = "hybrid",
    *,
    tier: Tier | None = None,
) -> str:
    t0 = time.perf_counter()
    chunks = chunker.chunk_text(text)
    ollama_client.require_ready(model)
    total_words = len(text.split())
    prof_kwargs = ollama_client.profile_kwargs_for(tier)
    resolved_ctx = prof_kwargs.get("num_ctx") or ollama_client.num_ctx_for_model(model)

    def prompt_for(chunk_text: str, words_hint: int) -> str:
        return build_summarize_prompt(
            chunk_text,
            profile=profile,
            detail_level=detail_level,
            format_style=format_style,
            source_words=words_hint,
        )

    if len(chunks) <= 1:
        if progress_id is not None:
            job_progress.configure(progress_id, "Summarizing", total=1)
        single = chunks[0] if chunks else text
        result = _generate(model, prompt_for(single, total_words), progress_id, tier=tier)
        if progress_id is not None:
            job_progress.advance(progress_id)
        record_perf(
            "summarize",
            model=model,
            tier=tier.value if tier else None,
            num_ctx=resolved_ctx,
            chunks=1,
            combine_passes=0,
            chars=len(text),
            wall_ms=round((time.perf_counter() - t0) * 1000.0, 1),
        )
        return result

    if progress_id is not None:
        job_progress.configure(progress_id, "Summarizing", total=len(chunks) + 1)

    partials: list[str] = []
    for chunk in chunks:
        chunk_prompt = prompt_for(chunk, len(chunk.split()))
        chunk_ctx = prof_kwargs.get(
            "num_ctx",
            ollama_client.recommended_num_ctx(model, len(chunk_prompt), tier=tier),
        )
        partials.append(
            _call_generate_text(
                model,
                chunk_prompt,
                num_ctx=chunk_ctx,
                keep_alive=prof_kwargs.get("keep_alive"),
                num_thread=prof_kwargs.get("num_thread"),
                temperature=0.3,
            )
        )
        if progress_id is not None:
            job_progress.advance(progress_id)

    payload_budget = _combine_payload_budget(resolved_ctx)
    combine_passes = 0
    while (
        len(partials) > 1
        and _estimate_tokens("\n\n".join(partials)) > payload_budget
        and combine_passes < 5
    ):
        groups = _partition_partials(partials, payload_budget)
        if len(groups) >= len(partials):
            break
        combine_passes += 1
        if progress_id is not None:
            job_progress.set_stage(progress_id, f"Combining summaries (pass {combine_passes})")
        next_level: list[str] = []
        for group in groups:
            if len(group) == 1:
                next_level.append(group[0])
                continue
            group_body = "\n\n".join(group)
            intermediate_prompt = build_combine_summary_prompt(
                group_body,
                profile=profile,
                detail_level=detail_level,
                format_style=format_style,
                source_words=max(200, int(payload_budget * 0.45)),
            )
            next_level.append(
                _call_generate_text(
                    model,
                    intermediate_prompt,
                    num_ctx=resolved_ctx,
                    keep_alive=prof_kwargs.get("keep_alive"),
                    num_thread=prof_kwargs.get("num_thread"),
                    temperature=0.3,
                )
            )
        partials = next_level

    if progress_id is not None:
        job_progress.set_stage(progress_id, "Combining summary")
    # Only the final combine step streams. Intermediate tree-reduce passes rewrite
    # working notes, so streaming them would flash partial text before replacement.
    final_partials = "\n\n".join(partials)
    if _estimate_tokens(final_partials) > payload_budget:
        final_partials = _trim_partial_to_tokens(final_partials, payload_budget)
    combine_prompt = build_combine_summary_prompt(
        final_partials,
        profile=profile,
        detail_level=detail_level,
        format_style=format_style,
        source_words=total_words,
    )
    result = _generate(
        model,
        combine_prompt,
        progress_id,
        tier=tier,
    )
    if progress_id is not None:
        job_progress.advance(progress_id)
    record_perf(
        "summarize",
        model=model,
        tier=tier.value if tier else None,
        num_ctx=resolved_ctx,
        chunks=len(chunks),
        combine_passes=combine_passes,
        chars=len(text),
        wall_ms=round((time.perf_counter() - t0) * 1000.0, 1),
    )
    return result


def _generate(model: str, prompt: str, stream_id: int | None, *, tier: Tier | None = None) -> str:
    """Generate, streaming to any watching client when there is one to watch.

    The returned text is what gets persisted either way; the stream is purely a
    view of it arriving. Falls back to the plain call when nobody is following,
    so a background job with no browser attached does no extra work.
    """
    prof_kwargs = ollama_client.profile_kwargs_for(tier)
    ctx = prof_kwargs.get("num_ctx", ollama_client.recommended_num_ctx(model, len(prompt), tier=tier))
    if stream_id is None or not token_stream.is_active(stream_id):
        return _call_generate_text(
            model,
            prompt,
            num_ctx=ctx,
            keep_alive=prof_kwargs.get("keep_alive"),
            num_thread=prof_kwargs.get("num_thread"),
            temperature=0.3,
        )
    try:
        return ollama_client.generate_text_streamed(
            model,
            prompt,
            lambda delta: token_stream.publish(stream_id, delta),
            temperature=0.3,
            num_ctx=ctx,
            keep_alive=prof_kwargs.get("keep_alive"),
            num_thread=prof_kwargs.get("num_thread"),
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


# --------------------------------------------------------------------------- #
# Extractive path (Tier C) — sumy sentence ranking
# --------------------------------------------------------------------------- #
def _summarize_extractive(text: str) -> str:
    if not text.strip():
        return ""
    return run_sumy(text)


def run_sumy(text: str) -> str:
    """Extractive summary via ``sumy`` (LexRank/TextRank) — a mockable seam.

    Selects ``clamp(round(SUMY_SENTENCE_RATIO * n), SUMY_MIN, SUMY_MAX)``
    sentences from the ``n`` in the text, returned in original document order.
    Imports (and the NLTK ``punkt`` data) are loaded lazily and from the
    project-local ``NLTK_DATA_DIR`` so importing this module never needs sumy and
    the runtime stays fully offline.
    """
    import nltk

    if settings.NLTK_DATA_DIR not in nltk.data.path:
        nltk.data.path.insert(0, settings.NLTK_DATA_DIR)

    from sumy.nlp.tokenizers import Tokenizer
    from sumy.parsers.plaintext import PlaintextParser
    from sumy.summarizers.lex_rank import LexRankSummarizer
    from sumy.summarizers.text_rank import TextRankSummarizer

    parser = PlaintextParser.from_string(text, Tokenizer("english"))
    document = parser.document
    total = len(document.sentences)
    if total == 0:
        return ""

    algorithm = settings.SUMY_ALGORITHM.strip().lower()
    summarizer = (
        TextRankSummarizer() if algorithm == "textrank" else LexRankSummarizer()
    )
    selected = summarizer(document, _sentence_count(total))
    return " ".join(str(sentence) for sentence in selected).strip()


def _sentence_count(total_sentences: int) -> int:
    """Clamp the target sentence count to the configured [min, max] band."""
    target = round(settings.SUMY_SENTENCE_RATIO * total_sentences)
    return max(settings.SUMY_MIN_SENTENCES, min(target, settings.SUMY_MAX_SENTENCES))
