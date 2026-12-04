"""Export text as a formatted Word document (§5.13).

Summarize and Explain are generated as Markdown so the screen can show headings
and bullet points. A plain-text download throws all of that away — the user gets
a wall of prose with literal `##` and `**` in it, which is worse than what they
were looking at.

This walks the same Markdown and produces a real ``.docx``: heading styles,
bullet and numbered lists (including one level of nesting), and bold/italic/code
as character formatting. The result is editable in Word, Google Docs, or
LibreOffice, which a PDF would not be.

``python-docx`` is already a dependency — it is how DOCX uploads are *read* — so
this adds no install weight. That is why Word is the export format and PDF is not:
the usable PDF renderers need system libraries (GTK for WeasyPrint), which would
have to be present on every machine of an app that ships to run offline.

Everything here is pure: it takes text and returns bytes, touching neither the
database nor the filesystem.
"""

from __future__ import annotations

import base64
import html as html_lib
import io
from pathlib import Path
import re

from app.services.extraction import image_positions
from app.services.text_reflow import unwrap_wrapped_lines

_EMBEDDED_MARKER = re.compile(r"\[Embedded image\s+(\d+)\s*:\s*")
_TEXT_IN_IMAGE_PATTERNS = (
    re.compile(
        r'(?:visible\s+)?text(?:\s+(?:in\s+the\s+|inside\s+(?:the\s+)?)?image)?\s*(?:reads|says|:)\s*["“]([^"”]+)["”]',
        re.IGNORECASE,
    ),
    re.compile(
        r"the\s+(?:visible\s+)?text\s+(?:reads|says)\s*:?\s*(.+)$",
        re.IGNORECASE,
    ),
)
_IMG_HIGH_PRIORITY = re.compile(
    r"\b(?:diagram|figure|illustration|flowchart|shown\s+below|image\s+below|pictured\s+below)\b",
    re.IGNORECASE,
)
_IMG_STRUCT_HEADING = re.compile(
    r"\b(?:structure|architecture|diagram|figure|overview|workflow|visual|report|attack|breach|malware|policy|outline)\b",
    re.IGNORECASE,
)
_IMG_MED_PRIORITY = re.compile(
    r"\b(?:structure|components|architecture|consists\s+of|illustrated|following\s+example|report|attacks?|malware|statistics)\b",
    re.IGNORECASE,
)

# --- block-level patterns (mirrors audio/speech_text.py, different output) --- #
_HEADING = re.compile(r"^[ \t]{0,3}(?P<hashes>#{1,6})[ \t]+(?P<text>.+?)[ \t]*#*$")
_BULLET = re.compile(r"^(?P<indent>[ \t]*)[-*+][ \t]+(?P<text>.+)$")
_ORDERED = re.compile(r"^(?P<indent>[ \t]*)\d+[.)][ \t]+(?P<text>.+)$")
_QUOTE = re.compile(r"^[ \t]*>[ \t]?(?P<text>.*)$")
_RULE = re.compile(r"^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$")
_FENCE = re.compile(r"^[ \t]*(?:```|~~~)")

# --- inline formatting ------------------------------------------------------ #
# Ordered longest-first so `**bold**` is never read as two `*italic*` markers.
#
# The leading lookbehind keeps an *escaped* marker out of the match. `\*` means
# a literal asterisk, and a document that spells out `\*\*Example:\*\*` wants
# those characters on the page, not bold text — reading it as a marker both
# bolded the wrong span and stranded a backslash inside it.
_INLINE = re.compile(
    r"(?<!\\)(?:"
    r"(?P<bold_italic>\*\*\*(?P<bi>.+?)\*\*\*)"
    r"|(?P<bold>\*\*(?P<b>.+?)\*\*|__(?P<b2>.+?)__)"
    r"|(?P<italic>\*(?P<i>[^*]+?)\*|_(?P<i2>[^_]+?)_)"
    r"|(?P<code>`(?P<c>[^`]+?)`)"
    r"|(?P<link>\[(?P<label>[^\]]*)\]\([^)]*\))"
    r")"
)

# Markdown's "this character is itself": `\<` is a less-than sign, and the
# backslash is notation. Text that has been through the rich editor carries these
# wherever the document contains a character Markdown would otherwise read as
# markup — an HTML lesson comes back with `\<div>` — and without this the
# backslashes were printed into the exported document.
_ESCAPE = re.compile(r"\\([!-/:-@\[-`{-~])")


def _literal(text: str) -> str:
    """Resolve Markdown escapes to the characters they stand for."""
    return _ESCAPE.sub(r"\1", text)


# Typography. Word's default template gives 11pt body, a Heading 2 barely larger
# than it, and a blue theme colour on every heading — so an exported document
# announced itself in colour while barely distinguishing a section head from the
# prose under it.
#
# The rule here is the one a printed handout uses: size and weight carry the
# hierarchy, and nothing carries it with colour. Headings are bold and clearly
# larger; body text is plain. That reads the same in greyscale, photocopied, and
# on a screen at any contrast setting — which colour does not.
#
# These are applied to the document's own styles rather than to each run, so the
# result stays editable: changing "Heading 2" in Word restyles every heading at
# once, which is what someone who opens this in Word will expect.
_BODY_PT = 12

# Sized so adjacent levels are actually distinguishable at a glance. `##` is by
# far the most common heading in our output, so Heading 2 gets a size that reads
# as a real section head rather than emphasised body text. Heading 4 matches the
# body size and is separated by weight alone — past that, extra sizes stop
# helping and just look inconsistent.
_HEADING_PT = {1: 18, 2: 15, 3: 13, 4: 12}
_TITLE_PT = 20

# Explicit black. Word's built-in headings carry a blue *theme* colour, so
# leaving the colour alone is not the same as having none — it has to be
# overridden or the template's blue comes back.
_INK = (0x00, 0x00, 0x00)


def parse_extracted_text_images(text: str | None) -> tuple[str, list[dict], bool]:
    """Split ``[Embedded image N: ...]`` blocks out of ``extracted_text``."""
    if not text:
        return "", [], False

    markers: list[tuple[int, int, int]] = []
    for match in _EMBEDDED_MARKER.finditer(text):
        markers.append((match.start(), match.end(), int(match.group(1))))

    if not markers:
        return text.strip(), [], False

    images: list[dict] = []
    for i, (_start, content_start, idx) in enumerate(markers):
        end = markers[i + 1][0] if i + 1 < len(markers) else len(text)
        raw_desc = text[content_start:end].strip()
        if raw_desc.endswith("]"):
            raw_desc = raw_desc[:-1].strip()
        images.append({"index": idx, "description": raw_desc})

    body = text[: markers[0][0]].strip()
    return body, images, len(images) > 0


