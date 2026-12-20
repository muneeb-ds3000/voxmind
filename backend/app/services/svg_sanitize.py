"""Allowlist-based SVG markup sanitizer for Diagram Studio custom shapes.

Strips active/scripted elements (``<script>``, ``<foreignObject>``, ``<iframe>``,
``<object>``, ``<embed>``, ``<image>``, ``<use>``, ``<style>``, ``<animate*>``,
HTML form/link elements), inline ``on*`` event handlers, and dangerous URLs
(``javascript:``, ``vbscript:``, ``data:``, external ``url(...)``), while
preserving geometric SVG elements and presentation attributes used by
freehand paths, built-in shapes, and AI-reconstructed icons.
"""

from __future__ import annotations

import html
import re
from html.parser import HTMLParser

_ALLOWED_TAGS: dict[str, str] = {
    "svg": "svg",
    "g": "g",
    "path": "path",
    "rect": "rect",
    "circle": "circle",
    "ellipse": "ellipse",
    "line": "line",
    "polyline": "polyline",
    "polygon": "polygon",
    "text": "text",
    "tspan": "tspan",
    "defs": "defs",
    "lineargradient": "linearGradient",
    "radialgradient": "radialGradient",
    "stop": "stop",
    "clippath": "clipPath",
    "mask": "mask",
    "marker": "marker",
    "pattern": "pattern",
    "title": "title",
    "desc": "desc",
}

_DROP_SUBTREE_TAGS: frozenset[str] = frozenset(
    {
        "script",
        "style",
        "foreignobject",
        "iframe",
        "object",
        "embed",
        "noembed",
        "noscript",
        "template",
    }
)

_TEXT_TAGS: frozenset[str] = frozenset({"text", "tspan", "title", "desc"})

_ALLOWED_ATTRS: dict[str, str] = {
    "d": "d",
    "x": "x",
    "y": "y",
    "x1": "x1",
    "y1": "y1",
    "x2": "x2",
    "y2": "y2",
    "cx": "cx",
    "cy": "cy",
    "r": "r",
    "rx": "rx",
    "ry": "ry",
    "fx": "fx",
    "fy": "fy",
    "fr": "fr",
    "dx": "dx",
    "dy": "dy",
    "width": "width",
    "height": "height",
    "points": "points",
    "transform": "transform",
    "viewbox": "viewBox",
    "preserveaspectratio": "preserveAspectRatio",
    "orient": "orient",
    "refx": "refX",
    "refy": "refY",
    "markerwidth": "markerWidth",
    "markerheight": "markerHeight",
    "markerunits": "markerUnits",
    "gradientunits": "gradientUnits",
    "gradienttransform": "gradientTransform",
    "patternunits": "patternUnits",
    "patterntransform": "patternTransform",
    "clippathunits": "clipPathUnits",
    "maskunits": "maskUnits",
    "spreadmethod": "spreadMethod",
    "fill": "fill",
    "fill-opacity": "fill-opacity",
    "fill-rule": "fill-rule",
    "stroke": "stroke",
    "stroke-width": "stroke-width",
    "stroke-dasharray": "stroke-dasharray",
    "stroke-dashoffset": "stroke-dashoffset",
    "stroke-linecap": "stroke-linecap",
    "stroke-linejoin": "stroke-linejoin",
    "stroke-miterlimit": "stroke-miterlimit",
    "stroke-opacity": "stroke-opacity",
    "opacity": "opacity",
    "color": "color",
    "stop-color": "stop-color",
    "stop-opacity": "stop-opacity",
    "offset": "offset",
    "clip-path": "clip-path",
    "clip-rule": "clip-rule",
    "mask": "mask",
    "marker-start": "marker-start",
    "marker-mid": "marker-mid",
    "marker-end": "marker-end",
    "vector-effect": "vector-effect",
    "shape-rendering": "shape-rendering",
    "paint-order": "paint-order",
    "display": "display",
    "visibility": "visibility",
    "text-anchor": "text-anchor",
    "dominant-baseline": "dominant-baseline",
    "alignment-baseline": "alignment-baseline",
    "font-size": "font-size",
    "font-weight": "font-weight",
    "font-family": "font-family",
    "font-style": "font-style",
    "letter-spacing": "letter-spacing",
    "word-spacing": "word-spacing",
    "text-decoration": "text-decoration",
    "id": "id",
    "class": "class",
    "xmlns": "xmlns",
    "role": "role",
    "aria-label": "aria-label",
    "aria-hidden": "aria-hidden",
    "style": "style",
}

