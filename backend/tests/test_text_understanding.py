"""Unit tests for the Text Understanding module (Impl. Ref. §12.3, FR-10–FR-13).

Model-free by construction: the LLM path is exercised through the mockable
``ollama_client`` seam and the Tier-C extractive path through the mockable
``summarize.run_sumy`` seam, so nothing here needs Ollama, Gemma, or sumy/punkt.
End-to-end status/endpoint behaviour lives in ``test_text_processing.py``.

Sections mirror the build order: registry ("text role"), preprocess (FR-10),
chunker (FR-11), prompts, summarize (FR-12), explain (FR-13).
"""

from __future__ import annotations

import pytest

from app.core.config import settings
from app.core.tiers.tier import Tier
from app.services.models import ollama_client, registry
from app.services.models.errors import ModelUnavailableError
from app.services.models.registry import Engine, Task
from app.services.text_understanding import (
    chunker,
    explain,
    preprocess,
    prompts,
    summarize,
)
from app.services.text_understanding.preprocess import clean_text


# --------------------------------------------------------------------------- #
# Registry — the "text role" per tier (§8.3/§8.4)
# --------------------------------------------------------------------------- #
def test_resolve_summarize_engine_and_model_per_tier():
    a = registry.resolve(Tier.A, Task.SUMMARIZE)
    assert a.engine is Engine.OLLAMA and a.model == settings.OLLAMA_MODEL_TIER_A

    b = registry.resolve(Tier.B, Task.SUMMARIZE)
    assert b.engine is Engine.OLLAMA and b.model == settings.OLLAMA_MODEL_TIER_B

    c = registry.resolve(Tier.C, Task.SUMMARIZE)
    assert c.engine is Engine.OLLAMA and c.model == settings.OLLAMA_MODEL_TIER_C

    # Tier D summarizes with `sumy` — extractive, no model weights.
    d = registry.resolve(Tier.D, Task.SUMMARIZE)
    assert d.engine is Engine.SUMY and d.model is None
    assert registry.resolve(Tier.BELOW_MIN, Task.SUMMARIZE).engine is Engine.SUMY


def test_resolve_explain_engine_and_model_per_tier():
    a = registry.resolve(Tier.A, Task.EXPLAIN)
    assert a.engine is Engine.OLLAMA and a.model == settings.OLLAMA_MODEL_TIER_A

    b = registry.resolve(Tier.B, Task.EXPLAIN)
    assert b.engine is Engine.OLLAMA and b.model == settings.OLLAMA_MODEL_TIER_B

    c = registry.resolve(Tier.C, Task.EXPLAIN)
    assert c.engine is Engine.OLLAMA and c.model == settings.OLLAMA_MODEL_TIER_C

    # Explain is NOT available on Tier D (no instruction-following LLM fits).
    d = registry.resolve(Tier.D, Task.EXPLAIN)
    assert d.engine is Engine.NONE and d.model is None
    assert registry.resolve(Tier.BELOW_MIN, Task.EXPLAIN).engine is Engine.NONE


def test_summarize_and_explain_share_gemma_on_a_b_and_c():
    """On A/B/C the text and image features run on the tier's single multimodal LLM."""
    for tier in (Tier.A, Tier.B, Tier.C):
        assert (
            registry.resolve(tier, Task.SUMMARIZE).model
            == registry.resolve(tier, Task.EXPLAIN).model
            == registry.resolve(tier, Task.IMAGE_DESCRIPTION).model
        )


# --------------------------------------------------------------------------- #
# Registry — setup/presence checks for the text role (mocked engines)
# --------------------------------------------------------------------------- #
def test_check_text_available_abc_verifies_ollama(monkeypatch):
    monkeypatch.setattr(ollama_client, "is_server_reachable", lambda *a, **k: True)
    registry.check_text_available(Tier.A)  # must not raise
    registry.check_text_available(Tier.B)
    registry.check_text_available(Tier.C)


def test_check_text_available_ab_raises_when_ollama_unreachable(monkeypatch):
    monkeypatch.setattr(ollama_client, "is_server_reachable", lambda *a, **k: False)
    with pytest.raises(ModelUnavailableError) as exc:
        registry.check_text_available(Tier.B)
    assert "ollama serve" in str(exc.value)


