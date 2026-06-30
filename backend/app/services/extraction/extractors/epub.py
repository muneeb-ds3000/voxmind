"""EPUB extractor — ebooklib to walk chapters, BeautifulSoup to strip HTML.

Each XHTML document item is converted to prose with ``get_text`` and joined in
spine order (FR-04).
"""

from __future__ import annotations

from pathlib import Path

from app.services.extraction.extractors import ExtractionResult


def extract(file_path: Path, embedded_dir: Path | None = None) -> ExtractionResult:
    import ebooklib
    from bs4 import BeautifulSoup
    from ebooklib import epub

    book = epub.read_epub(str(Path(file_path)))

    parts: list[str] = []
    for item in book.get_items_of_type(ebooklib.ITEM_DOCUMENT):
        html = item.get_content().decode("utf-8", errors="replace")
        soup = BeautifulSoup(html, "html.parser")
        chapter = soup.get_text(separator="\n").strip()
        if chapter:
            parts.append(chapter)

    text = "\n\n".join(parts).strip()
    return ExtractionResult(text=text)
