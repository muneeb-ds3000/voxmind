"""Prompt templates for Summarize and Explain (``prompts.py``).

The reference locks the *semantics* of the two features but not the exact
wording, so the prompts are centralized here (brief gap-note 1). They encode the
one hard rule: Summarize and Explain are DISTINCT — Summarize condenses to key
points; Explain rewrites in plain language. Only the prompt differs between them
on Tiers A/B (§8.7); both are ``str.format(...)``-ready with a single field.
"""

from __future__ import annotations

# Summarize (FR-12): condense to key points, drop minor detail — do NOT rewrite
# in simpler words (that is Explain's job).
SUMMARIZE_PROMPT = (
    "Summarize the following text. Keep only the key points and the most "
    "important information; remove minor details, examples, and repetition. "
    "Write the summary as clear, well-structured prose. Do not add information "
    "that is not in the text.\n\nText:\n{text}"
)

# Reduce step of the map-reduce Summarize path: fold per-chunk summaries of a
# long document into one coherent summary (used only when there are >1 chunks).
COMBINE_SUMMARY_PROMPT = (
    "The following are partial summaries of different sections of one document. "
    "Combine them into a single coherent summary that keeps only the key points, "
    "with no repetition.\n\nPartial summaries:\n{parts}"
)

# Explain (FR-13): plain-language rewrite for someone with no background — keep
# all the meaning, simplify the words, briefly gloss hard terms. Do NOT merely
# shorten (that is Summarize's job).
EXPLAIN_PROMPT = (
    "Rewrite the following text in simple, plain language so that someone with "
    "no background knowledge can easily understand it. Keep all the important "
    "meaning, but use everyday words and shorter sentences, and briefly explain "
    "any difficult terms. Do not add information that is not in the text.\n\n"
    "Text:\n{text}"
)
