"""Tests for Phase 3b/3c: image description + the embedded-image pass.

Gemma is exercised through the mockable ``ollama_client`` seam, so nothing here
needs a live Ollama server or any model. The DB-mutating idempotency behaviour
(append once, flip the flag) is tested end-to-end against the /process endpoint
in Phase 4 — here we test the pure description logic and the guard predicate.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app.core.config import settings
from app.core.tiers.tier import Tier
from app.models.enums import FileCategory
from app.services.image_understanding import description
from app.services.models import ollama_client


# --------------------------------------------------------------------------- #
# 3b — describe a standalone image
# --------------------------------------------------------------------------- #
def test_describe_image_tier_b_uses_gemma(monkeypatch, tmp_path):
    ready = {}
    monkeypatch.setattr(
        ollama_client, "require_ready", lambda model, host=None: ready.update(model=model)
    )
    monkeypatch.setattr(
        ollama_client,
        "generate_with_image",
        lambda model, prompt, path, host=None: "A red bicycle leaning on a brick wall.",
    )
    img = tmp_path / "pic.png"
    img.write_bytes(b"x")

    out = description.describe_image(img, Tier.B)
    assert out == "A red bicycle leaning on a brick wall."
    assert ready["model"] == settings.OLLAMA_MODEL_TIER_B  # correct tier model


def test_describe_image_tier_d_returns_sentinel(monkeypatch, tmp_path):
    monkeypatch.setattr(
        ollama_client, "require_ready",
        lambda *a, **k: pytest.fail("Tier D has no image model"),
    )
    monkeypatch.setattr(
        ollama_client, "generate_with_image",
        lambda *a, **k: pytest.fail("Tier D has no image model"),
    )
    img = tmp_path / "pic.png"
    img.write_bytes(b"x")
    assert description.describe_image(img, Tier.D) == description.TIER_D_IMAGE_SENTINEL


def test_describe_image_empty_response_falls_back_to_sentinel(monkeypatch, tmp_path):
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(ollama_client, "generate_with_image", lambda *a, **k: "   ")
    img = tmp_path / "pic.png"
    img.write_bytes(b"x")
    assert description.describe_image(img, Tier.A) == description.TIER_C_IMAGE_SENTINEL


# --------------------------------------------------------------------------- #
# 3c — embedded images: ordering + tier gating
# --------------------------------------------------------------------------- #
def test_describe_embedded_images_orders_numerically(monkeypatch, tmp_path):
    embedded = tmp_path / "embedded"
    embedded.mkdir()
    for n in (1, 2, 10):  # created out of lexical order on purpose
        (embedded / f"img_{n}.png").write_bytes(b"x")
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(
        ollama_client,
        "generate_with_image",
        lambda model, prompt, path, host=None: Path(path).name,
    )

    out = description.describe_embedded_images(embedded, Tier.A)
    assert out == ["img_1.png", "img_2.png", "img_10.png"]  # numeric, not lexical


def test_describe_embedded_images_tier_d_returns_empty(tmp_path):
    embedded = tmp_path / "embedded"
    embedded.mkdir()
    (embedded / "img_1.png").write_bytes(b"x")
    assert description.describe_embedded_images(embedded, Tier.D) == []


def test_describe_embedded_images_missing_dir_returns_empty(tmp_path):
    assert description.describe_embedded_images(tmp_path / "nope", Tier.A) == []


# --------------------------------------------------------------------------- #
# 3c — appendix formatting
# --------------------------------------------------------------------------- #
def test_build_embedded_appendix_formats_and_keeps_image_numbers():
    # Image 2 is blank -> skipped, but image 3 keeps its number.
    out = description.build_embedded_appendix(["A cat on a mat.", "  ", "A dog."])
    assert out == "[Embedded image 1: A cat on a mat.]\n\n[Embedded image 3: A dog.]"


def test_append_embedded_descriptions_appends_once():
    out = description.append_embedded_descriptions("Document body.", ["A bar chart."])
    assert out == "Document body.\n\n[Embedded image 1: A bar chart.]"


def test_append_embedded_descriptions_no_descriptions_leaves_text_unchanged():
    assert description.append_embedded_descriptions("Document body.", []) == "Document body."


def test_append_embedded_descriptions_handles_empty_existing_text():
    out = description.append_embedded_descriptions("", ["A bar chart."])
    assert out == "[Embedded image 1: A bar chart.]"


# --------------------------------------------------------------------------- #
# 3c — the guard predicate (idempotency + tier + category gates)
# --------------------------------------------------------------------------- #
def test_should_describe_embedded_true_for_document_on_llm_tiers():
    for tier in (Tier.A, Tier.B, Tier.C):
        assert description.should_describe_embedded(
            category=FileCategory.DOCUMENT,
            embedded_image_count=2,
            already_described=False,
            tier=tier,
        )


def test_should_describe_embedded_false_cases():
    base = dict(
        category=FileCategory.DOCUMENT,
        embedded_image_count=2,
        already_described=False,
        tier=Tier.A,
    )
    assert not description.should_describe_embedded(**{**base, "already_described": True})
    assert not description.should_describe_embedded(**{**base, "embedded_image_count": 0})
    assert not description.should_describe_embedded(**{**base, "category": FileCategory.IMAGE})
    assert not description.should_describe_embedded(**{**base, "tier": Tier.D})


def test_inspect_embedded_images_classifies_duplicates_gifs_and_icons(tmp_path):
    import io
    from PIL import Image

    embedded = tmp_path / "embedded"
    embedded.mkdir()

    def _save(name: str, size: tuple[int, int], color: tuple[int, int, int], fmt: str):
        buf = io.BytesIO()
        Image.new("RGB", size, color).save(buf, format=fmt)
        (embedded / name).write_bytes(buf.getvalue())

    _save("img_1.png", (640, 480), (10, 20, 30), "PNG")    # diagram -> keep
    _save("img_2.png", (640, 480), (10, 20, 30), "PNG")    # duplicate of img_1
    _save("img_3.gif", (220, 220), (40, 50, 60), "GIF")    # sticker GIF -> skip
    _save("img_4.png", (680, 30), (70, 80, 90), "PNG")     # banner/divider -> skip

    items = description.inspect_embedded_images(embedded)
    assert [i["index"] for i in items] == [1, 2, 3, 4]
    assert items[0]["default_selected"] is True
    assert items[1]["is_duplicate"] is True and items[1]["default_selected"] is False
    assert items[2]["filter_reason"] == "GIF graphic" and items[2]["default_selected"] is False
    assert items[3]["filter_reason"] == "Banner / divider" and items[3]["default_selected"] is False


def test_describe_embedded_images_respects_selected_indices(monkeypatch, tmp_path):
    embedded = tmp_path / "embedded"
    embedded.mkdir()
    for n in (1, 2, 3):
        (embedded / f"img_{n}.png").write_bytes(b"x")

    seen: list[str] = []
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(
        ollama_client,
        "generate_with_image",
        lambda model, prompt, path, host=None: seen.append(Path(path).name) or f"Desc {Path(path).name}",
    )

    out = description.describe_embedded_images(embedded, Tier.A, selected_indices=[2])
    assert seen == ["img_2.png"]
    assert out == ["", "Desc img_2.png", ""]
    assert description.build_embedded_appendix(out) == "[Embedded image 2: Desc img_2.png]"


def test_read_vision_bytes_converts_gif_to_png(tmp_path):
    import io
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (64, 64), (120, 40, 200)).save(buf, format="GIF")
    gif_path = tmp_path / "sticker.gif"
    gif_path.write_bytes(buf.getvalue())

    out = ollama_client._read_vision_bytes(gif_path)
    assert out[:8] == b"\x89PNG\r\n\x1a\n"


def test_pdf_positions_recorded_and_lazy_backfilled(tmp_path):
    import io
    import json
    import fitz
    from PIL import Image
    from app.services.extraction.extractors import pdf as pdf_extractor
    from app.services.extraction import image_positions
    from app.services import document_export

    def _png_bytes(color):
        buf = io.BytesIO()
        Image.new("RGB", (180, 140), color).save(buf, format="PNG")
        return buf.getvalue()

    cover_bytes = _png_bytes((20, 40, 80))
    qr_bytes = _png_bytes((200, 30, 30))

    doc = fitz.open()
    # Page 1: cover image only, no text -> should anchor before_start (endLine 0)
    p1 = doc.new_page(width=420, height=595)
    p1.insert_image(fitz.Rect(0, 0, 420, 595), stream=cover_bytes)
    # Page 2: title + intro prose
    p2 = doc.new_page(width=420, height=595)
    p2.insert_text((60, 80), "The Metamorphosis", fontsize=20)
    p2.insert_text((60, 140), "One morning Gregor Samsa woke up.", fontsize=12)
    # Page 3: heading, QR image below it, caption below QR image
    p3 = doc.new_page(width=420, height=595)
    p3.insert_text((60, 60), "READ AND DOWNLOAD FREE BOOKS", fontsize=14)
    p3.insert_image(fitz.Rect(140, 110, 240, 210), stream=qr_bytes)
    p3.insert_text((60, 250), "Scan the code or go to example.org", fontsize=11)

    upload_dir = tmp_path / "upload"
    upload_dir.mkdir()
    pdf_path = upload_dir / "original.pdf"
    embedded_dir = upload_dir / "embedded"
    doc.save(pdf_path)
    doc.close()

    res = pdf_extractor.extract(pdf_path, embedded_dir=embedded_dir)
    assert res.embedded_image_count == 2
    pos_file = embedded_dir / "positions.json"
    assert pos_file.is_file()
    raw = json.loads(pos_file.read_text(encoding="utf-8"))
    assert raw["page_count"] == 3
    assert raw["images"]["1"]["placement"] == "before_start"
    assert raw["images"]["1"]["page"] == 1
    assert raw["images"]["2"]["page"] == 3
    assert "READ AND DOWNLOAD FREE BOOKS" in raw["images"]["2"]["before_text"]
    assert "Scan the code" in raw["images"]["2"]["after_text"]

    # Delete positions.json and verify inspect_embedded_images backfills it lazily
    pos_file.unlink()
    items = description.inspect_embedded_images(embedded_dir)
    assert pos_file.is_file()
    assert items[0]["placement"] == "before_start"
    assert items[1]["page"] == 3
    assert "FREE BOOKS" in (items[1]["before_text"] or "")

    # Verify document_export places cover at line 0 and QR after simulated tracked-space heading
    body = "\n".join(
        [
            "## The Metamorphosis",
            "",
            "One morning Gregor Samsa woke up.",
            "",
            "#### READ AND DOWNLOAD FREE BOOKS",
            "",
            "Scan the code or go to example.org",
            "",
            "Chapter 1 begins here.",
        ]
    )
    anchors, page_count = image_positions.ensure_positions(embedded_dir)
    # Simulate PyMuPDF tracked ALL-CAPS synthetic space in before_text
    anchors[2]["before_text"] = "READ AND DO WNLOAD FREE BOOKS"
    imgs = [
        {"index": 1, "description": "Book cover."},
        {"index": 2, "description": "QR code."},
    ]
    placements = document_export.compute_inline_image_placements(
        body, imgs, anchors=anchors, page_count=page_count
    )
    assert [im["index"] for im in placements.get(0, [])] == [1]
    assert [im["index"] for im in placements.get(5, [])] == [2]

    blocks = document_export._build_document_blocks(
        f"{body}\n\n[Embedded image 1: Cover]\n\n[Embedded image 2: QR]",
        embedded_images_dir=embedded_dir,
    )
    assert blocks[0]["kind"] == "embedded_image" and blocks[0]["index"] == 1
    heading_pos = next(
        i for i, b in enumerate(blocks) if b.get("kind", "").startswith("h") and "READ AND DOWNLOAD" in b.get("text", "")
    )
    assert blocks[heading_pos + 1]["kind"] == "embedded_image"
    assert blocks[heading_pos + 1]["index"] == 2


def test_docx_and_pptx_extract_write_positions_json(tmp_path):
    import io
    import docx
    from docx.shared import Inches
    from PIL import Image
    from pptx import Presentation
    from pptx.util import Inches as PptxInches
    from app.services.extraction.extractors import docx as docx_extractor
    from app.services.extraction.extractors import pptx as pptx_extractor
    from app.services.extraction import image_positions

    buf = io.BytesIO()
    Image.new("RGB", (120, 120), (40, 160, 90)).save(buf, format="PNG")
    img_path = tmp_path / "pic.png"
    img_path.write_bytes(buf.getvalue())

    # DOCX with intro paragraph -> inline picture -> trailing paragraph
    d = docx.Document()
    d.add_paragraph("Before DOCX picture.")
    d.add_picture(str(img_path), width=Inches(1.5))
    d.add_paragraph("After DOCX picture.")
    docx_file = tmp_path / "sample.docx"
    d.save(docx_file)

    docx_embed = tmp_path / "docx_embed"
    res_d = docx_extractor.extract(docx_file, embedded_dir=docx_embed)
    assert res_d.embedded_image_count == 1
    d_pos, _ = image_positions.load_positions(docx_embed)
    assert "Before DOCX picture." in d_pos[1]["before_text"]
    assert "After DOCX picture." in d_pos[1]["after_text"]

    # PPTX with slide 1 text -> slide 2 title + image
    prs = Presentation()
    s1 = prs.slides.add_slide(prs.slide_layouts[5])
    s1.shapes.title.text = "Deck Title"
    s2 = prs.slides.add_slide(prs.slide_layouts[5])
    s2.shapes.title.text = "Architecture Diagram"
    s2.shapes.add_picture(str(img_path), PptxInches(1), PptxInches(2), width=PptxInches(2))
    pptx_file = tmp_path / "sample.pptx"
    prs.save(pptx_file)

    pptx_embed = tmp_path / "pptx_embed"
    res_p = pptx_extractor.extract(pptx_file, embedded_dir=pptx_embed)
    assert res_p.embedded_image_count == 1
    p_pos, p_pages = image_positions.load_positions(pptx_embed)
    assert p_pages == 2
    assert p_pos[1]["page"] == 2
    assert "Architecture Diagram" in p_pos[1]["before_text"]