def _split_image_text(description: str) -> tuple[str, str | None]:
    for pat in _TEXT_IN_IMAGE_PATTERNS:
        m = pat.search(description)
        if m and m.group(1):
            prose = (description[: m.start()] + description[m.end() :]).strip()
            return prose, m.group(1).strip()
    return description.strip(), None


def _parse_markdown_blocks(source: str) -> list[dict]:
    raw_lines = source.split("\n")
    blocks: list[dict] = []
    in_fence = False
    i = 0

    while i < len(raw_lines):
        trimmed = raw_lines[i].strip()
        if re.match(r"^(?:```|~~~)", trimmed):
            in_fence = not in_fence
            i += 1
            continue
        if in_fence or not trimmed or trimmed.startswith("|"):
            i += 1
            continue

        if re.match(r"^#{1,6}\s+", trimmed):
            blocks.append(
                {
                    "start_line": i + 1,
                    "end_line": i + 1,
                    "text": trimmed,
                    "is_heading": True,
                }
            )
            i += 1
            continue

        is_list = bool(re.match(r"^(?:[-*+]\s|\d+\.\s)", trimmed))
        text_parts = [trimmed]
        while i + 1 < len(raw_lines):
            nxt = raw_lines[i + 1].strip()
            if (
                not nxt
                or re.match(r"^(?:```|~~~)", nxt)
                or re.match(r"^#{1,6}\s+", nxt)
                or nxt.startswith("|")
            ):
                break
            if is_list != bool(re.match(r"^(?:[-*+]\s|\d+\.\s)", nxt)):
                break
            text_parts.append(nxt)
            i += 1

        blocks.append(
            {
                "start_line": i + 1 - len(text_parts) + 1,
                "end_line": i + 1,
                "text": " ".join(text_parts),
                "is_heading": False,
            }
        )
        i += 1

    return blocks


def _find_anchor_block(
    block_keys: list[str],
    needle: str,
    mode: str,
    expected_ratio: float | None,
    min_block_idx: int,
) -> int | None:
    key = image_positions.compact_alnum(needle)
    if len(key) < 6 or not block_keys:
        return None

    probes: list[str] = []
    for length in (64, 32, 18):
        if len(key) >= min(length, 6):
            probe = key[-length:] if mode == "tail" else key[:length]
            if len(probe) >= 6 and probe not in probes:
                probes.append(probe)

    candidates: list[int] = []
    for probe in probes:
        candidates = [bi for bi, bk in enumerate(block_keys) if probe in bk]
        if candidates:
            break

    if not candidates:
        candidates = [
            bi
            for bi, bk in enumerate(block_keys)
            if len(bk) >= 8 and (key.endswith(bk) if mode == "tail" else key.startswith(bk))
        ]

    if not candidates:
        return None

    total = max(1, len(block_keys) - 1)
    if expected_ratio is not None:
        return min(
            candidates,
            key=lambda bi: (abs((bi / total) - expected_ratio) - (0.02 if bi >= min_block_idx else 0.0), bi),
        )
    after_cursor = [bi for bi in candidates if bi >= min_block_idx]
    return after_cursor[0] if after_cursor else candidates[0]


def compute_inline_image_placements(
    source: str,
    images: list[dict],
    anchors: dict[int, dict] | None = None,
    page_count: int | None = None,
) -> dict[int, list[dict]]:
    """Place analyzed embedded images using source anchors, falling back to heuristics."""
    placements: dict[int, list[dict]] = {}
    if not source or not images:
        return placements

    blocks = _parse_markdown_blocks(source)
    if not blocks:
        return placements

    anchor_map = anchors or {}
    block_keys = [image_positions.compact_alnum(b["text"]) for b in blocks]
    unanchored: list[dict] = []
    min_block_idx = 0

    for img in images:
        idx = img.get("index")
        anchor = anchor_map.get(idx) if idx is not None else None
        has_anchor = bool(
            anchor
            and (
                anchor.get("placement")
                or anchor.get("before_text")
                or anchor.get("after_text")
                or anchor.get("page") is not None
            )
        )
        if not has_anchor or anchor is None:
            unanchored.append(img)
            continue

        page = anchor.get("page")
        y_ratio = anchor.get("y_ratio")
        eff_pages = anchor.get("page_count") or page_count
        expected_ratio: float | None = None
        if isinstance(page, int) and page >= 1 and isinstance(eff_pages, int) and eff_pages > 0:
            yr = float(y_ratio) if isinstance(y_ratio, (int, float)) else 0.5
            expected_ratio = max(0.0, min(1.0, ((page - 1) + yr) / eff_pages))

        before_text = (anchor.get("before_text") or "").strip()
        after_text = (anchor.get("after_text") or "").strip()
        placement = anchor.get("placement")

        if placement == "before_start" or (
            not before_text and page == 1 and float(y_ratio or 0.0) < 0.2
        ):
            placements.setdefault(0, []).append(img)
            continue

        bi = (
            _find_anchor_block(block_keys, before_text, "tail", expected_ratio, min_block_idx)
            if before_text
            else None
        )
        if bi is not None:
            min_block_idx = max(min_block_idx, bi)
            placements.setdefault(blocks[bi]["end_line"], []).append(img)
            continue

        ai = (
            _find_anchor_block(block_keys, after_text, "head", expected_ratio, min_block_idx)
            if after_text
            else None
        )
        if ai is not None:
            min_block_idx = max(min_block_idx, ai)
            end_line = 0 if ai == 0 else blocks[ai - 1]["end_line"]
            placements.setdefault(end_line, []).append(img)
            continue

        if expected_ratio is not None:
            if page == 1 and float(y_ratio or 0.0) < 0.15 and expected_ratio <= 0.01:
                end_line = 0
            else:
                pos_idx = round(expected_ratio * (len(blocks) - 1))
                end_line = blocks[pos_idx]["end_line"]
            placements.setdefault(end_line, []).append(img)
            continue

        unanchored.append(img)

    if not unanchored:
        return placements

    scored: list[tuple[int, int]] = []
    for idx, b in enumerate(blocks):
        if b["is_heading"]:
            continue
        prev = blocks[idx - 1] if idx > 0 else None
        prev_struct = bool(
            prev and prev["is_heading"] and _IMG_STRUCT_HEADING.search(prev["text"])
        )
        txt = b["text"]
        if _IMG_HIGH_PRIORITY.search(txt):
            score = 3
        elif prev_struct or (
            _IMG_MED_PRIORITY.search(txt)
            and (txt.endswith(":") or txt.startswith("**") or txt.startswith("http"))
        ):
            score = 2
        else:
            score = 1
        scored.append((b["end_line"], score))

    if not scored:
        scored = [(b["end_line"], 1) for b in blocks]

    chosen: list[int] = []

    def try_pick(end_line: int) -> None:
        if len(chosen) >= len(unanchored):
            return
        if any(abs(line - end_line) < 2 for line in chosen):
            return
        chosen.append(end_line)

    for end_line, score in scored:
        if score == 3:
            try_pick(end_line)
    for end_line, score in scored:
        if score == 2:
            try_pick(end_line)

    if len(chosen) < len(unanchored):
        remaining = [end_line for end_line, _ in scored if end_line not in chosen]
        needed = len(unanchored) - len(chosen)
        for k in range(needed):
            if not remaining:
                break
            pick_idx = min(
                len(remaining) - 1,
                ((k + 1) * len(remaining)) // (needed + 1),
            )
            cand = remaining[pick_idx]
            if cand not in chosen:
                chosen.append(cand)

    cycle = 0
    while len(chosen) < len(unanchored) and scored:
        chosen.append(scored[cycle % len(scored)][0])
        cycle += 1

    chosen.sort()
    for idx, end_line in enumerate(chosen):
        if idx >= len(unanchored):
            break
        placements.setdefault(end_line, []).append(unanchored[idx])

    return placements


