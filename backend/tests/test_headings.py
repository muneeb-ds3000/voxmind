"""Tests for recovering a document's headings from its typography.

A PDF has no heading element — only a line the author made *look* like one. The
old path threw that away at extraction and guessed from word length downstream,
which formatted identical-looking headings three different ways in one download.
These tests pin the signals that replaced the guess.
"""

from __future__ import annotations

import io

import fitz
import pytest
from docx import Document

from app.services.extraction import headings
from app.services.extraction.extractors import docx as docx_extractor
from app.services.extraction.extractors import pdf as pdf_extractor

BOLD = "hebo"    # Helvetica-Bold
PLAIN = "helv"   # Helvetica

BODY = (
    "This paragraph is long enough to read as ordinary prose rather than as "
    "any kind of heading at all."
)


def _pdf(lines: list[tuple[str, str, float]], *, path=None) -> bytes:
    """Build a one-page PDF from (text, fontname, size) triples, one per line."""
    doc = fitz.open()
    page = doc.new_page()
    y = 72.0
    for text, font, size in lines:
        page.insert_text((72, y), text, fontname=font, fontsize=size)
        y += size * 1.8
    data = doc.tobytes()
    doc.close()
    return data


def _extract(data: bytes, tmp_path) -> str:
    target = tmp_path / "doc.pdf"
    target.write_bytes(data)
    return pdf_extractor.extract(target).text


# --------------------------------------------------------------------------- #
# The signals
# --------------------------------------------------------------------------- #
def test_a_bold_line_becomes_a_markdown_heading(tmp_path):
    text = _extract(
        _pdf([("Key Points", BOLD, 11), (BODY, PLAIN, 11)]),
        tmp_path,
    )
    assert "## Key Points" in text


def test_body_prose_is_left_alone(tmp_path):
    text = _extract(
        _pdf([("Key Points", BOLD, 11), (BODY, PLAIN, 11)]),
        tmp_path,
    )
    assert "## This paragraph" not in text
    assert BODY.split(".")[0] in text.replace("\n", " ")


def test_a_larger_line_is_a_heading_even_without_bold(tmp_path):
    """Some documents separate headings by size alone."""
    text = _extract(
        _pdf([("Introduction", PLAIN, 20), (BODY, PLAIN, 11)]),
        tmp_path,
    )
    assert "## Introduction" in text


def test_headings_are_consistent_regardless_of_what_follows(tmp_path):
    """The bug this replaces: promotion depended on the NEXT line's length.

    Two headings with the same role and the same typography — one introducing a
    sentence, one introducing a short bullet — came out as a styled heading and
    as body text respectively.
    """
    text = _extract(
        _pdf(
            [
                ("Definition", BOLD, 11),
                (BODY, PLAIN, 11),
                ("Key Points", BOLD, 11),
                ("Short one.", PLAIN, 11),
                (BODY, PLAIN, 11),
            ]
        ),
        tmp_path,
    )
    assert "## Definition" in text
    assert "## Key Points" in text


def test_a_line_ending_in_a_full_stop_is_a_sentence_not_a_heading(tmp_path):
    text = _extract(
        _pdf([("This whole line is emphasised.", BOLD, 11), (BODY, PLAIN, 11)]),
        tmp_path,
    )
    assert "## This whole line" not in text


def test_a_document_set_entirely_in_bold_has_no_bold_headings(tmp_path):
    """Bold means nothing when everything is bold — it is the body face."""
    text = _extract(
        _pdf([("Overview", BOLD, 11), (BODY, BOLD, 11), (BODY, BOLD, 11)]),
        tmp_path,
    )
    assert "## Overview" not in text


# --------------------------------------------------------------------------- #
# The structural veto — bold table header cells are the main false positive
# --------------------------------------------------------------------------- #
def test_a_bold_cell_with_a_neighbour_is_not_a_heading(tmp_path):
    """"Type" and "Covers" side by side are a table header row, not headings."""
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 100), "Type", fontname=BOLD, fontsize=11)
    page.insert_text((300, 100), "Covers", fontname=BOLD, fontsize=11)   # same baseline
    page.insert_text((72, 140), BODY, fontname=PLAIN, fontsize=11)
    data = doc.tobytes()
    doc.close()

    text = _extract(data, tmp_path)
    assert "## Type" not in text
    assert "## Covers" not in text


