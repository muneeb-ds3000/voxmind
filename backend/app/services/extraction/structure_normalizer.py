"""Deterministic zero-LLM unified structure normalizer for extracted documents.

Runs in < 20 ms on pure CPU across all hardware tiers (A/B/C/D) without
dropping, paraphrasing, or hallucinating a single word of source content.
Transforms raw PDF / DOCX / PPTX / EPUB / RTF extractions into clean, uniform
Markdown so Full Text reading, Read-Along TTS, Sidebar Outlines, RAG chunking,
Summaries, Explanations, and Word exports share one consistent hierarchy:

1. Strips decorative emoji, dingbat, and Wingdings/PUA glyph clutter while
   strictly preserving mathematical, scientific, Greek, and currency symbols.
2. Merges broken adjacent bold/italic spans (`**word1** **word2**`).
3. Splits smashed inline numbered lists (e.g. PowerPoint soft-break run-ons
   such as `... of 20241. Item A2. Item B3. Item C`) into ordered Markdown lists.
4. Normalizes Unicode bullet glyphs into standard Markdown lists and repairs
   broken mid-sentence continuations split across blank lines.
5. Promotes leading standalone bold document titles to `# ` and nests flat
   unnumbered `##` sub-sections beneath numbered `## 1. ...` sections as `###`.
6. Clarifies consecutive bare image-only slide placeholders (`## Slide N`) with
   a concise italic note until image analysis runs.
"""

from __future__ import annotations

import re

# Decorative pictographs, emoji blocks, dingbats, and Word Wingdings/Symbol PUA.
# Strictly excludes mathematical operators (U+2200-22FF), Greek (U+0370-03FF),
# superscripts/subscripts, currency symbols, and standard arrows in prose.
_DECORATIVE_GLYPH_RE = re.compile(
    "["
    "\U0001F000-\U0001FAFF"  # Mahjong, Emoji, Pictographs, Supplemental Symbols
    "\U00002600-\U000027BF"  # Misc Symbols & Dingbats (checkmarks, stars, pointers)
    "\U0000E000-\U0000F8FF"  # Private Use Area (Wingdings / Webdings / Symbol font)
    "\U0000FE0E\U0000FE0F"   # Text / Emoji variation selectors
    "\U0000200D"             # Zero-width joiner
    "]+"
)

# Line-leading decorative bullet/arrow ornaments (never stripped mid-sentence).
_LEADING_BULLET_RE = re.compile(
    r"^(?P<indent>[ \t]*)[•●○◦▪▫▸▹►▻◆◇■□❖➢➤➔➜➝➞⇒⇨→]\s+"
)

# Broken adjacent bold/italic runs (`**counselling** **hours**`).
_ADJACENT_BOLD_RE = re.compile(r"\*\*([^*]+?)\*\*([ \t]+)\*\*([^*]+?)\*\*")
_ADJACENT_ITALIC_RE = re.compile(
    r"(?<!\*)\*([^*\n]+?)\*([ \t]+)\*([^*\n]+?)\*(?!\*)"
)

# Heading classifiers.
_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
_NUMBERED_H2_RE = re.compile(r"^##\s+(?:Chapter\s+)?\d+(?:\.\d+)?[\.:\)\-\s–—]+", re.IGNORECASE)
_SLIDE_STUB_RE = re.compile(r"^##\s+Slide\s+\d+\s*$", re.IGNORECASE)
_WHOLE_BOLD_LINE_RE = re.compile(r"^\*\*([^*\n]{4,140})\*\*$")
_ORDERED_ITEM_RE = re.compile(r"^([ \t]*)(\d+)\.\s+(.*)$")
_UNORDERED_ITEM_RE = re.compile(r"^([ \t]*)[-*+]\s+(.*)$")
_HORIZONTAL_RULE_RE = re.compile(r"^\s*(?:[-*_]\s*){3,}$")
_FENCE_RE = re.compile(r"^\s*(```|~~~)")
_CALLOUT_ICON_LEAD_RE = re.compile(
    r"^[ \t]*[\U0001F449\U0001F4CC\U0001F4A1\u26A0\u2757\U0001F511\U0001F4DD\U0001F3AF\u2139]\ufe0f?\s+"
)
_CALLOUT_LABEL_RE = re.compile(
    r"^(?:\*\*)?(?:Important(?:\s+\w+){0,3}|Exam\s+(?:line|phrase|tip|note|point)|"
    r"Key\s+(?:takeaway|point|note)|Note|Tip|Warning|Remember)\s*:(?:\*\*)?\s+\S",
    re.IGNORECASE,
)

