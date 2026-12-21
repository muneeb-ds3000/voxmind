"""Shared embedded-media allowlists and SVG sanitization for document extraction & serving."""

from __future__ import annotations

import re

ALLOWED_MEDIA_EXTS: frozenset[str] = frozenset(
    {
        ".png",
        ".jpg",
        ".jpeg",
        ".webp",
        ".gif",
        ".bmp",
        ".tif",
        ".tiff",
        ".svg",
    }
)

SERVABLE_MEDIA_TYPES: dict[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
    ".svg": "image/svg+xml",
}

_DANGEROUS_BLOCK_RE = re.compile(
    r"<\s*(script|foreignobject|iframe|object|embed|applet|audio|video)\b[^>]*>.*?<\s*/\s*\1\s*>",
    re.IGNORECASE | re.DOTALL,
)
_DANGEROUS_SELF_RE = re.compile(
    r"<\s*(script|foreignobject|iframe|object|embed|applet|meta|link|base)\b[^>]*/?\s*>",
    re.IGNORECASE | re.DOTALL,
)
_EVENT_ATTR_RE = re.compile(
    r"""\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""",
    re.IGNORECASE,
)
_DANGEROUS_URI_ATTR_RE = re.compile(
    r"""\s+((?:xlink:)?href|src|action|formaction|poster)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*(?:text/html|image/svg\+xml))[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*(?:text/html|image/svg\+xml))[^']*'|[^\s>]*(?:javascript|vbscript):[^\s>]*)""",
    re.IGNORECASE,
)
_STYLE_DANGEROUS_RE = re.compile(
    r"""(?:javascript\s*:|vbscript\s*:|expression\s*\(|@import\b|url\s*\(\s*['"]?\s*(?:javascript|vbscript|data\s*:\s*text/html))""",
    re.IGNORECASE,
)
_ANIMATE_HREF_RE = re.compile(
    r"""<\s*(?:animate|set)\b[^>]*attributeName\s*=\s*["']?(?:xlink:)?href\b[^>]*/?\s*>""",
    re.IGNORECASE | re.DOTALL,
)


def sanitize_svg_markup(svg_text: str) -> str:
    """Strip executable scripts, event handlers, foreignObject, and JS URIs from SVG markup."""
    if not svg_text:
        return ""
    cleaned = _DANGEROUS_BLOCK_RE.sub("", svg_text)
    cleaned = _DANGEROUS_SELF_RE.sub("", cleaned)
    cleaned = _ANIMATE_HREF_RE.sub("", cleaned)
    cleaned = _EVENT_ATTR_RE.sub("", cleaned)
    cleaned = _DANGEROUS_URI_ATTR_RE.sub("", cleaned)
    cleaned = _STYLE_DANGEROUS_RE.sub("blocked:", cleaned)
    return cleaned


def sanitize_svg_bytes(raw: bytes) -> bytes:
    """Sanitize raw SVG bytes for safe storage and sandboxed serving."""
    text = raw.decode("utf-8", errors="replace")
    return sanitize_svg_markup(text).encode("utf-8")
