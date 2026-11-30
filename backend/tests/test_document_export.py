"""Tests for the formatted Word export (§5.13).

The point of the feature is that structure SURVIVES. A plain-text download of a
Markdown summary hands back a wall of prose with literal `##` and `**` in it, so
these tests assert on the actual paragraph styles inside the generated .docx —
not merely that some bytes came back.
"""

from __future__ import annotations

import io

import pytest
from docx import Document
from fastapi.testclient import TestClient

from app.core.config import settings
from app.services import document_export

PASSWORD = "supersecret"

SAMPLE = """## Renewable Energy

Coastal areas suit renewable energy well.

- **Wind power** is reliable offshore
- *Tidal energy* is predictable
  - Driven by gravity
- Costs are higher because of `corrosion`

## Why It Matters

1. Grid operators can plan supply
2. Less visual impact

> Predictability is the real advantage.
"""


def _auth(client: TestClient, email: str) -> dict[str, str]:
    client.post(
        "/api/auth/signup",
        json={"name": "Ex Porter", "email": email, "password": PASSWORD},
    )
    token = client.post(
        "/api/auth/login", data={"username": email, "password": PASSWORD}
    ).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(autouse=True)
def _tmp_storage(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path / "storage"))


def _open(data: bytes) -> Document:
    return Document(io.BytesIO(data))


def _styles(doc: Document) -> list[str]:
    return [p.style.name for p in doc.paragraphs if p.text.strip()]


def _texts(doc: Document) -> list[str]:
    return [p.text for p in doc.paragraphs if p.text.strip()]


# --------------------------------------------------------------------------- #
# Structure survives — the whole reason this exists
# --------------------------------------------------------------------------- #
def test_headings_become_real_word_headings():
    doc = _open(document_export.markdown_to_docx(SAMPLE))
    styles = _styles(doc)
    assert any(s.startswith("Heading") for s in styles)
    # And the marker characters are gone from the text itself.
    assert all("##" not in t for t in _texts(doc))


def test_headings_carry_no_colour():
    """Hierarchy is size and weight; Word's template supplies a blue that isn't ours."""
    doc = _open(document_export.markdown_to_docx(SAMPLE, title="A Report"))
    for name in ("Title", "Heading 1", "Heading 2", "Heading 3", "Heading 4"):
        colour = doc.styles[name].font.color
        assert colour.rgb is not None and str(colour.rgb) == "000000", name
        # An explicit RGB is not enough — Word resolves w:themeColor first.
        assert colour.theme_color is None, f"{name} kept a theme colour"


def test_headings_are_bold_and_larger_than_the_body():
    doc = _open(document_export.markdown_to_docx(SAMPLE))
    body = doc.styles["Normal"].font.size
    for name in ("Heading 1", "Heading 2", "Heading 3"):
        style = doc.styles[name]
        assert style.font.bold, name
        assert style.font.size > body, name


def test_heading_sizes_descend_by_level():
    doc = _open(document_export.markdown_to_docx(SAMPLE))
    sizes = [doc.styles[f"Heading {n}"].font.size for n in (1, 2, 3, 4)]
    assert sizes == sorted(sizes, reverse=True), sizes


def test_a_heading_is_promoted_whatever_length_follows_it():
    """The inconsistency this replaces: promotion hung on the NEXT line's length.

    Both of these are headings in the same document with the same role. One
    introduced a sentence and became a styled heading; the other introduced a
    short bullet and stayed body text.
    """
    doc = _open(
        document_export.markdown_to_docx(
            "Definition\n\nA long explanatory sentence that runs well past sixty "
            "characters in total.\n\nKey Points\n\n- Short one\n- Another\n"
        )
    )
    headings = {p.text for p in doc.paragraphs if p.style.name.startswith("Heading")}
    assert {"Definition", "Key Points"} <= headings, headings


def test_glyph_bullets_convert_even_when_the_text_already_has_headings():
    """Extracted PDF text now arrives with real `##` AND literal `•` bullets."""
    doc = _open(document_export.markdown_to_docx("## Key Points\n\n• First\n• Second\n"))
    styles = _styles(doc)
    assert any(s.startswith("List Bullet") for s in styles), styles
    assert "•" not in "\n".join(_texts(doc))


def test_bullets_become_list_paragraphs():
    doc = _open(document_export.markdown_to_docx(SAMPLE))
    assert any(s.startswith("List Bullet") for s in _styles(doc))


