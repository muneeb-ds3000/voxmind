"""Content-addressed (SHA-256) extraction artifact cache.

When an identical document (same ``content_sha256``) is uploaded again (e.g.
across folders, local profiles, or after re-uploading with ``allow_duplicate``),
reusing cached Markdown text, page count, and embedded images finishes in <50ms
without re-running PyMuPDF / python-docx / python-pptx.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
from pathlib import Path

from app.core.config import settings
from app.services.extraction.extractors import ExtractionResult

logger = logging.getLogger(__name__)

_CACHE_VERSION = "v1"


def _cache_dir(content_sha256: str, file_type: str) -> Path:
    digest = content_sha256.strip().lower()
    return (
        Path(settings.STORAGE_DIR).resolve()
        / "cache"
        / "extract"
        / _CACHE_VERSION
        / digest[:2]
        / f"{digest}_{file_type.lower()}"
    )


def load_cached_extraction(
    content_sha256: str | None,
    file_type: str,
    target_embedded_dir: Path | None,
) -> ExtractionResult | None:
    """Restore cached extraction output + embedded images if available."""
    if not content_sha256 or len(content_sha256) < 16:
        return None
    cdir = _cache_dir(content_sha256, file_type)
    meta_path = cdir / "meta.json"
    text_path = cdir / "extracted.md"
    if not (meta_path.is_file() and text_path.is_file()):
        return None

    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        text = text_path.read_text(encoding="utf-8")
        page_count = meta.get("page_count")
        img_count = int(meta.get("embedded_image_count") or 0)

        cached_emb = cdir / "embedded"
        if target_embedded_dir is not None and cached_emb.is_dir():
            target_embedded_dir.mkdir(parents=True, exist_ok=True)
            for src in cached_emb.iterdir():
                if src.is_file():
                    shutil.copy2(src, target_embedded_dir / src.name)

        return ExtractionResult(
            text=text,
            page_count=int(page_count) if page_count is not None else None,
            embedded_image_count=img_count,
        )
    except Exception as exc:
        logger.debug("Extraction cache read missed/failed for %s: %s", content_sha256[:12], exc)
        return None


def save_cached_extraction(
    content_sha256: str | None,
    file_type: str,
    result: ExtractionResult,
    source_embedded_dir: Path | None,
) -> None:
    """Atomically store extracted Markdown + embedded images keyed by SHA-256."""
    if not content_sha256 or len(content_sha256) < 16:
        return
    if not result.text or not result.text.strip():
        return
    cdir = _cache_dir(content_sha256, file_type)
    tmp_dir = cdir.parent / f".{cdir.name}.{os.getpid()}.tmp"
    try:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        tmp_dir.mkdir(parents=True, exist_ok=True)
        (tmp_dir / "extracted.md").write_text(result.text, encoding="utf-8")
        (tmp_dir / "meta.json").write_text(
            json.dumps(
                {
                    "version": _CACHE_VERSION,
                    "file_type": file_type,
                    "page_count": result.page_count,
                    "embedded_image_count": result.embedded_image_count,
                }
            ),
            encoding="utf-8",
        )
        if source_embedded_dir is not None and source_embedded_dir.is_dir():
            dst_emb = tmp_dir / "embedded"
            dst_emb.mkdir(parents=True, exist_ok=True)
            for src in source_embedded_dir.iterdir():
                if src.is_file():
                    shutil.copy2(src, dst_emb / src.name)
        if cdir.exists():
            shutil.rmtree(cdir, ignore_errors=True)
        os.replace(tmp_dir, cdir)
    except Exception as exc:
        logger.debug("Extraction cache write skipped for %s: %s", content_sha256[:12], exc)
        shutil.rmtree(tmp_dir, ignore_errors=True)