def test_a_bold_line_alone_on_its_row_is_still_a_heading(tmp_path):
    """The counterpart — the veto must not swallow real headings."""
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 100), "Risk Categories", fontname=BOLD, fontsize=11)
    page.insert_text((72, 140), BODY, fontname=PLAIN, fontsize=11)
    data = doc.tobytes()
    doc.close()

    assert "## Risk Categories" in _extract(data, tmp_path)


# --------------------------------------------------------------------------- #
# Layout — the rest of the structure, recovered the same way
#
# Extracted text is Markdown, so the page's own layout must not be left in it:
# four leading spaces is a code block, and lines with no blank between them are
# one paragraph. Both were happening, which is why a list of bullets rendered as
# a monospaced block and a section collapsed into a wall of prose.
# --------------------------------------------------------------------------- #
def _bulleted_pdf() -> bytes:
    """A heading, two bullets drawn as glyph-plus-text, then a sub-bullet."""
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 100), "What It Gives You", fontname=BOLD, fontsize=11)
    for index, (label, rest) in enumerate(
        [("Visibility", " lets you see the risks."), ("Clarity", " tells them apart.")]
    ):
        y = 130 + index * 30
        page.insert_text((90, y), "•", fontname=PLAIN, fontsize=11)
        page.insert_text((108, y), label, fontname=BOLD, fontsize=11)
        page.insert_text((108 + len(label) * 6, y), rest, fontname=PLAIN, fontsize=11)
    page.insert_text((126, 190), "o Nested under the ones above", fontname=PLAIN, fontsize=11)
    data = doc.tobytes()
    doc.close()
    return data


def test_a_drawn_bullet_becomes_a_markdown_list_item(tmp_path):
    text = _extract(_bulleted_pdf(), tmp_path)
    assert "- " in text
    assert "•" not in text, "the glyph itself must not survive into the text"


def test_a_deeper_bullet_is_nested(tmp_path):
    text = _extract(_bulleted_pdf(), tmp_path)
    assert "  - Nested under the ones above" in text


def test_the_letter_o_bullet_is_not_left_in_the_text(tmp_path):
    """Word's second-level bullet is the letter "o", and it read as a word."""
    text = _extract(_bulleted_pdf(), tmp_path)
    assert "- o " not in text


def test_inline_bold_survives_extraction(tmp_path):
    """It was discarded entirely — only whole-line bold became a heading."""
    text = _extract(_bulleted_pdf(), tmp_path)
    assert "**Visibility**" in text


def test_nothing_is_indented_enough_to_become_a_code_block(tmp_path):
    """Four leading spaces is Markdown for "render this as code"."""
    text = _extract(_bulleted_pdf(), tmp_path)
    assert not any(line.startswith("    ") for line in text.split("\n"))


def test_a_gap_the_page_drew_as_distance_becomes_a_space(tmp_path):
    """PDFs position words instead of storing spaces: "2." then "Internal"."""
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 100), "2.", fontname=BOLD, fontsize=11)
    page.insert_text((86, 100), "Internal Controls", fontname=BOLD, fontsize=11)
    page.insert_text((72, 130), BODY, fontname=PLAIN, fontsize=11)
    data = doc.tobytes()
    doc.close()

    text = _extract(data, tmp_path)
    assert "2. Internal Controls" in text
    assert "2.Internal" not in text


# --------------------------------------------------------------------------- #
# Reading order — one column, two columns, and telling them apart
# --------------------------------------------------------------------------- #
def _two_column_pdf(gap: bool = True) -> bytes:
    """A paper in two columns under a full-width title."""
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((60, 60), "A Study of Response Times", fontname=BOLD, fontsize=16)
    right = 330 if gap else 200          # `gap=False` makes the columns overlap
    for i in range(10):
        y = 100 + i * 20
        page.insert_text((60, y), f"Left line {i}. Measured under load", fontsize=9)
        page.insert_text((right, y), f"Right line {i}. Measured again", fontsize=9)
    data = doc.tobytes()
    doc.close()
    return data