def test_numbered_items_become_numbered_lists():
    doc = _open(document_export.markdown_to_docx(SAMPLE))
    assert any(s.startswith("List Number") for s in _styles(doc))


def test_nested_bullet_uses_a_deeper_list_level():
    doc = _open(document_export.markdown_to_docx(SAMPLE))
    bullets = [s for s in _styles(doc) if s.startswith("List Bullet")]
    assert any(s != "List Bullet" for s in bullets), bullets


def test_no_markdown_characters_leak_into_the_document():
    """The failure this replaces: literal ## and ** in the downloaded file."""
    doc = _open(document_export.markdown_to_docx(SAMPLE))
    body = "\n".join(_texts(doc))
    for marker in ("##", "**", "`"):
        assert marker not in body, f"{marker!r} leaked into the document"


def test_bold_and_italic_become_character_formatting():
    doc = _open(document_export.markdown_to_docx("Some **bold** and *slanted* text here."))
    runs = [r for p in doc.paragraphs for r in p.runs]
    assert any(r.bold and r.text == "bold" for r in runs)
    assert any(r.italic and r.text == "slanted" for r in runs)


def test_an_escaped_character_is_printed_without_its_backslash():
    """The backslash is Markdown's notation, not a character in the document.

    Text edited in the rich editor comes back carrying these wherever the
    document contains something Markdown would otherwise read as markup — an
    HTML lesson returns with `\\<div>` — and they were printed as written.
    """
    doc = _open(document_export.markdown_to_docx("A tag looks like \\<div class=\"x\">."))
    body = "\n".join(_texts(doc))
    assert '<div class="x">' in body
    assert "\\" not in body


def test_an_escaped_marker_is_not_read_as_formatting():
    """`\\*\\*Example:\\*\\*` asks for asterisks on the page, not bold text."""
    doc = _open(document_export.markdown_to_docx("Literally \\*\\*Example:\\*\\* here."))
    runs = [r for p in doc.paragraphs for r in p.runs]
    body = "\n".join(_texts(doc))
    assert "**Example:**" in body
    assert not any(r.bold for r in runs), [(r.text, r.bold) for r in runs]


def test_link_keeps_its_label_and_drops_the_url():
    doc = _open(document_export.markdown_to_docx("See [the appendix](http://x.test/a) now."))
    body = "\n".join(_texts(doc))
    assert "the appendix" in body
    assert "http" not in body


def test_title_is_included_when_given():
    doc = _open(document_export.markdown_to_docx("Body text.", title="Report — Summary"))
    assert "Report — Summary" in _texts(doc)[0]


def test_plain_prose_still_produces_paragraphs():
    doc = _open(document_export.markdown_to_docx("First line.\n\nSecond line."))
    assert _texts(doc) == ["First line.", "Second line."]


def test_soft_wrapped_lines_join_into_one_paragraph():
    """Markdown treats single newlines as continuations, and so must we."""
    doc = _open(document_export.markdown_to_docx("One line\ncontinues here.\n\nNew para."))
    assert _texts(doc) == ["One line continues here.", "New para."]


@pytest.mark.parametrize("text", ["", "   ", "\n\n"])
def test_empty_input_still_produces_a_valid_document(text):
    """Never raise — an empty export is better than a 500."""
    doc = _open(document_export.markdown_to_docx(text))
    assert doc is not None


# --------------------------------------------------------------------------- #
# Endpoint
# --------------------------------------------------------------------------- #
def _uploaded(client: TestClient, headers, text: str) -> int:
    r = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("notes.txt", text.encode(), "text/plain")},
    )
    return r.json()["id"]


def test_export_full_text_returns_a_docx(client: TestClient):
    headers = _auth(client, "exp@x.com")
    fid = _uploaded(client, headers, "Coastal wind is steady and reliable enough.")

    r = client.get(f"/api/files/{fid}/export/full_text", headers=headers)
    assert r.status_code == 200, r.text
    assert "wordprocessingml" in r.headers["content-type"]
    assert "attachment" in r.headers["content-disposition"]
    assert ".docx" in r.headers["content-disposition"]
    # It really is a Word file, not just bytes with the right header.
    assert "Coastal wind" in "\n".join(_texts(_open(r.content)))


def test_export_of_an_ungenerated_mode_is_400(client: TestClient):
    headers = _auth(client, "notyet@x.com")
    fid = _uploaded(client, headers, "Coastal wind is steady and reliable enough.")

    r = client.get(f"/api/files/{fid}/export/summarize", headers=headers)
    assert r.status_code == 400
    assert "nothing to export" in r.json()["detail"].lower()


