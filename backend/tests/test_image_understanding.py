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