def _resolve_embedded_image_path(images_dir: Path | None, index: int) -> Path | None:
    if images_dir is None or not images_dir.is_dir():
        return None
    for ext in (".png", ".jpg", ".jpeg", ".webp", ".gif"):
        candidate = images_dir / f"img_{index}{ext}"
        if candidate.is_file():
            return candidate
    matches = sorted(images_dir.glob(f"img_{index}.*"))
    return matches[0] if matches and matches[0].is_file() else None


def _prepare_png_bytes(
    image_path: Path | None,
    *,
    max_width_px: int = 1000,
) -> tuple[bytes, int, int] | None:
    if image_path is None or not image_path.is_file():
        return None
    try:
        from PIL import Image

        with Image.open(image_path) as im:
            if im.mode not in ("RGB", "RGBA"):
                im = im.convert("RGBA" if "A" in im.getbands() else "RGB")
            w, h = im.size
            if w <= 0 or h <= 0:
                return None
            if w > max_width_px:
                new_h = max(1, round(h * (max_width_px / w)))
                resampling = getattr(getattr(Image, "Resampling", Image), "LANCZOS", Image.BICUBIC)
                im = im.resize((max_width_px, new_h), resampling)
                w, h = im.size
            buf = io.BytesIO()
            im.save(buf, format="PNG")
            return buf.getvalue(), w, h
    except Exception:
        return None


def _fit_picture_inches(w_px: int, h_px: int) -> tuple[float, float]:
    max_w_in = 5.4
    max_h_in = 4.2
    w_in = max(1.6, w_px / 96.0)
    h_in = max(0.6, h_px / 96.0)
    scale = min(1.0, max_w_in / w_in, max_h_in / h_in)
    return w_in * scale, h_in * scale


def _build_document_blocks(
    text: str,
    embedded_images_dir: Path | None = None,
) -> list[dict]:
    """Parse text into structured blocks with analyzed diagrams placed inline."""
    body, images, parse_ok = parse_extracted_text_images(text)
    if not parse_ok or not images:
        return _blocks(_with_inferred_structure(text or ""))

    anchors, page_count = (
        image_positions.ensure_positions(embedded_images_dir)
        if embedded_images_dir is not None
        else ({}, None)
    )
    placements = compute_inline_image_placements(
        body, images, anchors=anchors, page_count=page_count
    )
    if not placements:
        out = _blocks(_with_inferred_structure(body)) if body else []
        for img in images:
            out.append(_make_image_block(img, embedded_images_dir))
        return out

    lines = body.split("\n")
    target_lines = sorted(placements.keys())
    placed_indices: set[int] = set()
    out: list[dict] = []
    cursor = 0

    for end_line in target_lines:
        clamped_end = min(len(lines), max(cursor, end_line))
        chunk = "\n".join(lines[cursor:clamped_end]).strip()
        if chunk:
            out.extend(_blocks(_with_inferred_structure(chunk)))
        for img in placements[end_line]:
            placed_indices.add(img["index"])
            out.append(_make_image_block(img, embedded_images_dir))
        cursor = clamped_end

    if cursor < len(lines):
        tail = "\n".join(lines[cursor:]).strip()
        if tail:
            out.extend(_blocks(_with_inferred_structure(tail)))

    for img in images:
        if img["index"] not in placed_indices:
            out.append(_make_image_block(img, embedded_images_dir))

    return out


def _make_image_block(img: dict, embedded_images_dir: Path | None) -> dict:
    prose, image_text = _split_image_text(img["description"])
    image_path = _resolve_embedded_image_path(embedded_images_dir, img["index"])
    return {
        "kind": "embedded_image",
        "index": img["index"],
        "prose": prose,
        "image_text": image_text,
        "image_path": image_path,
    }


def markdown_to_docx(
    text: str,
    *,
    title: str | None = None,
    embedded_images_dir: Path | None = None,
) -> bytes:
    """Render Markdown ``text`` as a .docx file and return its bytes."""
    from docx import Document

    document = Document()
    _apply_theme(document)

    if title:
        document.add_heading(title, level=0)

    for block in _build_document_blocks(text or "", embedded_images_dir):
        _render(document, block)

    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def markdown_to_clipboard_payload(
    text: str,
    *,
    title: str | None = None,
    embedded_images_dir: Path | None = None,
) -> dict[str, str]:
    """Build Word-identical RTF, HTML, and clean plain-text clipboard payloads."""
    blocks = _build_document_blocks(text or "", embedded_images_dir)
    prepared_images: dict[int, tuple[bytes, int, int] | None] = {}
    for block in blocks:
        if block["kind"] == "embedded_image":
            idx = block["index"]
            if idx not in prepared_images:
                prepared_images[idx] = _prepare_png_bytes(block.get("image_path"))

    return {
        "rtf": _render_clipboard_rtf(blocks, title=title, prepared_images=prepared_images),
        "html": _render_clipboard_html(blocks, title=title, prepared_images=prepared_images),
        "text": _render_clipboard_plain(blocks, title=title),
    }