def test_check_text_available_tier_d_needs_sumy(monkeypatch):
    monkeypatch.setattr(registry, "_sumy_present", lambda: False)
    with pytest.raises(ModelUnavailableError) as exc:
        registry.check_text_available(Tier.D)
    assert "sumy" in str(exc.value)  # actionable install hint


def test_check_text_available_tier_d_needs_punkt(monkeypatch):
    monkeypatch.setattr(registry, "_sumy_present", lambda: True)
    monkeypatch.setattr(registry, "_punkt_present", lambda: False)
    with pytest.raises(ModelUnavailableError) as exc:
        registry.check_text_available(Tier.D)
    assert "punkt" in str(exc.value)


def test_check_text_available_tier_d_ok_when_present(monkeypatch):
    monkeypatch.setattr(registry, "_sumy_present", lambda: True)
    monkeypatch.setattr(registry, "_punkt_present", lambda: True)
    registry.check_text_available(Tier.D)  # must not raise


# --------------------------------------------------------------------------- #
# Preprocess (FR-10) — clean without dropping real content
# --------------------------------------------------------------------------- #
def test_clean_text_collapses_whitespace_and_blank_lines():
    raw = "Line   one   has   spaces.\n\n\n\nLine two after blanks."
    out = clean_text(raw)
    assert "Line one has spaces." in out          # internal runs collapsed
    assert "  " not in out                         # no double spaces left
    assert "\n\n\n" not in out                     # blank-line run collapsed
    assert "Line one has spaces.\n\nLine two after blanks." == out


def test_clean_text_dehyphenates_line_breaks():
    out = clean_text("This is an inter-\nnational stan-\ndard example.")
    assert "international" in out
    assert "standard" in out
    assert "-\n" not in out


def test_clean_text_normalizes_unicode_to_nfc():
    # "cafe" + combining acute accent → should compose to "café" (single codepoint).
    out = clean_text("café latte")
    assert "café" in out
    assert "́" not in out                      # combining mark gone


def test_clean_text_strips_control_characters():
    raw = "Hello\x00World\x07 text​ here."     # NUL, BELL, zero-width space
    out = clean_text(raw)
    assert out == "HelloWorld text here."


def test_clean_text_never_drops_real_sentences():
    raw = (
        "The mitochondria is the powerhouse of the cell.\n"
        "Photosynthesis converts light into chemical energy.\n"
        "Newton described three laws of motion."
    )
    out = clean_text(raw)
    for keyword in ("mitochondria", "Photosynthesis", "Newton"):
        assert keyword in out


def test_clean_text_drops_bare_page_numbers():
    raw = "Real content here.\n12\nMore real content.\nPage 3 of 9\nEnd of section."
    lines = clean_text(raw).split("\n")
    assert "Real content here." in lines
    assert "More real content." in lines
    assert "12" not in lines                        # bare page number dropped
    assert "Page 3 of 9" not in lines               # "Page N of M" dropped


def test_clean_text_drops_repeated_header_footer():
    header = "ACME CONFIDENTIAL REPORT"
    raw = "\n".join(
        [
            header, "Chapter one body text here.",
            header, "Chapter two body text here.",
            header, "Chapter three body text here.",
        ]
    )
    lines = clean_text(raw).split("\n")
    assert header not in lines                       # repeated 3x short line dropped
    assert "Chapter one body text here." in lines    # unique body preserved
    assert "Chapter two body text here." in lines


def test_clean_text_empty_input():
    assert clean_text("") == ""
    assert clean_text(None) == ""  # type: ignore[arg-type]


# --------------------------------------------------------------------------- #
# Chunker (FR-11) — split long text on boundaries, with overlap
# --------------------------------------------------------------------------- #
def test_chunk_short_text_is_single_chunk():
    assert chunker.chunk_text("A short piece of text.") == ["A short piece of text."]


def test_chunk_long_text_respects_max_and_splits(monkeypatch):
    monkeypatch.setattr(settings, "TEXT_MAX_CHUNK_CHARS", 100)
    monkeypatch.setattr(settings, "TEXT_CHUNK_OVERLAP_CHARS", 10)
    text = ("Sentence number one is written here. " * 20).strip()
    chunks = chunker.chunk_text(text)
    assert len(chunks) > 1
    assert all(len(c) <= 100 for c in chunks)


