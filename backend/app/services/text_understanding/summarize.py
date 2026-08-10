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

from app.core.config import settings
from app.core.tiers.tier import Tier
from app.services.models import ollama_client, registry
from app.services.models.registry import Engine, Task
from app.services import job_progress
from app.services.text_understanding import chunker, preprocess
from app.services.text_understanding.prompts import (
    COMBINE_SUMMARY_PROMPT,
    SUMMARIZE_PROMPT,
)

logger = logging.getLogger(__name__)


def summarize_text(text: str, tier: Tier, progress_id: int | None = None) -> str:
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
        return _summarize_llm(cleaned, spec.model, progress_id)
    # Engine.SUMY (Tier C / BELOW_MIN) — extractive, no model weights.
    return _summarize_extractive(cleaned)


# --------------------------------------------------------------------------- #
# LLM path (Tiers A/B) — map-reduce over chunks
# --------------------------------------------------------------------------- #
def _summarize_llm(text: str, model: str, progress_id: int | None = None) -> str:
    chunks = chunker.chunk_text(text)
    ollama_client.require_ready(model)

    if len(chunks) <= 1:
        # One model call: no second unit to count, so no progress is reported and
        # the UI shows an indeterminate bar rather than a fabricated percentage.
        single = chunks[0] if chunks else text
        return ollama_client.generate_text(
            model, SUMMARIZE_PROMPT.format(text=single)
        ).strip()

    # map: summarize each chunk; reduce: combine the partials into one summary.
    # Genuinely countable — one unit per chunk, plus the combine pass.
    if progress_id is not None:
        job_progress.start(progress_id, "Summarizing", total=len(chunks) + 1)

    partials = []
    for chunk in chunks:
        partials.append(
            ollama_client.generate_text(model, SUMMARIZE_PROMPT.format(text=chunk)).strip()
        )
        if progress_id is not None:
            job_progress.advance(progress_id)

    if progress_id is not None:
        job_progress.set_stage(progress_id, "Combining")
    result = ollama_client.generate_text(
        model, COMBINE_SUMMARY_PROMPT.format(parts="\n\n".join(partials))
    ).strip()
    if progress_id is not None:
        job_progress.advance(progress_id)
    return result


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