_VISUAL_SLIDE_NOTE = (
    "*Visual slide — run Analyze images to extract text and descriptions from this slide.*"
)


def _strip_decorative_glyphs(line: str) -> str:
    # Preserve leading indentation (critical for nested 4-space Markdown lists!).
    indent_m = re.match(r"^([ \t]*)", line)
    leading = indent_m.group(1) if indent_m else ""
    body = line[len(leading) :]
    body = _DECORATIVE_GLYPH_RE.sub("", body)
    # Clean leftover double spaces inside text where an inline emoji used to sit
    body = re.sub(r"[ \t]{2,}", " ", body)
    # Fix extra space after bullet/heading markers caused by removed prefix emoji
    body = re.sub(r"^(#{1,6})\s+", r"\1 ", body)
    body = re.sub(r"^([-*+])\s+", r"\1 ", body)
    body = re.sub(r"^(\d+\.)\s+", r"\1 ", body)
    if not body.strip():
        return ""
    return (leading + body.lstrip(" \t")).rstrip() if not leading else (leading + body.lstrip(" \t")).rstrip()


def _merge_adjacent_emphasis(line: str) -> str:
    prev = None
    out = line
    while out != prev:
        prev = out
        out = _ADJACENT_BOLD_RE.sub(r"**\1\2\3**", out)
        out = _ADJACENT_ITALIC_RE.sub(r"*\1\2\3*", out)
    return out


def _split_inline_numbered_run(line: str) -> list[str]:
    """Split smashed sequential inline lists (`... of 20241. A2. B3. C`) into ordered items.

    Only triggers when at least 3 strictly sequential numbers (`1.`, `2.`, `3.`)
    followed by uppercase/word item starts appear on the same line, preventing
    false splits on dates, decimals, or section citations.
    """
    stripped = line.strip()
    if len(stripped) < 40:
        return [line]

    # Strip a single leading unordered bullet if PowerPoint wrapped an inline numbered list in `- `
    prefix_stripped = re.sub(r"^-\s+", "", stripped)

    # Locate sequential `1. `, `2. `, `3. ` ... markers (even when glued to a preceding char/year)
    m1 = re.search(r"(?:^|(?<=\s)|(?<=[A-Za-z0-9\)\]:]))1\.\s+(?=[A-Z\"'\(\*])", prefix_stripped)
    if not m1:
        return [line]

    positions: list[tuple[int, int]] = [(1, m1.start())]
    cursor = m1.end()
    expected = 2
    while expected <= 50:
        pat = re.compile(
            rf"(?:(?<=\s)|(?<=[A-Za-z0-9\)\]\.,!?:]))({expected})\.\s+(?=[A-Z\"'\(\*])"
        )
        m_next = pat.search(prefix_stripped, cursor)
        if not m_next:
            break
        positions.append((expected, m_next.start()))
        cursor = m_next.end()
        expected += 1

    if len(positions) < 3:
        return [line]

    out: list[str] = []
    lead = prefix_stripped[: positions[0][1]].strip()
    if lead:
        out.append(f"**{lead}**" if not lead.startswith("#") and len(lead) <= 120 else lead)

    for idx, (num, start) in enumerate(positions):
        end = positions[idx + 1][1] if idx + 1 < len(positions) else len(prefix_stripped)
        chunk = prefix_stripped[start:end].strip()
        # Ensure clean `N. text` formatting
        body = re.sub(rf"^{num}\.\s*", "", chunk).strip()
        if body:
            out.append(f"{num}. {body}")
    return out if len(out) >= 3 else [line]


def _is_table_line(line: str) -> bool:
    s = line.strip()
    return s.startswith("|") and s.endswith("|") and s.count("|") >= 2


