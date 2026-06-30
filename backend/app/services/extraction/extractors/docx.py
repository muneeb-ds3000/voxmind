"""DOCX extractor — python-docx for text, the zip container for embedded images.

Text is collected from paragraphs and tables in document order (FR-04). Embedded
images live under ``word/media/`` in the .docx zip and are copied out verbatim
and counted.
"""

from __future__ import annotations

import zipfile
from pathlib import Path

from app.services.extraction.extractors import ExtractionResult


def extract(file_path: Path, embedded_dir: Path | None = None) -> ExtractionResult:
    import docx  # python-docx

    file_path = Path(file_path)
    document = docx.Document(str(file_path))

    parts: list[str] = []
    for paragraph in document.paragraphs:
        if paragraph.text:
            parts.append(paragraph.text)
    for table in document.tables:
        for row in table.rows:
            cells = [cell.text.strip() for cell in row.cells]
            line = "\t".join(c for c in cells if c)
            if line:
                parts.append(line)

    text = "\n".join(parts).strip()
    embedded_count = (
        _extract_media(file_path, embedded_dir) if embedded_dir is not None else 0
    )
    return ExtractionResult(text=text, embedded_image_count=embedded_count)


def _extract_media(file_path: Path, embedded_dir: Path) -> int:
    """Copy ``word/media/*`` entries out of the docx zip; return how many."""
    saved = 0
    with zipfile.ZipFile(file_path) as zf:
        for name in zf.namelist():
            if name.startswith("word/media/") and not name.endswith("/"):
                data = zf.read(name)
                if not data:
                    continue
                embedded_dir.mkdir(parents=True, exist_ok=True)
                ext = Path(name).suffix or ".bin"
                saved += 1
                (embedded_dir / f"img_{saved}{ext}").write_bytes(data)
    return saved