def test_chunk_splits_on_sentence_boundaries(monkeypatch):
    monkeypatch.setattr(settings, "TEXT_MAX_CHUNK_CHARS", 60)
    monkeypatch.setattr(settings, "TEXT_CHUNK_OVERLAP_CHARS", 0)
    text = (
        "First sentence is short. Second sentence follows here. "
        "Third sentence ends now."
    )
    chunks = chunker.chunk_text(text)
    assert len(chunks) > 1
    for c in chunks[:-1]:
        assert c.endswith(".")   # cut fell on a sentence boundary


def test_chunk_applies_overlap(monkeypatch):
    monkeypatch.setattr(settings, "TEXT_MAX_CHUNK_CHARS", 100)
    monkeypatch.setattr(settings, "TEXT_CHUNK_OVERLAP_CHARS", 10)
    text = "abcdefghij" * 40           # 400 chars, no whitespace → hard cuts
    chunks = chunker.chunk_text(text)
    assert len(chunks) > 1
    assert all(len(c) <= 100 for c in chunks)
    # The tail of one chunk repeats at the head of the next (context overlap).
    assert chunks[0][-10:] == chunks[1][:10]


# --------------------------------------------------------------------------- #
# Prompts — Summarize / Explain are DISTINCT and formattable
# --------------------------------------------------------------------------- #
def test_prompts_are_distinct_and_formattable():
    summarize = prompts.SUMMARIZE_PROMPT.format(text="BODY")
    explain = prompts.EXPLAIN_PROMPT.format(text="BODY")
    combine = prompts.COMBINE_SUMMARY_PROMPT.format(parts="P1\n\nP2")

    assert "BODY" in summarize and "BODY" in explain
    assert summarize != explain                       # two separate features
    assert "summar" in summarize.lower()              # condense intent
    assert "plain language" in explain.lower()        # rewrite intent
    assert "P1" in combine and "P2" in combine
    assert "partial summaries" in combine.lower()


# --------------------------------------------------------------------------- #
# Summarize (FR-12) — LLM (A/B) map-reduce + extractive (C)
# --------------------------------------------------------------------------- #
def test_summarize_llm_single_chunk_one_call(monkeypatch):
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    calls: list[str] = []

    def fake_gen(model, prompt, host=None, **_kwargs):
        calls.append(prompt)
        return "  SHORT SUMMARY  "

    monkeypatch.setattr(ollama_client, "generate_text", fake_gen)
    out = summarize.summarize_text("A brief document body about VoxMind.", Tier.B)

    assert out == "SHORT SUMMARY"                    # stripped
    assert len(calls) == 1                            # single chunk → one call
    assert "partial summaries" not in calls[0].lower()  # no reduce step


def test_summarize_llm_maps_and_reduces_for_long_text(monkeypatch):
    monkeypatch.setattr(settings, "TEXT_MAX_CHUNK_CHARS", 100)
    monkeypatch.setattr(settings, "TEXT_CHUNK_OVERLAP_CHARS", 0)
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    calls: list[str] = []

    def fake_gen(model, prompt, host=None, **_kwargs):
        calls.append(prompt)
        if "partial summaries" in prompt.lower():
            return "COMBINED SUMMARY"
        return "chunk summary"

    monkeypatch.setattr(ollama_client, "generate_text", fake_gen)
    text = ("This is some sentence content that is fairly long. " * 10).strip()
    out = summarize.summarize_text(text, Tier.A)

    assert out == "COMBINED SUMMARY"
    combine_calls = [c for c in calls if "partial summaries" in c.lower()]
    assert len(combine_calls) == 1                    # exactly one reduce call
    assert len(calls) - len(combine_calls) >= 2       # ≥2 per-chunk map calls


def test_summarize_tier_d_uses_sumy_not_ollama(monkeypatch):
    monkeypatch.setattr(
        ollama_client, "generate_text",
        lambda *a, **k: pytest.fail("Tier D summarize must not call the LLM"),
    )
    monkeypatch.setattr(
        summarize, "run_sumy", lambda text: "Key sentence one. Key sentence two."
    )
    out = summarize.summarize_text(
        "Long text. With several sentences. And more content here.", Tier.D
    )
    assert out == "Key sentence one. Key sentence two."