def test_export_requires_auth(client: TestClient):
    assert client.get("/api/files/1/export/full_text").status_code == 401


def test_export_of_another_users_file_is_404(client: TestClient):
    alice = _auth(client, "alice_x@x.com")
    fid = _uploaded(client, alice, "Coastal wind is steady and reliable enough.")
    bob = _auth(client, "bob_x@x.com")
    assert client.get(f"/api/files/{fid}/export/full_text", headers=bob).status_code == 404


def test_non_ascii_filename_is_encoded_not_dropped(client: TestClient):
    """A quoted filename cannot carry non-ASCII, so filename* must be present."""
    headers = _auth(client, "unicode@x.com")
    r = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("résumé notes.txt", b"Some readable content here.", "text/plain")},
    )
    fid = r.json()["id"]

    got = client.get(f"/api/files/{fid}/export/full_text", headers=headers)
    assert got.status_code == 200
    disposition = got.headers["content-disposition"]
    assert "filename*=UTF-8''" in disposition
    # The plain fallback must stay ASCII so the header itself remains valid.
    plain = disposition.split('filename="')[1].split('"')[0]
    assert plain.isascii()


def _create_tiny_png(path) -> None:
    from PIL import Image

    img = Image.new("RGB", (120, 80), color=(77, 150, 255))
    img.save(path, format="PNG")


def test_docx_embeds_inline_images_at_contextual_position(tmp_path):
    """Embedded diagram image & analysis appear inline where referenced, not as raw brackets."""
    img_dir = tmp_path / "embedded"
    img_dir.mkdir(parents=True, exist_ok=True)
    _create_tiny_png(img_dir / "img_1.png")

    raw = (
        "## Decorator Pattern\n\n"
        "Let's understand this with the help of diagram:\n\n"
        "## Key Components\n\n"
        "- **Component:** Base interface\n\n"
        "[Embedded image 1: Oval diagram showing Pizza inside Capsicum. "
        'Text inside image: "Pizza getCost()"]'
    )
    doc = _open(
        document_export.markdown_to_docx(
            raw, title="Decorator Notes", embedded_images_dir=img_dir
        )
    )
    texts = _texts(doc)
    joined = "\n".join(texts)

    assert len(doc.inline_shapes) == 1
    assert "[Embedded image" not in joined
    assert "AI Visual Analysis:" in joined
    assert 'Text Inside Diagram: "Pizza getCost()"' in joined

    diag_idx = next(i for i, t in enumerate(texts) if "Diagram / Image 1" in t)
    next_sec_idx = next(i for i, t in enumerate(texts) if "Key Components" in t)
    assert diag_idx < next_sec_idx


def test_clipboard_payload_includes_word_rtf_html_and_inline_image(tmp_path):
    img_dir = tmp_path / "embedded_clip"
    img_dir.mkdir(parents=True, exist_ok=True)
    _create_tiny_png(img_dir / "img_1.png")

    raw = (
        "## Overview\n\n"
        "See the diagram below:\n\n"
        "- **Bold item** and *italic*\n\n"
        "[Embedded image 1: Flow diagram connecting nodes.]"
    )
    payload = document_export.markdown_to_clipboard_payload(
        raw, title="Overview Doc", embedded_images_dir=img_dir
    )

    assert "\\stylesheet" in payload["rtf"]
    assert "\\s2\\sb" in payload["rtf"]
    assert "{\\b Bold item}" in payload["rtf"]
    assert "\\pict\\pngblip" in payload["rtf"]

    assert "<h2" in payload["html"]
    assert "<strong>Bold item</strong>" in payload["html"]
    assert "data:image/png;base64," in payload["html"]

    assert "[Embedded image" not in payload["text"]
    assert "AI Visual Analysis: Flow diagram connecting nodes." in payload["text"]


def test_export_clipboard_endpoint_returns_rtf_html_text(client: TestClient):
    headers = _auth(client, "clip@x.com")
    fid = _uploaded(client, headers, "## Heading One\n\nA **bold** study point.")

    res = client.get(f"/api/files/{fid}/export/full_text/clipboard", headers=headers)
    assert res.status_code == 200, res.text
    body = res.json()
    assert "\\stylesheet" in body["rtf"]
    assert "<strong>bold</strong>" in body["html"]
    assert "A bold study point." in body["text"]