def test_two_columns_are_read_one_at_a_time(tmp_path):
    """Sorting by height alone gives left, right, left — unreadable as audio."""
    lines = [l for l in _extract(_two_column_pdf(), tmp_path).split("\n") if l.strip()]
    body = [l for l in lines if l.startswith(("Left", "Right"))]
    assert body[:2] == ["Left line 0. Measured under load", "Left line 1. Measured under load"]
    # Every left line precedes every right line.
    assert max(i for i, l in enumerate(body) if l.startswith("Left")) < min(
        i for i, l in enumerate(body) if l.startswith("Right")
    )


def test_a_full_width_title_stays_above_both_columns(tmp_path):
    text = _extract(_two_column_pdf(), tmp_path)
    assert text.split("\n")[0] == "## A Study of Response Times"


def test_overlapping_text_is_not_mistaken_for_columns(tmp_path):
    """No gutter means no columns, whatever the x positions suggest."""
    lines = [l for l in _extract(_two_column_pdf(gap=False), tmp_path).split("\n") if l.strip()]
    body = [l for l in lines if l.startswith(("Left", "Right"))]
    assert body[0].startswith("Left line 0")
    assert body[1].startswith("Right line 0"), "should stay in visual reading order"


def test_a_bullet_and_its_text_are_never_split_into_columns(tmp_path):
    """The gap between a bullet and its sentence must not read as a gutter.

    Counted rather than matched on the joined text: `insert_text` draws each
    call as its own line, so a fixture cannot produce the multi-span line a real
    PDF has. What it can prove is that the markers still pair one-to-one — a
    gutter found here would split them and change the count.
    """
    text = _extract(_bulleted_pdf(), tmp_path)
    items = [l for l in text.split("\n") if l.lstrip().startswith("- ")]
    assert len(items) == 3, items


def _deck_with_furniture(pages: int = 8, body: str = BODY) -> bytes:
    """A slide deck with a title and copyright repeated in every margin."""
    doc = fitz.open()
    for n in range(pages):
        page = doc.new_page()
        page.insert_text((72, 30), "Operating System Concepts", fontname=PLAIN, fontsize=9)
        page.insert_text((72, 300), f"{body} Page {n}.", fontname=PLAIN, fontsize=11)
        page.insert_text((72, 780), "Silberschatz, Galvin and Gagne", fontname=PLAIN, fontsize=9)
    data = doc.tobytes()
    doc.close()
    return data


def test_a_running_header_is_not_repeated_into_the_text(tmp_path):
    """Read aloud, a slide footer is spoken once per slide — forty times over."""
    text = _extract(_deck_with_furniture(), tmp_path)
    assert "Silberschatz" not in text
    assert "Operating System Concepts" not in text


def test_the_body_survives_furniture_removal(tmp_path):
    text = _extract(_deck_with_furniture(), tmp_path)
    assert text.count("Page 0.") == 1
    assert "Page 7." in text


def test_repeated_body_text_is_not_mistaken_for_furniture(tmp_path):
    """Judging by repetition alone flagged "pass" and "Inputs:" — real content.

    Only the margin makes it safe, so a line repeated in the middle of every
    page stays.
    """
    doc = fitz.open()
    for n in range(8):
        page = doc.new_page()
        page.insert_text((72, 300), "@abstractmethod", fontname=PLAIN, fontsize=11)
        page.insert_text((72, 330), f"{BODY} {n}", fontname=PLAIN, fontsize=11)
    data = doc.tobytes()
    doc.close()

    assert _extract(data, tmp_path).count("@abstractmethod") == 8


def test_a_short_document_keeps_everything(tmp_path):
    """Two pages sharing a line is a coincidence, not a template."""
    text = _extract(_deck_with_furniture(pages=2), tmp_path)
    assert "Silberschatz" in text


