"""Selective page/slide and section-heading slicing for Explain."""

from __future__ import annotations

import re
from pathlib import Path

from app.models.enums import FileType

_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
_MARKER_RE = re.compile(r"^#{1,6}\s+(?:Page|Slide)\s+(\d+)\b", re.IGNORECASE)
_FENCE_RE = re.compile(r"^\s*(```|~~~)")


def _is_fence_toggle(line: str, active_fence: str | None) -> str | None:
    m = _FENCE_RE.match(line)
    if not m:
        return active_fence
    marker = m.group(1)
    if not active_fence:
        return marker
    return None if active_fence == marker else active_fence


def _normalize_heading(text: str) -> str:
    cleaned = re.sub(r"[*_`#]", "", text or "").strip()
    return re.sub(r"\s+", " ", cleaned).casefold()


def _slice_by_headings(text: str, section_headings: list[str]) -> tuple[str, str]:
    wanted = {_normalize_heading(h): h.strip() for h in section_headings if (h or "").strip()}
    if not wanted:
        raise ValueError("Select at least one section heading to explain.")

    lines = text.splitlines()
    headings_found: list[tuple[int, int, str]] = []
    active_fence: str | None = None
    for idx, line in enumerate(lines):
        next_fence = _is_fence_toggle(line, active_fence)
        if next_fence != active_fence:
            active_fence = next_fence
            continue
        if active_fence:
            continue
        m = _HEADING_RE.match(line.strip())
        if m:
            headings_found.append((idx, len(m.group(1)), m.group(2).strip()))

    if not headings_found:
        raise ValueError("This document has no Markdown headings to filter by.")

    raw_spans: list[tuple[int, int, str]] = []
    for pos, (start_line, level, title) in enumerate(headings_found):
        if _normalize_heading(title) not in wanted:
            continue
        end_line = len(lines)
        for next_line, next_level, _ in headings_found[pos + 1 :]:
            if next_level <= level:
                end_line = next_line
                break
        raw_spans.append((start_line, end_line, title))

    if not raw_spans:
        raise ValueError("None of the selected section headings matched the document.")

    # Merge overlapping spans (e.g., user picked both a chapter and a subsection inside it).
    raw_spans.sort(key=lambda s: (s[0], -s[1]))
    merged: list[tuple[int, int]] = []
    matched_titles: list[str] = []
    for start_line, end_line, title in raw_spans:
        if title not in matched_titles:
            matched_titles.append(title)
        if merged and start_line < merged[-1][1]:
            prev_s, prev_e = merged[-1]
            merged[-1] = (prev_s, max(prev_e, end_line))
        else:
            merged.append((start_line, end_line))

    sliced_parts = [
        "\n".join(lines[s:e]).strip()
        for s, e in merged
        if "\n".join(lines[s:e]).strip()
    ]
    combined = "\n\n".join(sliced_parts).strip()
    if not combined:
        raise ValueError("The selected sections contain no readable text.")

    preview = ", ".join(matched_titles[:3])
    if len(matched_titles) > 3:
        preview += f" (+{len(matched_titles) - 3} more)"
    return combined, f"Sections: {preview}"


def _slice_by_explicit_markers(text: str, page_start: int, page_end: int) -> str | None:
    lines = text.splitlines()
    markers: list[tuple[int, int]] = []
    for idx, line in enumerate(lines):
        m = _MARKER_RE.match(line.strip())
        if m:
            markers.append((idx, int(m.group(1))))
    if len(markers) < 2:
        return None
    parts: list[str] = []
    for pos, (start_line, pnum) in enumerate(markers):
        if page_start <= pnum <= page_end:
            end_line = markers[pos + 1][0] if pos + 1 < len(markers) else len(lines)
            seg = "\n".join(lines[start_line:end_line]).strip()
            if seg:
                parts.append(seg)
    return "\n\n".join(parts).strip() if parts else None


def _slice_proportionally(
    text: str, page_start: int, page_end: int, page_count: int
) -> str:
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    if not paragraphs:
        return ""
    total_chars = sum(len(p) for p in paragraphs)
    lo_ratio = (page_start - 1) / page_count
    hi_ratio = min(1.0, page_end / page_count)
    lo_char = lo_ratio * total_chars
    hi_char = hi_ratio * total_chars

    picked: list[str] = []
    cursor = 0
    for para in paragraphs:
        para_end = cursor + len(para)
        if para_end >= lo_char and cursor <= hi_char:
            picked.append(para)
        cursor = para_end

    if not picked:
        idx = min(len(paragraphs) - 1, max(0, int(lo_ratio * len(paragraphs))))
        picked = [paragraphs[idx]]
    return "\n\n".join(picked).strip()


def slice_for_explain(
    *,
    extracted_text: str,
    page_start: int | None = None,
    page_end: int | None = None,
    section_headings: list[str] | None = None,
    stored_path: Path | None = None,
    file_type: FileType | None = None,
    page_count: int | None = None,
) -> tuple[str, str | None]:
    """Return ``(sliced_text, scope_label)`` for Explain; validates bounds cleanly."""
    clean_headings = [h.strip() for h in (section_headings or []) if h and h.strip()]
    has_pages = page_start is not None or page_end is not None

    if has_pages and clean_headings:
        raise ValueError(
            "Choose either a page range or specific sections, not both at once."
        )

    if not has_pages and not clean_headings:
        return extracted_text, None

    if clean_headings:
        return _slice_by_headings(extracted_text, clean_headings)

    assert page_start is not None or page_end is not None
    start = page_start if page_start is not None else 1
    end = page_end if page_end is not None else (page_count if page_count and page_count > 0 else start)

    if start < 1 or end < start:
        raise ValueError(f"Invalid page range: {start}–{end}.")
    if page_count is not None and page_count > 0 and start > page_count:
        raise ValueError(
            f"Start page {start} exceeds the document's {page_count} pages."
        )
    effective_end = min(end, page_count) if (page_count and page_count > 0) else end
    exact_label = f"Pages {start}–{effective_end}" if start != effective_end else f"Page {start}"

    if stored_path is not None and stored_path.is_file():
        if file_type is FileType.PDF:
            from app.services.extraction.extractors import pdf as pdf_extractor

            sliced = pdf_extractor.extract_page_range(stored_path, start, effective_end)
            if sliced.strip():
                return sliced, exact_label
        elif file_type is FileType.PPTX:
            from app.services.extraction.extractors import pptx as pptx_extractor

            sliced = pptx_extractor.extract_slide_range(stored_path, start, effective_end)
            if sliced.strip():
                slide_label = (
                    f"Slides {start}–{effective_end}" if start != effective_end else f"Slide {start}"
                )
                return sliced, slide_label

    marker_slice = _slice_by_explicit_markers(extracted_text, start, effective_end)
    if marker_slice:
        return marker_slice, exact_label

    if not page_count or page_count <= 1:
        raise ValueError("Page ranges are only supported on multi-page documents.")

    approx_slice = _slice_proportionally(extracted_text, start, effective_end, page_count)
    if not approx_slice:
        raise ValueError("No readable text found in that page range.")
    return approx_slice, f"{exact_label} (approx.)"
