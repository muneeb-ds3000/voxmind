"""PPTX extractor — python-pptx for slide text, the zip container for images.

Slide text is read shape-by-shape in slide order (FR-04). Slide/media images
live under ``ppt/media/`` in the .pptx zip and are copied out and counted.
"""

from __future__ import annotations

import zipfile
from pathlib import Path

from app.services.extraction.extractors import ExtractionResult


def extract(file_path: Path, embedded_dir: Path | None = None) -> ExtractionResult:
    from pptx import Presentation  # python-pptx

    file_path = Path(file_path)
    presentation = Presentation(str(file_path))

    parts: list[str] = []
    for slide in presentation.slides:
        for shape in slide.shapes:
            if shape.has_text_frame:
                for paragraph in shape.text_frame.paragraphs:
                    line = "".join(run.text for run in paragraph.runs)
                    if line.strip():
                        parts.append(line)
            if getattr(shape, "has_table", False):
                for row in shape.table.rows:
                    cells = [cell.text.strip() for cell in row.cells]
                    joined = "\t".join(c for c in cells if c)
                    if joined:
                        parts.append(joined)

    text = "\n".join(parts).strip()
    embedded_count = (
        _extract_media(file_path, embedded_dir) if embedded_dir is not None else 0
    )
    return ExtractionResult(text=text, embedded_image_count=embedded_count)


def _extract_media(file_path: Path, embedded_dir: Path) -> int:
    """Copy ``ppt/media/*`` entries out of the pptx zip; return how many."""
    saved = 0
    with zipfile.ZipFile(file_path) as zf:
        for name in zf.namelist():
            if name.startswith("ppt/media/") and not name.endswith("/"):
                data = zf.read(name)
                if not data:
                    continue
                embedded_dir.mkdir(parents=True, exist_ok=True)
                ext = Path(name).suffix or ".bin"
                saved += 1
                (embedded_dir / f"img_{saved}{ext}").write_bytes(data)
    return saved