def test_a_heading_opening_with_a_list_letter_is_still_a_heading(tmp_path):
    """"a) Business Risk" is a section head whose first letter is lowercase."""
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 100), "a) Business Risk", fontname=BOLD, fontsize=11)
    page.insert_text((72, 130), BODY, fontname=PLAIN, fontsize=11)
    data = doc.tobytes()
    doc.close()

    assert "## a) Business Risk" in _extract(data, tmp_path)


# --------------------------------------------------------------------------- #
# DOCX — the same structure, stated outright rather than inferred
# --------------------------------------------------------------------------- #
def _docx(builder) -> bytes:
    document = Document()
    builder(document)
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


def test_word_heading_styles_become_markdown_headings(tmp_path):
    def build(document):
        document.add_heading("Section One", level=2)
        document.add_paragraph(BODY)

    target = tmp_path / "d.docx"
    target.write_bytes(_docx(build))
    text = docx_extractor.extract(target).text

    assert "## Section One" in text
    assert f"## {BODY}" not in text


def test_word_title_becomes_a_top_level_heading(tmp_path):
    def build(document):
        document.add_heading("The Report", level=0)   # the "Title" style
        document.add_paragraph(BODY)

    target = tmp_path / "d.docx"
    target.write_bytes(_docx(build))
    assert "# The Report" in docx_extractor.extract(target).text


def test_a_word_file_with_no_styled_headings_extracts_plainly(tmp_path):
    def build(document):
        document.add_paragraph("Just a line.")
        document.add_paragraph(BODY)

    target = tmp_path / "d.docx"
    target.write_bytes(_docx(build))
    text = docx_extractor.extract(target).text

    assert "#" not in text
    assert "Just a line." in text


# --------------------------------------------------------------------------- #
# Novel / Book PDF Quality — alternating headers, page numbers, TOC, reflow,
# soft hyphens, invisible Unicode, and tracked ALL-CAPS de-splitting
# --------------------------------------------------------------------------- #
def test_alternating_even_odd_running_headers_and_page_numbers_are_stripped(tmp_path):
    """Alternating verso/recto running headers and margin page numbers must be stripped,
    while preserving the book title/author on the title page and keeping body numbers."""
    doc = fitz.open()
    # Page 1: Title page (title & author sit in the middle body, not running margin)
    p0 = doc.new_page()
    p0.insert_text((180, 260), "The Metamorphosis", fontname=PLAIN, fontsize=22)
    p0.insert_text((195, 320), "FRANZ KAFKA", fontname=PLAIN, fontsize=12)

    # Pages 2..9: Alternating even/odd running headers + bottom margin page numbers
    for n in range(1, 9):
        page = doc.new_page()
        header = "FRANZ KAFKA" if (n % 2 == 1) else "The Metamorphosis"
        page.insert_text((72, 30), header, fontname=PLAIN, fontsize=9)
        page.insert_text(
            (72, 180),
            f"Paragraph {n} explains item 1 and item 2 inside the body prose carefully.",
            fontname=PLAIN,
            fontsize=12,
        )
        # Bare digits, dashed page num on one, Roman on front-like page covered separately
        page.insert_text((280, 800), str(n), fontname=PLAIN, fontsize=11)

    data = doc.tobytes()
    doc.close()

    text = _extract(data, tmp_path)
    assert "## The Metamorphosis" in text
    assert text.count("FRANZ KAFKA") == 1
    assert not any(line.strip().isdigit() for line in text.splitlines())
    assert "item 1 and item 2" in text


