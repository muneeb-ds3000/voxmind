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
