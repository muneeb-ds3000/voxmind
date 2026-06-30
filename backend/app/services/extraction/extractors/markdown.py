"""Markdown extractor — render to HTML, then strip to prose with BeautifulSoup.

(Brief Gap-note 2: ``markdown`` -> HTML -> ``beautifulsoup4`` reuses the HTML
parser already required for EPUB, so Markdown syntax is reduced to plain text.)
"""

from __future__ import annotations

from pathlib import Path

from app.services.extraction.extractors import ExtractionResult


def extract(file_path: Path, embedded_dir: Path | None = None) -> ExtractionResult:
    import markdown as md
    from bs4 import BeautifulSoup

    raw = Path(file_path).read_bytes().decode("utf-8-sig", errors="replace")
    html = md.markdown(raw, extensions=["tables", "fenced_code"])
    soup = BeautifulSoup(html, "html.parser")
    text = soup.get_text(separator="\n").strip()
    return ExtractionResult(text=text)