def test_cross_page_paragraphs_and_soft_hyphens_rejoin_cleanly(tmp_path):
    """Mid-sentence page breaks (even with mirrored book margins) merge cleanly while
    indented new-page paragraphs stay separated; soft hyphens and U+2060/U+00A0 clean up."""
    from app.services.extraction.typography import clean_unicode, dehyphenate_join

    doc = fitz.open()
    long_left = "This is a full-width narrative line that reaches to the edge."
    # Page 0: ends mid-sentence with line-wrap hyphen
    p0 = doc.new_page(width=420, height=595)
    for k in range(4):
        p0.insert_text((45, 100 + k * 20), long_left, fontname=PLAIN, fontsize=12)
    p0.insert_text((45, 180), "Gregor wanted to give an immediate expla\u00ad", fontname=PLAIN, fontsize=12)

    # Page 1: mirrored left margin (62pt), continues flush-left at 62pt (not indented!),
    # followed by an indented new paragraph at 79pt.
    p1 = doc.new_page(width=420, height=595)
    p1.insert_text((62, 100), "nation to\u00a0Mr. Samsa before leaving this room right away.", fontname=PLAIN, fontsize=12)
    p1.insert_text((62, 120), "Still the same flush paragraph continuing on page two now.", fontname=PLAIN, fontsize=12)
    p1.insert_text((62, 140), "Wrapping nicely down to the third full line of body prose.", fontname=PLAIN, fontsize=12)
    p1.insert_text((62, 160), "And ending the first paragraph cleanly right here.", fontname=PLAIN, fontsize=12)
    p1.insert_text((79, 180), "A second indented paragraph starts cleanly on a new block.", fontname=PLAIN, fontsize=12)

    data = doc.tobytes()
    doc.close()

    text = _extract(data, tmp_path)
    assert "immediate explanation to Mr. Samsa before leaving" in text
    assert "\u00ad" not in text
    assert "\u00a0" not in text
    assert "right here.\n\nA second indented paragraph" in text

    # Direct verification for CID-font soft hyphen (\u00ad) & Word Joiner (\u2060)
    joined, did_hyph = dehyphenate_join("immediate expla\u00ad", clean_unicode("nation\u2060—\u2060today"))
    assert did_hyph is True
    assert joined == "immediate explanation—today"
    assert "\u2060" not in joined


def test_toc_split_rows_merge_and_tracked_caps_desplit_works(tmp_path):
    """TOC lines with dot leaders and same-baseline page numbers merge into clean bullets,
    and tracked ALL-CAPS synthetic spaces drop while real word spaces stay intact."""
    from app.services.extraction.typography import desplit_tracked_caps_chars

    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 100), "Chapter 1 . . . . . . . . . . . . . . . .", fontname=PLAIN, fontsize=12)
    page.insert_text((365, 100), "1", fontname=PLAIN, fontsize=12)
    page.insert_text((72, 120), "Chapter 2 . . . . . . . . . . . . . . . .", fontname=PLAIN, fontsize=12)
    page.insert_text((365, 120), "31", fontname=PLAIN, fontsize=12)
    page.insert_text((72, 160), BODY, fontname=PLAIN, fontsize=12)
    data = doc.tobytes()
    doc.close()

    text = _extract(data, tmp_path)
    assert "- Chapter 1 — p. 1" in text
    assert "- Chapter 2 — p. 31" in text

    # Synthetic zero-padded space inside "DO WNLOAD" vs real padded space inside "AND DO"
    # med_intra = 1.38pt on 9.8pt tracked caps; synthetic O_W = 1.74pt (pad 0), real D_D = 5.22pt (pad 1.38)
    chars = [
        {"c": "A", "bbox": (0.0, 0.0, 7.0, 10.0)},
        {"c": "N", "bbox": (8.38, 0.0, 15.38, 10.0)},
        {"c": "D", "bbox": (16.76, 0.0, 23.76, 10.0)},
        {"c": " ", "bbox": (25.14, 0.0, 27.60, 10.0)},
        {"c": "D", "bbox": (28.98, 0.0, 35.88, 10.0)},
        {"c": "O", "bbox": (37.26, 0.0, 44.17, 10.0)},
        {"c": " ", "bbox": (44.17, 0.0, 45.91, 10.0)},  # synthetic 1.74pt, zero pad!
        {"c": "W", "bbox": (45.91, 0.0, 55.27, 10.0)},
        {"c": "N", "bbox": (56.65, 0.0, 63.53, 10.0)},
    ]
    fixed, tracking_em = desplit_tracked_caps_chars(chars, 9.8)
    assert fixed == "AND DOWN"
    assert tracking_em >= 0.10

