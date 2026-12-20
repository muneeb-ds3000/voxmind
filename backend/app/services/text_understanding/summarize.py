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
import re
import time
from typing import Any

from app.core.config import settings
from app.core.perf import record_perf
from app.core.tiers.tier import Tier
from app.services.models import ollama_client, registry
from app.services.models.registry import Engine, Task
from app.services import checkpoints, job_progress, token_stream
from app.services.text_understanding import chunker, preprocess
from app.services.text_understanding.prompts import (
    _summary_word_budget,
    build_combine_summary_prompt,
    build_document_outline_anchor,
    build_intermediate_merge_prompt,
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
        with chunker.tier_chunk_scope(tier, task="summarize"):
            return _summarize_llm(cleaned, spec.model, progress_id, profile, detail_level, format_style, tier=tier)
    # Engine.SUMY (Tier D / BELOW_MIN) — extractive, no model weights.
    if progress_id is not None:
        job_progress.configure(progress_id, "Summarizing", total=1)
    summary = _summarize_extractive(
        cleaned,
        profile=profile,
        detail_level=detail_level,
        format_style=format_style,
    )
    if progress_id is not None:
        job_progress.advance(progress_id)
    return summary


# --------------------------------------------------------------------------- #
# LLM path (Tiers A/B) — map-reduce over chunks
# --------------------------------------------------------------------------- #
def _estimate_tokens(text: str) -> int:
    """Conservative token estimate for Ollama context budgeting."""
    if not text:
        return 0
    return max(len(text) // 4 + 1, int(len(text.split()) * 1.32))


def _combine_payload_budget(num_ctx: int) -> int:
    """Safe partial-summary token budget leaving ample headroom for prompt + output."""
    ctx = max(4096, int(num_ctx or 8192))
    cap = 10500 if ctx <= 16384 else 20000
    total_limit = min(int(ctx * 0.62), cap)
    return max(1200, total_limit - 650)


def _map_chunk_word_budget(
    chunk_words: int,
    total_words: int,
    num_chunks: int,
    detail_level: str,
    profile: str,
) -> tuple[int, int, int]:
    """Scale per-chunk map target words inversely with chunk count for clean synthesis."""
    base_low, base_high, base_hard = _summary_word_budget(chunk_words, detail_level, profile)
    if num_chunks <= 1:
        return base_low, base_high, base_hard
    _, final_high, _ = _summary_word_budget(total_words, detail_level, profile)
    budget_params = {
        "concise": (2.2, 120, 360),
        "balanced": (2.6, 180, 700),
        "detailed": (2.2, 260, 1000),
        "complete": (2.0, 320, 1300),
    }
    mult, floor_w, cap_w = budget_params.get(detail_level, (2.6, 180, 700))
    if base_high < floor_w:
        return base_low, base_high, base_hard
    per_chunk_high = round((final_high * mult) / max(1, num_chunks))
    high = min(base_high, cap_w, max(floor_w, per_chunk_high))
    low = max(60, min(base_low, round(high * 0.68)))
    hard_max = max(high, round(high * 1.15))
    return low, high, hard_max


def _num_predict_for_words(
    hard_max_words: int,
    *,
    num_ctx: int,
    prompt: str,
    multiplier: float = 1.95,
) -> int:
    """Generous output-token safety cap from word budget while fitting inside ``num_ctx``."""
    prompt_toks = _estimate_tokens(prompt)
    avail = max(256, int(num_ctx or 8192) - prompt_toks - 128)
    raw = max(384, round(hard_max_words * multiplier))
    return min(raw, avail)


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
    num_predict: int | None = None,
) -> str:
    kwargs: dict[str, Any] = {
        "temperature": temperature,
        "num_ctx": num_ctx,
        "keep_alive": keep_alive,
        "num_thread": num_thread,
    }
    if num_predict is not None:
        kwargs["num_predict"] = num_predict
    try:
        return ollama_client.generate_text(model, prompt, **kwargs).strip()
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
        job_progress.raise_if_cancelled(progress_id)
        single_prompt = prompt_for(single, total_words)
        _, _, single_hard = _summary_word_budget(total_words, detail_level, profile)
        single_predict = _num_predict_for_words(
            single_hard, num_ctx=resolved_ctx, prompt=single_prompt
        )
        result = _generate(
            model,
            single_prompt,
            progress_id,
            tier=tier,
            num_predict=single_predict,
        )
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

    outline_anchor = build_document_outline_anchor(text)
    import hashlib as _hashlib

    cp_hash = checkpoints.compute_params_hash(
        "summarize",
        model,
        profile,
        detail_level,
        format_style,
        len(chunks),
        _hashlib.sha256(text.encode("utf-8", errors="ignore")).hexdigest()[:16],
    )
    saved_cp = checkpoints.load_checkpoints(progress_id, "summarize", cp_hash)
    partials: list[str] = []
    for chunk_idx, chunk in enumerate(chunks, start=1):
        job_progress.raise_if_cancelled(progress_id)
        if chunk_idx in saved_cp:
            partials.append(saved_cp[chunk_idx])
            if progress_id is not None:
                job_progress.advance(progress_id)
            continue
        chunk_words = len(chunk.split())
        map_budget = _map_chunk_word_budget(
            chunk_words, total_words, len(chunks), detail_level, profile
        )
        chunk_prompt = build_summarize_prompt(
            chunk,
            profile=profile,
            detail_level=detail_level,
            format_style=format_style,
            source_words=chunk_words,
            word_budget=map_budget,
            outline_anchor=outline_anchor,
            chunk_index=chunk_idx,
            total_chunks=len(chunks),
        )
        chunk_ctx = prof_kwargs.get(
            "num_ctx",
            ollama_client.recommended_num_ctx(model, len(chunk_prompt), tier=tier),
        )
        map_predict = _num_predict_for_words(
            map_budget[2], num_ctx=chunk_ctx, prompt=chunk_prompt
        )
        partial_out = _call_generate_text(
            model,
            chunk_prompt,
            num_ctx=chunk_ctx,
            keep_alive=prof_kwargs.get("keep_alive"),
            num_thread=prof_kwargs.get("num_thread"),
            temperature=0.3,
            num_predict=map_predict,
        )
        partials.append(partial_out)
        checkpoints.save_checkpoint(progress_id, "summarize", cp_hash, chunk_idx, partial_out)
        if progress_id is not None:
            job_progress.advance(progress_id)

    payload_budget = _combine_payload_budget(resolved_ctx)
    combine_passes = 0
    while (
        len(partials) > 1
        and _estimate_tokens("\n\n".join(partials)) > payload_budget
        and combine_passes < 5
    ):
        prev_tokens = _estimate_tokens("\n\n".join(partials))
        groups = _partition_partials(partials, payload_budget)
        if len(groups) >= len(partials):
            break
        merge_calls = sum(1 for g in groups if len(g) > 1)
        if merge_calls == 0:
            break
        combine_passes += 1
        if progress_id is not None:
            job_progress.add_total(progress_id, merge_calls)
        next_level: list[str] = []
        batch_idx = 0
        for group in groups:
            job_progress.raise_if_cancelled(progress_id)
            if len(group) == 1:
                next_level.append(group[0])
                continue
            batch_idx += 1
            if progress_id is not None:
                job_progress.set_stage(
                    progress_id,
                    f"Combining summaries (pass {combine_passes}, batch {batch_idx} of {merge_calls})",
                )
            group_body = "\n\n".join(group)
            group_toks = _estimate_tokens(group_body)
            target_toks = max(260, min(int(group_toks * 0.42), int(payload_budget * 0.42)))
            target_words = max(160, int(target_toks / 1.38))
            intermediate_prompt = build_intermediate_merge_prompt(
                group_body,
                target_words=target_words,
                detail_level=detail_level,
            )
            avail = max(
                256, int(resolved_ctx or 8192) - _estimate_tokens(intermediate_prompt) - 128
            )
            merge_predict = min(
                avail,
                max(384, min(int(group_toks * 0.58), int(payload_budget * 0.55))),
            )
            next_level.append(
                _call_generate_text(
                    model,
                    intermediate_prompt,
                    num_ctx=resolved_ctx,
                    keep_alive=prof_kwargs.get("keep_alive"),
                    num_thread=prof_kwargs.get("num_thread"),
                    temperature=0.3,
                    num_predict=merge_predict,
                )
            )
            if progress_id is not None:
                job_progress.advance(progress_id)
        next_tokens = _estimate_tokens("\n\n".join(next_level))
        partials = next_level
        if next_tokens >= int(prev_tokens * 0.78):
            logger.warning(
                "Intermediate summary combine pass %d did not shrink enough (%d -> %d est. tokens); proceeding to final combine.",
                combine_passes,
                prev_tokens,
                next_tokens,
            )
            break

    if progress_id is not None:
        job_progress.set_stage(progress_id, "Combining summary")
    job_progress.raise_if_cancelled(progress_id)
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
    _, _, final_hard = _summary_word_budget(total_words, detail_level, profile)
    final_predict = _num_predict_for_words(
        final_hard, num_ctx=resolved_ctx, prompt=combine_prompt, multiplier=2.8
    )
    result = _generate(
        model,
        combine_prompt,
        progress_id,
        tier=tier,
        num_predict=final_predict,
    )
    if progress_id is not None:
        job_progress.advance(progress_id)
    checkpoints.clear_checkpoints(progress_id, "summarize")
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
            num_predict=num_predict,
        )
    kwargs: dict[str, Any] = {
        "temperature": 0.3,
        "num_ctx": ctx,
        "keep_alive": prof_kwargs.get("keep_alive"),
        "num_thread": prof_kwargs.get("num_thread"),
    }
    if num_predict is not None:
        kwargs["num_predict"] = num_predict
    try:
        return ollama_client.generate_text_streamed(
            model,
            prompt,
            lambda delta: token_stream.publish(stream_id, delta),
            **kwargs,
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
# Extractive path (Tier D / BELOW_MIN) — section-aware sumy + MMR + formatting
# --------------------------------------------------------------------------- #
_SUMY_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
_SUMY_WORD_RE = re.compile(r"[a-z0-9]+")
_ACTION_HINT_RE = re.compile(
    r"\b(?:must|should|need(?:s)? to|ensure|avoid|always|never|use|apply|implement|verify|check|define|decided|conclude|result(?:s|ed)? in|therefore|key takeaway)\b",
    re.IGNORECASE,
)


def _summarize_extractive(
    text: str,
    *,
    profile: str = "structured_clean",
    detail_level: str = "balanced",
    format_style: str = "hybrid",
) -> str:
    if not text.strip():
        return ""
    try:
        return run_sumy(
            text,
            profile=profile,
            detail_level=detail_level,
            format_style=format_style,
        )
    except TypeError:
        # Preserve backward compatibility with 1-argument `run_sumy` test mocks.
        return run_sumy(text)


def _sentence_token_set(sentence: str) -> set[str]:
    return {t for t in _SUMY_WORD_RE.findall((sentence or "").lower()) if len(t) >= 3}


def _mmr_deduplicate(sentences: list[str], limit: int, threshold: float = 0.58) -> list[str]:
    """Keep diverse, non-redundant sentences while preserving original order."""
    if len(sentences) <= 1 or limit <= 0:
        return sentences[: max(0, limit)]
    chosen: list[tuple[int, str, set[str]]] = []
    for idx, sent in enumerate(sentences):
        toks = _sentence_token_set(sent)
        if not toks:
            continue
        is_dup = False
        for _, _, prev_toks in chosen:
            overlap = len(toks & prev_toks) / max(1, len(toks | prev_toks))
            if overlap >= threshold:
                is_dup = True
                break
        if not is_dup:
            chosen.append((idx, sent, toks))
            if len(chosen) >= limit:
                break
    if not chosen:
        return sentences[:limit]
    chosen.sort(key=lambda item: item[0])
    return [item[1] for item in chosen]


def _split_extractive_sections(text: str) -> list[tuple[str, str]]:
    """Split Markdown text into ``(heading, body)`` sections for balanced extractive coverage."""
    sections: list[tuple[str, list[str]]] = []
    cur_heading = ""
    cur_lines: list[str] = []

    for raw_line in text.splitlines():
        m = _SUMY_HEADING_RE.match(raw_line.strip())
        if m:
            body_text = "\n".join(cur_lines).strip()
            if body_text:
                sections.append((cur_heading, [body_text]))
            cur_heading = m.group(2).strip(" #")[:100]
            cur_lines = []
        else:
            cur_lines.append(raw_line)
    tail_text = "\n".join(cur_lines).strip()
    if tail_text:
        sections.append((cur_heading, [tail_text]))

    merged: list[tuple[str, str]] = [
        (h, "\n".join(parts).strip()) for h, parts in sections if "\n".join(parts).strip()
    ]
    # Keep section count reasonable so tiny heading fragments don't create empty noise.
    if len(merged) > 12:
        step = max(1, (len(merged) + 11) // 12)
        grouped: list[tuple[str, str]] = []
        for i in range(0, len(merged), step):
            chunk_secs = merged[i : i + step]
            head = chunk_secs[0][0]
            body = "\n\n".join(b for _, b in chunk_secs)
            grouped.append((head, body))
        merged = grouped
    return merged or [("", text.strip())]


def _extractive_sentence_budget(total_sentences: int, detail_level: str) -> int:
    """Scale extractive sentence target smoothly across concise/balanced/detailed/complete."""
    if detail_level == "concise":
        target = round(0.15 * total_sentences)
        return max(2, min(target, 10))
    if detail_level == "detailed":
        target = round(0.45 * total_sentences)
        return max(5, min(target, min(settings.SUMY_MAX_SENTENCES, 32)))
    if detail_level == "complete":
        target = round(0.65 * total_sentences)
        return max(6, min(target, settings.SUMY_MAX_SENTENCES))
    return min(_sentence_count(total_sentences), 20)


def _format_extractive_summary(
    section_picks: list[tuple[str, list[str]]],
    *,
    profile: str,
    format_style: str,
) -> str:
    """Format selected extractive sentences cleanly to honor profile and format_style."""
    non_empty = [(h, sents) for h, sents in section_picks if sents]
    if not non_empty:
        return ""

    if profile == "executive_tldr":
        all_sents = [s for _, sents in non_empty for s in sents]
        lead = all_sents[0]
        rest = all_sents[1:]
        lines = [f"**Bottom Line:** {lead}"]
        if rest:
            lines.append("")
            lines.append("## Key Findings")
            if format_style == "paragraphs":
                lines.append(" ".join(rest))
            else:
                lines.extend(f"- {s}" for s in rest)
        return "\n".join(lines).strip()

    if profile == "action_takeaways":
        lines: list[str] = []
        for heading, sents in non_empty:
            prioritized = sorted(
                sents,
                key=lambda s: (0 if _ACTION_HINT_RE.search(s) else 1),
            )
            title = heading or "Key Takeaways"
            lines.append(f"## {title}")
            lines.extend(f"- [ ] {s}" for s in prioritized)
            lines.append("")
        return "\n".join(lines).strip()

    if profile == "qa_concepts":
        lines = []
        for idx, (heading, sents) in enumerate(non_empty, start=1):
            topic = heading or f"Section {idx}"
            lines.append(f"### Q: What are the key points of {topic}?")
            lines.append(f"**A:** {' '.join(sents)}")
            lines.append("")
        return "\n".join(lines).strip()

    # structured_clean / comprehensive_notes
    has_named_sections = any(bool(h) for h, _ in non_empty)
    blocks: list[str] = []
    for idx, (heading, sents) in enumerate(non_empty, start=1):
        sec_lines: list[str] = []
        if has_named_sections:
            sec_lines.append(f"## {heading or f'Overview {idx}'}")
        if format_style == "bullets":
            sec_lines.extend(f"- {s}" for s in sents)
        elif format_style == "paragraphs":
            sec_lines.append(" ".join(sents))
        else:  # hybrid
            if has_named_sections and len(sents) >= 3:
                sec_lines.append(sents[0])
                sec_lines.extend(f"- {s}" for s in sents[1:])
            elif has_named_sections and len(sents) == 2:
                sec_lines.extend(f"- {s}" for s in sents)
            else:
                sec_lines.append(" ".join(sents))
        blocks.append("\n".join(sec_lines))
    return "\n\n".join(blocks).strip()


def _preselect_lexrank_candidates(sentences: list[str], max_candidates: int = 90) -> list[str]:
    """Pre-bound oversized sections before O(N^2) LexRank/TextRank graph scoring.

    Preserves opening/closing anchor sentences plus highest log-TF salient
    sentences in original document order so 100-page Tier D summaries complete
    in <150 ms instead of >3 s while keeping summary quality intact.
    """
    n = len(sentences)
    if n <= max_candidates:
        return sentences

    from collections import Counter
    import math

    tokenized: list[set[str]] = [_sentence_token_set(s) for s in sentences]
    df: Counter[str] = Counter()
    for toks in tokenized:
        for t in toks:
            df[t] += 1

    scored: list[tuple[float, int]] = []
    for idx, toks in enumerate(tokenized):
        if not toks:
            continue
        # Mild IDF weight favors topic-bearing sentences over filler boilerplate.
        info = sum(math.log1p(n / (1.0 + df[t])) for t in toks) / math.sqrt(max(4, len(toks)))
        # Keep structural lead/tail anchors strongly represented.
        pos_bonus = 1.35 if idx < 3 or idx >= n - 2 else 1.0
        scored.append((info * pos_bonus, idx))

    scored.sort(key=lambda item: (-item[0], item[1]))
    keep = sorted(idx for _, idx in scored[:max_candidates])
    return [sentences[i] for i in keep]


def run_sumy(
    text: str,
    *,
    profile: str = "structured_clean",
    detail_level: str = "balanced",
    format_style: str = "hybrid",
) -> str:
    """Section-aware extractive summary via ``sumy`` (LexRank/TextRank) + MMR deduplication.

    Selects high-salience sentences proportionally across document sections,
    filters near-duplicates via MMR, and renders clean Markdown honoring the
    requested ``profile``, ``detail_level``, and ``format_style`` (<150ms, 0 LLM).
    """
    import nltk

    if settings.NLTK_DATA_DIR not in nltk.data.path:
        nltk.data.path.insert(0, settings.NLTK_DATA_DIR)

    from sumy.nlp.tokenizers import Tokenizer
    from sumy.parsers.plaintext import PlaintextParser
    from sumy.summarizers.lex_rank import LexRankSummarizer
    from sumy.summarizers.text_rank import TextRankSummarizer

    tokenizer = Tokenizer("english")
    algorithm = settings.SUMY_ALGORITHM.strip().lower()
    summarizer = (
        TextRankSummarizer() if algorithm == "textrank" else LexRankSummarizer()
    )

    sections = _split_extractive_sections(text)
    parsed_sections: list[tuple[str, Any, int]] = []
    total_sentences = 0
    fast_sent_re = re.compile(r'(?:(?<=[.!?])|(?<=[.!?]["\')\]]))\s+(?=[A-Z0-9"\'(])')
    for heading, body in sections:
        plain = re.sub(r"^\s*[-*•]\s+", "", body, flags=re.MULTILINE)
        if len(plain) > 12000:
            raw_sents = [s.strip() for s in fast_sent_re.split(plain) if s and s.strip()]
            n_sents = len(raw_sents)
            if n_sents > 90:
                bounded = _preselect_lexrank_candidates(raw_sents, max_candidates=90)
                doc_obj = PlaintextParser.from_string(" ".join(bounded), tokenizer).document
                parsed_sections.append((heading, doc_obj, n_sents))
                total_sentences += n_sents
                continue
        parser = PlaintextParser.from_string(plain, tokenizer)
        raw_sents = [str(s).strip() for s in parser.document.sentences if str(s).strip()]
        n_sents = len(raw_sents)
        if n_sents > 0:
            if n_sents > 90:
                bounded = _preselect_lexrank_candidates(raw_sents, max_candidates=90)
                doc_obj = PlaintextParser.from_string(" ".join(bounded), tokenizer).document
            else:
                doc_obj = parser.document
            parsed_sections.append((heading, doc_obj, n_sents))
            total_sentences += n_sents

    if total_sentences == 0:
        return ""

    total_budget = _extractive_sentence_budget(total_sentences, detail_level)
    if profile == "executive_tldr":
        total_budget = min(total_budget, 8 if detail_level != "concise" else 5)

    section_picks: list[tuple[str, list[str]]] = []
    global_seen: list[set[str]] = []

    for heading, document, n_sents in parsed_sections:
        share = max(1, round((n_sents / total_sentences) * total_budget))
        # Request a small oversample so MMR can prune redundant picks without under-filling.
        oversample = min(n_sents, share + 2)
        raw_selected = [str(s).strip() for s in summarizer(document, oversample) if str(s).strip()]
        deduped = _mmr_deduplicate(raw_selected, share)
        # Cross-section redundancy filter so repeated boilerplate doesn't echo across chapters.
        final_sents: list[str] = []
        for s in deduped:
            toks = _sentence_token_set(s)
            if toks and any(
                len(toks & prev) / max(1, len(toks | prev)) >= 0.68 for prev in global_seen
            ):
                continue
            if toks:
                global_seen.append(toks)
            final_sents.append(s)
        if final_sents:
            section_picks.append((heading, final_sents))

    if not section_picks:
        return ""
    return _format_extractive_summary(
        section_picks,
        profile=profile,
        format_style=format_style,
    )


def _sentence_count(total_sentences: int) -> int:
    """Clamp the target sentence count to the configured [min, max] band."""
    target = round(settings.SUMY_SENTENCE_RATIO * total_sentences)
    return max(settings.SUMY_MIN_SENTENCES, min(target, settings.SUMY_MAX_SENTENCES))
