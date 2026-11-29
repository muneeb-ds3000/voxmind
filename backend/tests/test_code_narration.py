"""Unit tests for intelligent code extraction and audio narration handling (§12.22)."""

import pytest

from app.core.tiers.tier import Tier
from app.models.processed_content import ProcessedContent
from app.services.audio import narration_prefs
from app.services.audio.code_narration import (
    _clean_spoken_summary,
    _deterministic_summary,
    extract_code_blocks,
    prepare_code_for_speech,
    summarize_code_block,
)


def test_deterministic_summary_identifies_classes_and_functions():
    code = """
class Coffee:
    def __init__(self, cost):
        self.cost = cost

    def get_cost(self):
        return self.cost
"""
    summary = _deterministic_summary(code, "python", tier_c=False)
    assert "Coffee" in summary
    assert "Python" in summary
    assert "defines" in summary


def test_deterministic_summary_tier_c_skipped_cue():
    code = """
def calculate_sum(a, b):
    return a + b
"""
    summary = _deterministic_summary(code, "python", tier_c=True)
    assert "skipped for audio" in summary
    assert "calculate_sum" in summary
    assert "Python" in summary


def test_clean_spoken_summary_strips_chatty_prefixes():
    raw = "Here is a spoken summary: This code defines an HTTP server that listens for incoming web requests."
    assert _clean_spoken_summary(raw) == "This code defines an HTTP server that listens for incoming web requests."

    raw2 = '"This function sorts an array using quicksort."'
    assert _clean_spoken_summary(raw2) == "This function sorts an array using quicksort."


def test_extract_code_blocks():
    markdown = """
# Introduction

Here is some code:
```python
def hello():
    print("world")
```
And some text.
"""
    blocks = extract_code_blocks(markdown)
    assert len(blocks) == 1
    lang, code = blocks[0]
    assert lang == "python"
    assert 'print("world")' in code


def test_prepare_code_for_speech_tier_c_mutes_lines():
    code = """```python
class Car:
    speed = 0
```"""
    pc = ProcessedContent(id=999, narration_labels="{}")
    result = prepare_code_for_speech(code, Tier.C, pc)

    assert "skipped for audio" in result
    muted = narration_prefs.muted_lines(pc)
    assert len(muted) > 0
    assert any("class car:" in l for l in muted)


def test_prepare_code_for_speech_batches_multiple_uncached_blocks(monkeypatch):
    from app.services.models import ollama_client

    markdown = """```python
class A:
    pass
```

Text between blocks.

```python
def b():
    return 1
```"""
    calls: list[str] = []

    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)

    def fake_generate(model, prompt, **kwargs):
        calls.append(prompt)
        return '["An empty Python class named A is defined here.", "This function returns one."]'

    monkeypatch.setattr(ollama_client, "generate_text", fake_generate)

    pc = ProcessedContent(id=1001, narration_labels="{}")
    out = prepare_code_for_speech(markdown, Tier.A, pc)
    assert len(calls) == 1
    assert "An empty Python class named A is defined here." in out
    assert "This function returns one." in out

    # Second pass uses SHA-256 cache with zero additional LLM calls
    out_cached = prepare_code_for_speech(markdown, Tier.A, pc)
    assert out_cached == out
    assert len(calls) == 1


def test_prepare_code_for_speech_falls_back_individually_on_bad_batch(monkeypatch):
    from app.services.models import ollama_client

    markdown = """```python
def one():
    return 1
```

```python
def two():
    return 2
```"""
    calls: list[str] = []

    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)

    def fake_generate(model, prompt, **kwargs):
        calls.append(prompt)
        if len(calls) == 1:
            return "not valid json"
        return f"Plain explanation call {len(calls)}."

    monkeypatch.setattr(ollama_client, "generate_text", fake_generate)

    pc = ProcessedContent(id=1002, narration_labels="{}")
    out = prepare_code_for_speech(markdown, Tier.A, pc)
    assert len(calls) == 3  # 1 failed batch + 2 individual fallbacks
    assert "Plain explanation call 2." in out
    assert "Plain explanation call 3." in out


def test_merge_adjacent_code_blocks_across_page_breaks_preserves_prose_gaps():
    from app.services.extraction.layout import merge_adjacent_code_blocks

    md = (
        "# Decorator Pattern\n\n"
        "```python\n"
        "class Coffee:\n"
        "    pass\n"
        "```\n\n"
        "```\n"
        "class PlainCoffee(Coffee):\n"
        "    pass\n"
        "```\n\n"
        "Explanatory prose separates distinct examples.\n\n"
        "```python\n"
        "c = PlainCoffee()\n"
        "```"
    )
    merged = merge_adjacent_code_blocks(md)
    assert merged.count("```python") == 2
    assert "class Coffee:\n    pass\n\nclass PlainCoffee(Coffee):\n    pass" in merged
    assert "Explanatory prose separates distinct examples." in merged