def _apply_theme(document) -> None:
    """Give the document a real visual hierarchy before anything is written."""
    from docx.shared import Pt

    # Body. Lists and quotes inherit from Normal, so this covers them too.
    normal = document.styles["Normal"]
    normal.font.size = Pt(_BODY_PT)
    _ink(normal)

    for level, size in _HEADING_PT.items():
        try:
            style = document.styles[f"Heading {level}"]
        except KeyError:  # pragma: no cover - present in the default template
            continue
        style.font.size = Pt(size)
        style.font.bold = True
        style.font.italic = False   # Word's Heading 4 is italic by default
        _ink(style)
        # Word's built-in headings inherit a lighter face; the body font keeps
        # the document looking like one piece rather than two.
        style.font.name = normal.font.name

    try:
        title_style = document.styles["Title"]
    except KeyError:  # pragma: no cover - present in the default template
        return
    title_style.font.size = Pt(_TITLE_PT)
    title_style.font.bold = True
    _ink(title_style)
    title_style.font.name = normal.font.name
    _remove_title_rule(title_style)


def _ink(style) -> None:
    """Force plain black, clearing any theme colour the template supplies.

    ``font.color.rgb`` alone leaves ``w:themeColor`` in place on the built-in
    heading styles, and Word resolves the theme first — so the attribute has to
    go, not just be accompanied by an explicit value.
    """
    from docx.oxml.ns import qn
    from docx.shared import RGBColor

    style.font.color.rgb = RGBColor(*_INK)

    colour = style.element.find(qn("w:rPr"))
    colour = colour.find(qn("w:color")) if colour is not None else None
    if colour is None:
        return
    for attribute in ("themeColor", "themeTint", "themeShade"):
        colour.attrib.pop(qn(f"w:{attribute}"), None)


def _remove_title_rule(title_style) -> None:
    """Drop the coloured underline Word draws beneath the Title style."""
    from docx.oxml.ns import qn

    properties = title_style.element.find(qn("w:pPr"))
    if properties is None:
        return
    borders = properties.find(qn("w:pBdr"))
    if borders is not None:
        properties.remove(borders)


# --- plain-text structure --------------------------------------------------- #
# "Does this text use Markdown headings at all?" — the MULTILINE counterpart to
# `_HEADING`, which only ever examines a single line.
_ANY_HEADING = re.compile(r"^[ \t]{0,3}#{1,6}[ \t]+\S", re.MULTILINE)
# Bullet glyphs a PDF or Word file uses that Markdown does not.
_GLYPH_BULLET = re.compile(r"^(?P<indent>[ \t]*)[•●▪‣◦·–—][ \t]+(?P<text>.+)$")
# A heading, in text that has none: short, no sentence-ending punctuation, and
# followed by something longer. Conservative on purpose.
_HEADING_MAX_CHARS = 60


def _with_inferred_structure(text: str) -> str:
    """Give plain extracted text the structure Markdown would have carried.

    Summarize and Explain produce Markdown, so they export with real headings
    already. Extracted document text does not: it is the page's words with the
    page's line breaks, so every line became body text and the export came out
    flat under one title — the styling was applied and had nothing to apply to.

    Two conversions, neither destructive, gated differently:

    * **Glyph bullets** (`• item`) become Markdown bullets, and page line-wraps
      are closed. These always run. A PDF writes its bullets as `•` whether or
      not it also has headings, and Markdown has no idea what that character is.
    * **Heading promotion** only runs when the text has no Markdown headings of
      its own, so neither model output nor a PDF whose real headings were
      recovered from its fonts is second-guessed by a word-length heuristic.

    Splitting the two matters: once ``headings.py`` began marking real headings
    in extracted PDF text, a single combined gate saw the `##` markers, skipped
    everything, and handed back bullets that were still literal `•` characters.
    """
    if not text.strip():
        return text

    # Close the page's line-wraps first, or a wrapped bullet becomes a bullet
    # plus a stray paragraph, and a wrapped heading candidate is judged on half
    # a line.
    text = unwrap_wrapped_lines(text)

    # `_HEADING` is not MULTILINE (it classifies one line at a time), so it
    # cannot answer "does this document contain headings" — searching with it
    # silently said no for every Markdown document, and model output was being
    # put through plain-text inference it never needed.
    infer_headings = not _ANY_HEADING.search(text)

    lines = text.split("\n")
    out: list[str] = []
    for index, raw in enumerate(lines):
        line = raw.rstrip()
        glyph = _GLYPH_BULLET.match(line)
        if glyph:
            out.append(f"{glyph.group('indent')}- {glyph.group('text').strip()}")
            continue
        if infer_headings and _looks_like_heading(line, lines, index):
            out.append(f"## {line.strip()}")
            continue
        out.append(line)
    return "\n".join(out)


def _looks_like_heading(line: str, lines: list[str], index: int) -> bool:
    """Whether a bare line is acting as a heading.

    Requires a short line with no terminal punctuation, not already a list item,
    and followed by real content. The "followed by content" test is what keeps
    the last line of a wrapped paragraph from being promoted.

    It deliberately does not ask how *long* the following line is. It used to,
    and that was the source of the inconsistency this replaces: "Definition /
    Concept" introducing a sentence was promoted, while "Why Do We Need It?"
    introducing a short bullet was left as body text — two lines with the same
    role in the same document, formatted differently in the download. Line
    wrapping is already closed by ``unwrap_wrapped_lines`` above, so the length
    test was guarding against a case that no longer reaches here.
    """
    text = line.strip()
    if not text or len(text) > _HEADING_MAX_CHARS:
        return False
    if text[-1] in ".,;:!?":
        return False
    if _BULLET.match(line) or _ORDERED.match(line) or _TABLE_ROW.match(line):
        return False
    if text.islower():           # headings are capitalized; stray fragments are not
        return False
    if not any(ch.isalpha() for ch in text):
        return False

    # A heading introduces something. A short line followed by nothing is a
    # trailing fragment — a page number, a caption, a torn-off word.
    return any(ln.strip() for ln in lines[index + 1 :])