_DANGEROUS_VALUE_RE = re.compile(
    r"(?:javascript|vbscript)\s*:|data\s*:\s*text/html|expression\s*\(|@import|behavior\s*:",
    re.IGNORECASE,
)
_URL_FUNC_RE = re.compile(r"url\s*\(\s*(['\"]?)(.*?)\1\s*\)", re.IGNORECASE)
_CONTROL_WS_RE = re.compile(r"[\x00-\x1f\x7f]+")


def _is_safe_attr_value(attr_name: str, value: str) -> bool:
    cleaned = _CONTROL_WS_RE.sub("", value)
    if _DANGEROUS_VALUE_RE.search(cleaned):
        return False
    if attr_name == "xmlns":
        return cleaned.strip() == "http://www.w3.org/2000/svg"
    for m in _URL_FUNC_RE.finditer(cleaned):
        target = m.group(2).strip()
        if not target.startswith("#"):
            return False
    return True


class _SvgAllowlistParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self._drop_depth = 0
        self._open_stack: list[str] = []

    def _format_attrs(self, attrs: list[tuple[str, str | None]]) -> str:
        parts: list[str] = []
        seen: set[str] = set()
        for raw_name, raw_val in attrs:
            if not raw_name:
                continue
            low = raw_name.strip().lower()
            if low.startswith("on"):
                continue
            canonical = _ALLOWED_ATTRS.get(low)
            if canonical is None or canonical in seen:
                continue
            val = "" if raw_val is None else str(raw_val)
            if not _is_safe_attr_value(low, val):
                continue
            seen.add(canonical)
            parts.append(f'{canonical}="{html.escape(val, quote=True)}"')
        return (" " + " ".join(parts)) if parts else ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        low = tag.lower()
        if self._drop_depth > 0:
            if low in _DROP_SUBTREE_TAGS:
                self._drop_depth += 1
            return
        if low in _DROP_SUBTREE_TAGS:
            self._drop_depth = 1
            return
        canonical = _ALLOWED_TAGS.get(low)
        if canonical is None:
            return
        self.out.append(f"<{canonical}{self._format_attrs(attrs)}>")
        self._open_stack.append(canonical)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if self._drop_depth > 0:
            return
        low = tag.lower()
        if low in _DROP_SUBTREE_TAGS:
            return
        canonical = _ALLOWED_TAGS.get(low)
        if canonical is None:
            return
        self.out.append(f"<{canonical}{self._format_attrs(attrs)} />")

    def handle_endtag(self, tag: str) -> None:
        low = tag.lower()
        if self._drop_depth > 0:
            if low in _DROP_SUBTREE_TAGS:
                self._drop_depth -= 1
            return
        canonical = _ALLOWED_TAGS.get(low)
        if canonical is None:
            return
        if canonical in self._open_stack:
            while self._open_stack:
                popped = self._open_stack.pop()
                self.out.append(f"</{popped}>")
                if popped == canonical:
                    break

    def handle_data(self, data: str) -> None:
        if self._drop_depth > 0:
            return
        if self._open_stack and self._open_stack[-1].lower() in _TEXT_TAGS:
            self.out.append(html.escape(data, quote=False))

    def finalize(self) -> str:
        while self._open_stack:
            self.out.append(f"</{self._open_stack.pop()}>")
        return "".join(self.out).strip()


def sanitize_svg_markup(raw: str | None) -> str | None:
    """Return allowlist-sanitized SVG markup, or ``None`` if nothing safe remains."""
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    parser = _SvgAllowlistParser()
    parser.feed(text)
    parser.close()
    cleaned = parser.finalize()
    return cleaned or None
