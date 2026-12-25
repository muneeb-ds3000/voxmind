"""Regression tests for v3.34 unified deterministic structure normalizer and DOCX/PPTX extractors."""

from __future__ import annotations

from pathlib import Path

from app.services.extraction import structure_normalizer
from app.services.extraction.extractors import docx as docx_extractor
from app.services.extraction.extractors import pptx as pptx_extractor


def test_normalizer_cleans_docx_emojis_promotes_title_and_nests_subsections():
    raw = (
        "**Chapter 17 – Software Testing Strategies (Simplified Notes)**\n\n"
        "## 1. Software Testing – Meaning and Purpose\n\n"
        "👉 **Important exam line:** Testing finds errors, where α ≤ 0.05 and cost = $100 ± 5%.\n\n"
        "## 4. Verification and Validation (V & V)\n\n"
        "## Verification\n\n"
        "• Ensures software is built **correctly**\n"
        "📌 **Exam phrase:** *\"Are we building the product right?\"*\n\n"
        "## Validation\n\n"
        "- Ensures correct software is built\n"
    )
    out = structure_normalizer.normalize_structure(raw, file_type="docx")
    assert out.startswith("# Chapter 17 – Software Testing Strategies (Simplified Notes)")
    assert "👉" not in out
    assert "📌" not in out
    assert "α ≤ 0.05" in out
    assert "$100 ± 5%" in out
    assert "### Verification" in out
    assert "### Validation" in out
    assert "- Ensures software is built **correctly**" in out


def test_normalizer_splits_smashed_pptx_lists_merges_bold_and_notes_visual_slides():
    raw = (
        "## Classroom Etiquettes\n\n"
        "- Prior appointment during **counselling** **hours**.\n"
        "- No one on **OFF** **days**.\n\n"
        "## Slide 8\n\n"
        "## Slide 9\n\n"
        "## The biggest data breaches of 2024 & 2025\n\n"
        "- Top 10 Biggest Cyber Attacks of 20241. Change Healthcare Attack2. Snowflake Breach3. UK MoD Breach4. Ascension Attack\n"
    )
    out = structure_normalizer.normalize_structure(raw, file_type="pptx")
    assert "**counselling hours**" in out
    assert "**OFF days**" in out
    assert "1. Change Healthcare Attack" in out
    assert "2. Snowflake Breach" in out
    assert "3. UK MoD Breach" in out
    assert "4. Ascension Attack" in out
    assert "Visual slide" in out


def test_normalizer_repairs_broken_numbered_continuations_and_preserves_code_and_tables():
    raw = (
        "### Real-World Examples\n\n"
        "1. **Coffee Shop:** Add-ons like milk,\n\n"
        "sugar or whipped cream.\n"
        "2. **Java I/O:** BufferedInputStream adds functionality. 3.\n\n"
        "```python\n"
        "# 👉 Keep emoji inside fenced code untouched\n"
        "x = 1\n"
        "```\n\n"
        "| Col A | Col B |\n"
        "| --- | --- |\n"
        "| 1 | Value |\n"
    )
    out = structure_normalizer.normalize_structure(raw, file_type="pdf")
    assert "1. **Coffee Shop:** Add-ons like milk, sugar or whipped cream." in out
    assert "2. **Java I/O:** BufferedInputStream adds functionality." in out
    assert "functionality. 3." not in out
    assert "# 👉 Keep emoji inside fenced code untouched" in out
    assert "| 1 | Value |" in out


def test_docx_extractor_distinguishes_ordered_vs_bulleted_lists(tmp_path: Path):
    import docx

    doc = docx.Document()
    doc.add_heading("Testing Strategy", level=1)
    doc.add_paragraph("First ordered step", style="List Number")
    doc.add_paragraph("Second ordered step", style="List Number")
    doc.add_paragraph("Bullet detail", style="List Bullet")
    p = tmp_path / "lists.docx"
    doc.save(str(p))

    res = docx_extractor.extract(p)
    assert "1. First ordered step" in res.text
    assert "1. Second ordered step" in res.text
    assert "- Bullet detail" in res.text


def test_pptx_extractor_splits_soft_break_numbered_items(tmp_path: Path):
    from pptx import Presentation

    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[1])
    slide.shapes.title.text = "Top Breaches"
    tf = slide.placeholders[1].text_frame
    tf.paragraphs[0].text = "Top Breaches\x0b1. Change Healthcare\x0b2. Snowflake\x0b3. UK MoD"
    p = tmp_path / "breaches.pptx"
    prs.save(str(p))

    res = pptx_extractor.extract(p)
    assert "## Top Breaches" in res.text
    assert "1. Change Healthcare" in res.text
    assert "2. Snowflake" in res.text
    assert "3. UK MoD" in res.text