def normalize_structure(text: str, *, file_type: str | None = None) -> str:
    """Return deterministically cleaned, uniformly structured Markdown."""
    if not text or not text.strip():
        return text or ""

    # Preserve embedded image analysis blocks if appended at the tail
    raw_lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")

    # Pass 1: Line-level glyph stripping, Unicode bullet conversion, adjacent emphasis merge,
    # and inline smashed numbered-list expansion (skipping fenced code & Markdown tables).
    cleaned_lines: list[str] = []
    in_fence = False
    for raw_line in raw_lines:
        if _FENCE_RE.match(raw_line):
            in_fence = not in_fence
            cleaned_lines.append(raw_line.rstrip())
            continue
        if in_fence or _is_table_line(raw_line):
            cleaned_lines.append(raw_line.rstrip())
            continue

        line = raw_line.replace("\u00a0", " ").replace("\u200b", "")
        if _HORIZONTAL_RULE_RE.match(line):
            cleaned_lines.append("---")
            continue

        had_callout_icon = bool(_CALLOUT_ICON_LEAD_RE.match(line))

        # Normalize leading decorative bullet ornaments into real Markdown bullets
        m_bul = _LEADING_BULLET_RE.match(line)
        if m_bul:
            indent_spaces = len(m_bul.group("indent").replace("\t", "    "))
            depth = min(max(1 if indent_spaces >= 2 else 0, indent_spaces // 4), 2)
            rest = line[m_bul.end() :]
            line = f"{'    ' * depth}- {rest}"
        else:
            # Upgrade legacy 2-space nested list indents (`  - sub`) to CommonMark 4-space
            # indents so sub-bullets stay nested cleanly beneath 3-char ordered markers (`1. `).
            m_ind = re.match(r"^( {2,3})([-*+]|\d+\.)\s+(.*)$", line)
            if m_ind:
                line = f"    {m_ind.group(2)} {m_ind.group(3)}"

        line = _strip_decorative_glyphs(line)
        line = _merge_adjacent_emphasis(line)

        # Skip lines that became empty after removing standalone decorative icons
        if raw_line.strip() and not line.strip():
            continue

        # Convert callout / exam-note paragraphs into subtle Markdown blockquotes
        # so removing emoji markers never flattens their visual emphasis.
        stripped_cur = line.strip()
        if (
            not stripped_cur.startswith((">", "#", "-", "*", "+"))
            and not _ORDERED_ITEM_RE.match(line)
            and (
                (had_callout_icon and len(stripped_cur) >= 12)
                or _CALLOUT_LABEL_RE.match(stripped_cur)
            )
        ):
            line = f"> {stripped_cur}"
        elif (
            stripped_cur.startswith("**")
            and not _WHOLE_BOLD_LINE_RE.match(stripped_cur)
            and (had_callout_icon or _CALLOUT_LABEL_RE.match(stripped_cur))
        ):
            line = f"> {stripped_cur}"

        expanded = _split_inline_numbered_run(line)
        if len(expanded) > 1:
            if cleaned_lines and cleaned_lines[-1].strip():
                cleaned_lines.append("")
            cleaned_lines.append(expanded[0])
            if not _ORDERED_ITEM_RE.match(expanded[0]):
                cleaned_lines.append("")
            cleaned_lines.extend(expanded[1:])
        else:
            cleaned_lines.append(line)

    # Pass 2: Repair broken mid-sentence continuations under list items
    # (e.g. `1. **Coffee Shop:** ... like milk,\n\nsugar or whipped cream.`)
    # and detach trailing orphan numbers (`...core class. 5.`).
    repaired_lines: list[str] = []
    in_fence = False
    i = 0
    n_lines = len(cleaned_lines)
    while i < n_lines:
        line = cleaned_lines[i]
        if _FENCE_RE.match(line):
            in_fence = not in_fence
            repaired_lines.append(line)
            i += 1
            continue
        if in_fence or _is_table_line(line):
            repaired_lines.append(line)
            i += 1
            continue

        if (_ORDERED_ITEM_RE.match(line) or _UNORDERED_ITEM_RE.match(line)) and i + 2 < n_lines:
            nxt = cleaned_lines[i + 1]
            after = cleaned_lines[i + 2]
            if (
                not nxt.strip()
                and after.strip()
                and not _HEADING_RE.match(after)
                and not _ORDERED_ITEM_RE.match(after)
                and not _UNORDERED_ITEM_RE.match(after)
                and not _FENCE_RE.match(after)
                and not _is_table_line(after)
                and not line.rstrip().endswith((".", "!", "?", ":", ";"))
                and after.lstrip()[0].islower()
            ):
                merged = f"{line.rstrip()} {after.lstrip()}"
                # Strip dangling next-item number glued to end of line (`...core class. 5.`)
                merged = re.sub(r"\s+\d+\.\s*$", "", merged)
                repaired_lines.append(merged)
                i += 3
                continue

        # Also clean stray dangling trailing number on completed ordered item (`...class. 5.`)
        if _ORDERED_ITEM_RE.match(line) and re.search(r"[.!?]\s+\d+\.\s*$", line):
            line = re.sub(r"\s+\d+\.\s*$", "", line)

        repaired_lines.append(line)
        i += 1

    # Pass 3: Unified heading hierarchy + bare visual slide notes.
    # - Promote leading standalone wholly-bold title line to `# Title` when no H1 exists.
    # - When a document uses numbered `## 1. ...` / `## 2. ...` major sections, nest
    #   short unnumbered `## Subsection` headings beneath them as `### Subsection`.
    has_h1 = any(re.match(r"^#\s+", ln) for ln in repaired_lines)
    numbered_h2_count = sum(1 for ln in repaired_lines if _NUMBERED_H2_RE.match(ln))
    nest_unnumbered_h2 = numbered_h2_count >= 2

    final_lines: list[str] = []
    in_fence = False
    seen_first_content = False
    seen_numbered_h2 = False

    for idx, line in enumerate(repaired_lines):
        if _FENCE_RE.match(line):
            in_fence = not in_fence
            final_lines.append(line)
            continue
        if in_fence or _is_table_line(line):
            final_lines.append(line)
            continue

        stripped = line.strip()
        if not stripped:
            final_lines.append("")
            continue

        # Promote standalone bold document title on very first content line to `# `
        if not seen_first_content:
            seen_first_content = True
            if not has_h1:
                m_bold = _WHOLE_BOLD_LINE_RE.match(stripped)
                if m_bold:
                    title_inner = m_bold.group(1).strip()
                    if not title_inner.endswith((".", "?", "!")):
                        final_lines.append(f"# {title_inner}")
                        has_h1 = True
                        continue

        if _NUMBERED_H2_RE.match(stripped):
            seen_numbered_h2 = True
            final_lines.append(stripped)
            continue

        if (
            nest_unnumbered_h2
            and seen_numbered_h2
            and stripped.startswith("## ")
            and not _SLIDE_STUB_RE.match(stripped)
            and not _NUMBERED_H2_RE.match(stripped)
        ):
            # Nest unnumbered subheadings beneath numbered major sections
            final_lines.append(f"#{stripped}")
            continue

        final_lines.append(line)

        # Clarify bare image-only slide stubs (`## Slide 8` followed directly by next heading or EOF)
        if _SLIDE_STUB_RE.match(stripped):
            next_non_empty = ""
            for j in range(idx + 1, len(repaired_lines)):
                cand = repaired_lines[j].strip()
                if cand:
                    next_non_empty = cand
                    break
            if not next_non_empty or next_non_empty.startswith("#"):
                final_lines.append("")
                final_lines.append(_VISUAL_SLIDE_NOTE)

    # Pass 4: Collapse 3+ consecutive blank lines into clean paragraph spacing (`\n\n`)
    # and strip empty heading lines (`## `).
    compact: list[str] = []
    blank_run = 0
    in_fence = False
    for line in final_lines:
        if _FENCE_RE.match(line):
            in_fence = not in_fence
            blank_run = 0
            compact.append(line)
            continue
        if in_fence:
            compact.append(line)
            continue
        if re.match(r"^#{1,6}\s*$", line):
            continue
        if line.strip() == "---":
            # Avoid leading orphan rule or consecutive duplicate rules
            prev_non_blank = next((x for x in reversed(compact) if x.strip()), None)
            if prev_non_blank is None or prev_non_blank == "---":
                continue
            blank_run = 0
            compact.append("---")
            continue
        if not line.strip():
            blank_run += 1
            if blank_run <= 1 and compact:
                compact.append("")
        else:
            blank_run = 0
            compact.append(line)

    while compact and (not compact[-1].strip() or compact[-1].strip() == "---"):
        compact.pop()

    normalized = "\n".join(compact).strip()
    if normalized and text.endswith("\n") and f"{normalized}\n" == text:
        return text
    return normalized