_TABLE_ROW = re.compile(r"^[ \t]*\|(?P<row>.+)\|[ \t]*$")
_TABLE_SEP = re.compile(r"^[ \t]*\|[ \t:|-]+\|[ \t]*$")


# --------------------------------------------------------------------------- #
# Parsing — a line classifier, not a full Markdown implementation. The input is
# our own model output plus extracted document text, not arbitrary Markdown.
# --------------------------------------------------------------------------- #
def _blocks(text: str) -> list[dict]:
    """Classify lines into blocks: heading / bullet / number / quote / paragraph."""
    blocks: list[dict] = []
    paragraph: list[str] = []
    in_fence = False

    def flush() -> None:
        if paragraph:
            blocks.append({"kind": "p", "text": " ".join(paragraph).strip()})
            paragraph.clear()

    for raw in (text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = raw.rstrip()

        if _FENCE.match(line):
            # Keep fenced contents as plain paragraphs; drop the fence markers.
            flush()
            in_fence = not in_fence
            continue
        if in_fence:
            blocks.append({"kind": "code", "text": raw})
            continue

        if not line.strip():
            flush()
            continue
        if _RULE.match(line):
            flush()
            continue

        if _TABLE_SEP.match(line):
            continue  # the |---|---| alignment row is pure formatting
        table_row = _TABLE_ROW.match(line)
        if table_row:
            cells = [
                cell.strip().replace("\\|", "|")
                for cell in table_row.group("row").split("|")
            ]
            if blocks and blocks[-1]["kind"] == "table":
                blocks[-1]["rows"].append(cells)
            else:
                flush()
                blocks.append({"kind": "table", "rows": [cells]})
            continue

        heading = _HEADING.match(line)
        if heading:
            flush()
            blocks.append(
                {
                    "kind": "h",
                    "level": len(heading.group("hashes")),
                    "text": heading.group("text").strip(),
                }
            )
            continue

        bullet = _BULLET.match(line)
        if bullet:
            flush()
            blocks.append(
                {
                    "kind": "ul",
                    "level": _depth(bullet.group("indent")),
                    "text": bullet.group("text").strip(),
                }
            )
            continue

        ordered = _ORDERED.match(line)
        if ordered:
            flush()
            blocks.append(
                {
                    "kind": "ol",
                    "level": _depth(ordered.group("indent")),
                    "text": ordered.group("text").strip(),
                }
            )
            continue

        quote = _QUOTE.match(line)
        if quote:
            flush()
            blocks.append({"kind": "quote", "text": quote.group("text").strip()})
            continue

        # Otherwise it continues the current paragraph (Markdown soft-wraps).
        paragraph.append(line.strip())

    flush()
    return blocks


def _depth(indent: str) -> int:
    """Nesting depth from leading whitespace. Word's list styles stop at 3."""
    width = indent.replace("\t", "    ").count(" ")
    return min(width // 2, 2)


# --------------------------------------------------------------------------- #
# Rendering
# --------------------------------------------------------------------------- #
def _render(document, block: dict) -> None:
    kind = block["kind"]

    if kind == "h":
        # Cap at Word's Heading 4 — deeper nesting stops being visually distinct.
        # A heading takes no inline runs, so it resolves its own escapes.
        document.add_heading(_literal(block["text"]), level=min(block["level"], 4))
        return

    if kind in ("ul", "ol"):
        base = "List Bullet" if kind == "ul" else "List Number"
        level = block["level"]
        style = base if level == 0 else f"{base} {level + 1}"
        paragraph = _add_paragraph(document, style, base)
        _add_runs(paragraph, block["text"])
        return

    if kind == "table":
        _render_table(document, block["rows"])
        return

    if kind == "quote":
        paragraph = _add_paragraph(document, "Quote", None)
        _add_runs(paragraph, block["text"])
        return

    if kind == "code":
        paragraph = document.add_paragraph()
        run = paragraph.add_run(block["text"])
        run.font.name = "Consolas"
        return

    if kind == "embedded_image":
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        from docx.shared import Inches, Pt

        label_p = document.add_paragraph()
        label_p.paragraph_format.space_before = Pt(8)
        label_p.paragraph_format.space_after = Pt(4)
        label_run = label_p.add_run(f"Diagram / Image {block['index']}")
        label_run.bold = True
        label_run.font.size = Pt(11)

        prepared = _prepare_png_bytes(block.get("image_path"))
        if prepared is not None:
            png_bytes, w_px, h_px = prepared
            w_in, _ = _fit_picture_inches(w_px, h_px)
            pic_p = document.add_paragraph()
            pic_p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            pic_p.paragraph_format.space_after = Pt(6)
            pic_p.add_run().add_picture(io.BytesIO(png_bytes), width=Inches(w_in))

        if block.get("prose"):
            cap_p = document.add_paragraph()
            cap_p.paragraph_format.left_indent = Inches(0.25)
            cap_p.paragraph_format.space_after = Pt(6)
            k_run = cap_p.add_run("AI Visual Analysis: ")
            k_run.bold = True
            k_run.font.size = Pt(10.5)
            v_run = cap_p.add_run(block["prose"])
            v_run.font.size = Pt(10.5)

        if block.get("image_text"):
            txt_p = document.add_paragraph()
            txt_p.paragraph_format.left_indent = Inches(0.25)
            txt_p.paragraph_format.space_after = Pt(6)
            tk_run = txt_p.add_run("Text Inside Diagram: ")
            tk_run.bold = True
            tk_run.font.size = Pt(10)
            tv_run = txt_p.add_run(f'"{block["image_text"]}"')
            tv_run.italic = True
            tv_run.font.size = Pt(10)
        return

    paragraph = document.add_paragraph()
    _add_runs(paragraph, block["text"])


def _render_table(document, rows: list[list[str]]) -> None:
    """Write a real Word table — one you can sort, resize, and edit as a table.

    Worth the extra code over pasting the pipes in as text: a table pasted as
    prose is exactly the failure this whole change set is about, and Word's own
    table is what someone opening the file expects to find.
    """
    if not rows:
        return
    width = max(len(row) for row in rows)
    table = document.add_table(rows=0, cols=width)
    try:
        table.style = "Table Grid"      # visible borders; the default has none
    except KeyError:  # pragma: no cover - present in the default template
        pass

    for index, row in enumerate(rows):
        cells = table.add_row().cells
        for column, value in enumerate(row[:width]):
            cell = cells[column]
            cell.text = ""
            paragraph = cell.paragraphs[0]
            _add_runs(paragraph, value)
            if index == 0:
                for run in paragraph.runs:
                    run.bold = True     # header row


def _add_paragraph(document, style: str, fallback: str | None):
    """Add a styled paragraph, falling back when a style is absent.

    Nested list styles ("List Bullet 2") exist in the default template but a
    custom one may not carry them, and an unknown style raises rather than
    degrading — so a missing style must never lose the user's content.
    """
    try:
        return document.add_paragraph(style=style)
    except KeyError:
        if fallback:
            try:
                return document.add_paragraph(style=fallback)
            except KeyError:
                pass
        return document.add_paragraph()


def _add_runs(paragraph, text: str) -> None:
    """Split inline Markdown into formatted runs."""
    position = 0
    for match in _INLINE.finditer(text):
        if match.start() > position:
            paragraph.add_run(_literal(text[position : match.start()]))

        if match.group("bold_italic"):
            run = paragraph.add_run(_literal(match.group("bi")))
            run.bold = True
            run.italic = True
        elif match.group("bold"):
            run = paragraph.add_run(_literal(match.group("b") or match.group("b2")))
            run.bold = True
        elif match.group("italic"):
            run = paragraph.add_run(_literal(match.group("i") or match.group("i2")))
            run.italic = True
        elif match.group("code"):
            # Not `_literal`: a backtick span is already verbatim, so a backslash
            # inside it is a backslash the reader asked for.
            run = paragraph.add_run(match.group("c"))
            run.font.name = "Consolas"
        elif match.group("link"):
            # Keep the label; a bare URL is noise in a document meant to be read.
            paragraph.add_run(_literal(match.group("label")))

        position = match.end()

    if position < len(text):
        paragraph.add_run(_literal(text[position:]))


# --------------------------------------------------------------------------- #
# Clipboard renderers (RTF + HTML + plain text mirroring the .docx layout)
# --------------------------------------------------------------------------- #
def _rtf_escape(text: str) -> str:
    out: list[str] = []
    for ch in text:
        if ch == "\\":
            out.append("\\\\")
        elif ch == "{":
            out.append("\\{")
        elif ch == "}":
            out.append("\\}")
        elif ch == "\n":
            out.append("\\line ")
        elif ch == "\t":
            out.append("\\tab ")
        elif ord(ch) > 127:
            code = ord(ch)
            if code <= 0xFFFF:
                signed = code if code <= 32767 else code - 65536
                out.append(f"\\u{signed}?")
            else:
                cp = code - 0x10000
                hi = 0xD800 + (cp >> 10)
                lo = 0xDC00 + (cp & 0x3FF)
                out.append(f"\\u{hi - 65536}?\\u{lo - 65536}?")
        else:
            out.append(ch)
    return "".join(out)


def _rtf_runs(text: str, *, base_fs: int = 24) -> str:
    parts: list[str] = []
    position = 0
    for match in _INLINE.finditer(text):
        if match.start() > position:
            parts.append(_rtf_escape(_literal(text[position : match.start()])))

        if match.group("bold_italic"):
            parts.append(f"{{\\b\\i {_rtf_escape(_literal(match.group('bi')))}}}")
        elif match.group("bold"):
            val = match.group("b") or match.group("b2")
            parts.append(f"{{\\b {_rtf_escape(_literal(val))}}}")
        elif match.group("italic"):
            val = match.group("i") or match.group("i2")
            parts.append(f"{{\\i {_rtf_escape(_literal(val))}}}")
        elif match.group("code"):
            parts.append(
                f"{{\\f1\\fs{max(18, base_fs - 2)} {_rtf_escape(match.group('c'))}}}"
            )
        elif match.group("link"):
            parts.append(_rtf_escape(_literal(match.group("label"))))
        position = match.end()

    if position < len(text):
        parts.append(_rtf_escape(_literal(text[position:])))
    return "".join(parts)


def _render_clipboard_rtf(
    blocks: list[dict],
    *,
    title: str | None,
    prepared_images: dict[int, tuple[bytes, int, int] | None],
) -> str:
    header = (
        "{\\rtf1\\ansi\\ansicpg1252\\deff0\\nouicompat\\uc1\n"
        "{\\fonttbl{\\f0\\fswiss\\fcharset0 Calibri;}{\\f1\\fmodern\\fcharset0 Consolas;}}\n"
        "{\\colortbl ;\\red0\\green0\\blue0;\\red75\\green85\\blue99;\\red241\\green245\\blue249;\\red203\\green213\\blue225;}\n"
        "{\\stylesheet\n"
        "{\\s0\\sa120\\f0\\fs24\\cf1 Normal;}\n"
        "{\\s1\\sb180\\sa100\\b\\f0\\fs36\\cf1\\keepn\\outlinelevel0 Heading 1;}\n"
        "{\\s2\\sb160\\sa80\\b\\f0\\fs30\\cf1\\keepn\\outlinelevel1 Heading 2;}\n"
        "{\\s3\\sb120\\sa60\\b\\f0\\fs26\\cf1\\keepn\\outlinelevel2 Heading 3;}\n"
        "{\\s4\\sb100\\sa40\\b\\f0\\fs24\\cf1\\keepn\\outlinelevel3 Heading 4;}\n"
        "{\\s5\\sa160\\b\\f0\\fs40\\cf1 Title;}\n"
        "}\n"
    )
    body_parts: list[str] = []
    if title:
        body_parts.append(f"\\pard\\s5\\sa160\\b\\f0\\fs40\\cf1 {_rtf_escape(title)}\\par")

    list_counter = 0
    for block in blocks:
        kind = block["kind"]
        if kind != "ol":
            list_counter = 0

        if kind == "h":
            lvl = min(block["level"], 4)
            fs = _HEADING_PT.get(lvl, 12) * 2
            body_parts.append(
                f"\\pard\\s{lvl}\\sb160\\sa80\\b\\f0\\fs{fs}\\cf1\\keepn "
                f"{_rtf_escape(_literal(block['text']))}\\par"
            )
        elif kind == "ul":
            indent = 360 + block["level"] * 360
            body_parts.append(
                f"\\pard\\s0\\fi-220\\li{indent}\\sa60\\f0\\fs24\\cf1 "
                f"\\u8226?\\tab {_rtf_runs(block['text'])}\\par"
            )
        elif kind == "ol":
            list_counter += 1
            indent = 360 + block["level"] * 360
            body_parts.append(
                f"\\pard\\s0\\fi-260\\li{indent}\\sa60\\f0\\fs24\\cf1 "
                f"{list_counter}.\\tab {_rtf_runs(block['text'])}\\par"
            )
        elif kind == "quote":
            body_parts.append(
                f"\\pard\\s0\\li480\\ri240\\sa100\\i\\f0\\fs24\\cf2 "
                f"{_rtf_runs(block['text'])}\\par"
            )
        elif kind == "code":
            body_parts.append(
                f"\\pard\\s0\\li240\\sa40\\f1\\fs20\\cf1 {_rtf_escape(block['text'])}\\par"
            )
        elif kind == "table":
            rows = block["rows"]
            if not rows:
                continue
            cols = max(len(r) for r in rows)
            total_twips = 9000
            col_w = max(900, total_twips // max(1, cols))
            for r_idx, row in enumerate(rows):
                trow = "\\trowd\\trgaph108\\trleft0"
                borders = (
                    "\\clbrdrt\\brdrs\\brdrw10\\brdrcf4"
                    "\\clbrdrl\\brdrs\\brdrw10\\brdrcf4"
                    "\\clbrdrb\\brdrs\\brdrw10\\brdrcf4"
                    "\\clbrdrr\\brdrs\\brdrw10\\brdrcf4"
                )
                shade = "\\clcbpat3" if r_idx == 0 else ""
                for c_idx in range(cols):
                    trow += f"{borders}{shade}\\cellx{(c_idx + 1) * col_w}"
                row_cells: list[str] = []
                for c_idx in range(cols):
                    val = row[c_idx] if c_idx < len(row) else ""
                    runs = _rtf_runs(val, base_fs=22)
                    if r_idx == 0:
                        runs = f"\\b {runs}\\b0"
                    row_cells.append(f"\\pard\\intbl\\sa40\\f0\\fs22\\cf1 {runs}\\cell")
                body_parts.append(f"{trow}{''.join(row_cells)}\\row")
        elif kind == "embedded_image":
            idx = block["index"]
            body_parts.append(
                f"\\pard\\s0\\sb120\\sa60\\b\\f0\\fs22\\cf1 "
                f"{_rtf_escape(f'Diagram / Image {idx}')}\\par"
            )
            prepared = prepared_images.get(idx)
            if prepared is not None:
                png_bytes, w_px, h_px = prepared
                w_in, h_in = _fit_picture_inches(w_px, h_px)
                picwgoal = round(w_in * 1440)
                pichgoal = round(h_in * 1440)
                body_parts.append(
                    f"\\pard\\qc\\sa80{{\\pict\\pngblip\\picw{w_px}\\pich{h_px}"
                    f"\\picwgoal{picwgoal}\\pichgoal{pichgoal} {png_bytes.hex()}}}\\par"
                )
            if block.get("prose"):
                body_parts.append(
                    f"\\pard\\s0\\li360\\sa80\\f0\\fs21\\cf1 "
                    f"{{\\b AI Visual Analysis: }}{_rtf_escape(block['prose'])}\\par"
                )
            if block.get("image_text"):
                body_parts.append(
                    f"\\pard\\s0\\li360\\sa80\\f0\\fs20\\cf2 "
                    f"{{\\b Text Inside Diagram: }}{{\\i {_rtf_escape('\"' + block['image_text'] + '\"')}}}\\par"
                )
        else:
            body_parts.append(
                f"\\pard\\s0\\sa120\\f0\\fs24\\cf1 {_rtf_runs(block['text'])}\\par"
            )

    return header + "\n".join(body_parts) + "\n}"


def _html_runs(text: str) -> str:
    parts: list[str] = []
    position = 0
    for match in _INLINE.finditer(text):
        if match.start() > position:
            parts.append(html_lib.escape(_literal(text[position : match.start()])))

        if match.group("bold_italic"):
            val = html_lib.escape(_literal(match.group("bi")))
            parts.append(f"<strong><em>{val}</em></strong>")
        elif match.group("bold"):
            val = html_lib.escape(_literal(match.group("b") or match.group("b2")))
            parts.append(f"<strong>{val}</strong>")
        elif match.group("italic"):
            val = html_lib.escape(_literal(match.group("i") or match.group("i2")))
            parts.append(f"<em>{val}</em>")
        elif match.group("code"):
            val = html_lib.escape(match.group("c"))
            parts.append(
                '<code style="font-family:Consolas,\'Courier New\',monospace;'
                'font-size:10.5pt;background-color:#f1f5f9;color:#000000;padding:1pt 3pt;">'
                f"{val}</code>"
            )
        elif match.group("link"):
            parts.append(html_lib.escape(_literal(match.group("label"))))
        position = match.end()

    if position < len(text):
        parts.append(html_lib.escape(_literal(text[position:])))
    return "".join(parts)


def _render_clipboard_html(
    blocks: list[dict],
    *,
    title: str | None,
    prepared_images: dict[int, tuple[bytes, int, int] | None],
) -> str:
    out: list[str] = []
    if title:
        out.append(
            f'<h1 style="font-size:20pt;font-weight:700;color:#000000;margin:0 0 10pt 0;">'
            f"{html_lib.escape(title)}</h1>"
        )

    i = 0
    while i < len(blocks):
        block = blocks[i]
        kind = block["kind"]
        if kind in ("ul", "ol"):
            tag = "ul" if kind == "ul" else "ol"
            items: list[str] = []
            while i < len(blocks) and blocks[i]["kind"] == kind:
                lvl = blocks[i]["level"]
                pad = f"margin:2pt 0 2pt {lvl * 14}pt;"
                items.append(
                    f'<li style="{pad}color:#000000;">{_html_runs(blocks[i]["text"])}</li>'
                )
                i += 1
            out.append(
                f'<{tag} style="margin:4pt 0 8pt 18pt;padding:0;color:#000000;">'
                + "".join(items)
                + f"</{tag}>"
            )
            continue

        if kind == "h":
            lvl = min(block["level"], 4)
            pt = _HEADING_PT.get(lvl, 12)
            out.append(
                f'<h{lvl} style="font-size:{pt}pt;font-weight:700;color:#000000;'
                f'margin:12pt 0 5pt 0;">{html_lib.escape(_literal(block["text"]))}</h{lvl}>'
            )
        elif kind == "quote":
            out.append(
                '<blockquote style="margin:6pt 0 8pt 0;padding:4pt 0 4pt 10pt;'
                'border-left:3px solid #94a3b8;color:#374151;">'
                f"{_html_runs(block['text'])}</blockquote>"
            )
        elif kind == "code":
            code_lines: list[str] = []
            while i < len(blocks) and blocks[i]["kind"] == "code":
                code_lines.append(html_lib.escape(blocks[i]["text"]))
                i += 1
            out.append(
                '<pre style="background-color:#f8fafc;border:1px solid #e2e8f0;'
                'padding:8pt 10pt;margin:6pt 0 8pt 0;font-family:Consolas,\'Courier New\',monospace;'
                'font-size:10pt;color:#000000;white-space:pre-wrap;">'
                + "\n".join(code_lines)
                + "</pre>"
            )
            continue
        elif kind == "table":
            rows = block["rows"]
            row_html: list[str] = []
            for r_idx, row in enumerate(rows):
                cell_tag = "th" if r_idx == 0 else "td"
                cell_style = (
                    "border:1px solid #cbd5e1;background-color:#f1f5f9;color:#000000;"
                    "font-weight:700;padding:5pt 8pt;text-align:left;"
                    if r_idx == 0
                    else "border:1px solid #cbd5e1;color:#000000;padding:5pt 8pt;vertical-align:top;"
                )
                cells = "".join(
                    f'<{cell_tag} style="{cell_style}">{_html_runs(val)}</{cell_tag}>'
                    for val in row
                )
                row_html.append(f"<tr>{cells}</tr>")
            out.append(
                '<table style="border-collapse:collapse;width:100%;margin:8pt 0;font-size:11pt;">'
                + "".join(row_html)
                + "</table>"
            )
        elif kind == "embedded_image":
            idx = block["index"]
            parts = [
                '<div style="margin:10pt 0;padding:8pt 10pt;border:1px solid #cbd5e1;background-color:#f8fafc;">',
                f'<p style="margin:0 0 6pt 0;font-size:11pt;font-weight:700;color:#000000;">Diagram / Image {idx}</p>',
            ]
            prepared = prepared_images.get(idx)
            if prepared is not None:
                png_bytes, w_px, h_px = prepared
                w_in, h_in = _fit_picture_inches(w_px, h_px)
                disp_w = round(w_in * 96)
                disp_h = round(h_in * 96)
                b64 = base64.b64encode(png_bytes).decode("ascii")
                parts.append(
                    f'<p style="margin:0 0 6pt 0;text-align:center;">'
                    f'<img src="data:image/png;base64,{b64}" width="{disp_w}" height="{disp_h}" '
                    f'alt="Diagram / Image {idx}" /></p>'
                )
            if block.get("prose"):
                parts.append(
                    '<p style="margin:4pt 0;font-size:10.5pt;color:#000000;">'
                    f'<strong>AI Visual Analysis:</strong> {html_lib.escape(block["prose"])}</p>'
                )
            if block.get("image_text"):
                parts.append(
                    '<p style="margin:4pt 0 0 0;font-size:10pt;color:#374151;">'
                    f'<strong>Text Inside Diagram:</strong> <em>"{html_lib.escape(block["image_text"])}"</em></p>'
                )
            parts.append("</div>")
            out.append("".join(parts))
        else:
            out.append(f'<p style="margin:0 0 8pt 0;color:#000000;">{_html_runs(block["text"])}</p>')
        i += 1

    inner = "".join(out)
    return (
        '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>'
        "<!--StartFragment-->"
        '<div style="font-family:Calibri,\'Segoe UI\',Arial,sans-serif;'
        f'font-size:12pt;line-height:1.45;color:#000000;">{inner}</div>'
        "<!--EndFragment--></body></html>"
    )


def _plain_runs(text: str) -> str:
    parts: list[str] = []
    position = 0
    for match in _INLINE.finditer(text):
        if match.start() > position:
            parts.append(_literal(text[position : match.start()]))
        if match.group("bold_italic"):
            parts.append(_literal(match.group("bi")))
        elif match.group("bold"):
            parts.append(_literal(match.group("b") or match.group("b2")))
        elif match.group("italic"):
            parts.append(_literal(match.group("i") or match.group("i2")))
        elif match.group("code"):
            parts.append(match.group("c"))
        elif match.group("link"):
            parts.append(_literal(match.group("label")))
        position = match.end()
    if position < len(text):
        parts.append(_literal(text[position:]))
    return "".join(parts)


def _render_clipboard_plain(blocks: list[dict], *, title: str | None) -> str:
    lines: list[str] = []
    if title:
        lines.extend([title, ""])
    list_counter = 0
    for block in blocks:
        kind = block["kind"]
        if kind != "ol":
            list_counter = 0
        if kind == "h":
            lines.extend([_literal(block["text"]), ""])
        elif kind == "ul":
            indent = "  " * block["level"]
            lines.append(f"{indent}• {_plain_runs(block['text'])}")
        elif kind == "ol":
            list_counter += 1
            indent = "  " * block["level"]
            lines.append(f"{indent}{list_counter}. {_plain_runs(block['text'])}")
        elif kind == "quote":
            lines.extend([_plain_runs(block["text"]), ""])
        elif kind == "code":
            lines.append(block["text"])
        elif kind == "table":
            for row in block["rows"]:
                lines.append("\t".join(_plain_runs(cell) for cell in row))
            lines.append("")
        elif kind == "embedded_image":
            lines.append(f"Diagram / Image {block['index']}")
            if block.get("prose"):
                lines.append(f"AI Visual Analysis: {block['prose']}")
            if block.get("image_text"):
                lines.append(f'Text Inside Diagram: "{block["image_text"]}"')
            lines.append("")
        else:
            lines.extend([_plain_runs(block["text"]), ""])
    return "\n".join(lines).strip()