def _sumy_ready() -> bool:
    """True only if sumy + the punkt tokenizer are actually installed."""
    import importlib.util

    if importlib.util.find_spec("sumy") is None:
        return False
    try:
        import nltk

        if settings.NLTK_DATA_DIR not in nltk.data.path:
            nltk.data.path.insert(0, settings.NLTK_DATA_DIR)
        nltk.data.find("tokenizers/punkt")
        return True
    except Exception:  # noqa: BLE001
        return False


@pytest.mark.skipif(not _sumy_ready(), reason="sumy/punkt not installed")
def test_summarize_tier_d_real_sumy_is_a_shorter_subset():
    paragraph = (
        "The sun is the star at the center of the solar system. "
        "It is a nearly perfect sphere of hot plasma. "
        "The sun formed about 4.6 billion years ago. "
        "It generates energy through nuclear fusion in its core. "
        "This fusion converts hydrogen into helium. "
        "The released energy travels outward as light and heat. "
        "Sunlight is essential for life on Earth. "
        "Plants use sunlight to make food through photosynthesis. "
        "The sun also drives the weather and ocean currents. "
        "One day the sun will exhaust its hydrogen fuel."
    )
    out = summarize.summarize_text(paragraph, Tier.D)
    assert out                                        # non-empty
    assert len(out) < len(paragraph)                  # actually condensed
    # Extractive → every returned sentence is verbatim from the original.
    import re

    for sentence in re.split(r"(?<=[.!?])\s+", out):
        sentence = sentence.strip()
        if sentence:
            assert sentence in paragraph


# --------------------------------------------------------------------------- #
# Explain (FR-13) — LLM (A/B); not available on Tier C
# --------------------------------------------------------------------------- #
def test_explain_tier_b_uses_gemma_with_explain_prompt(monkeypatch):
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    seen: dict[str, str] = {}

    def fake_gen(model, prompt, host=None, **_kwargs):
        seen["model"] = model
        seen["prompt"] = prompt
        return "In simple words, this is what it means."

    monkeypatch.setattr(ollama_client, "generate_text", fake_gen)
    out = explain.explain_text("Photosynthesis is a biochemical process.", Tier.B)

    assert out == "In simple words, this is what it means."
    assert seen["model"] == settings.OLLAMA_MODEL_TIER_B
    assert "plain language" in seen["prompt"].lower()  # Explain prompt, not Summarize


def test_explain_tier_d_raises_not_available(monkeypatch):
    monkeypatch.setattr(
        ollama_client, "generate_text",
        lambda *a, **k: pytest.fail("Tier D has no Explain model"),
    )
    for tier in (Tier.D, Tier.BELOW_MIN):
        with pytest.raises(explain.ExplainNotAvailableError):
            explain.explain_text("Some technical text.", tier)


def test_tier_aware_chunking_keeps_medium_docs_single_pass():
    from app.services.text_understanding import refine as refine_service

    text = ("Software architecture separates concerns cleanly. " * 550).strip()  # ~27.5K chars
    assert len(text) > 25000

    with chunker.tier_chunk_scope(Tier.A):
        assert len(chunker.chunk_text(text)) == 1
    with chunker.tier_chunk_scope(Tier.B):
        assert len(chunker.chunk_text(text)) == 1
    with chunker.tier_chunk_scope(Tier.C):
        assert len(chunker.chunk_text(text)) > 1

    prompt_a = refine_service.build_prompt(
        source=text, current="Short summary.", instruction="Keep brief", prior_instructions=[], tier=Tier.A
    )
    assert "source truncated for length" not in prompt_a


def test_clean_text_rejoins_soft_hyphens_before_control_char_strip():
    raw = "immediate expla\u00ad\nnation for Mr.\u00a0Samsa\u2060—\u2060today"
    cleaned = clean_text(raw)
    assert "explanation" in cleaned
    assert "\u00ad" not in cleaned
    assert "\u2060" not in cleaned
    assert "\u00a0" not in cleaned

