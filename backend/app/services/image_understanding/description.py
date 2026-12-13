"""Image description (ImageUnderstandingProcessor, §3.3, §8.5) — Phases 3b/3c.

Two jobs, both text-less-image work (text-bearing images go through OCR):

* **3b — standalone image:** ``describe_image(path, tier)`` asks Gemma to
  describe an image (Tiers A/B). Tier C has no image model, so it returns the
  sentinel — declining cleanly is the honest choice (§8.5).
* **3c — embedded images in a document:** ``describe_embedded_images(dir, tier)``
  describes each image a document extractor surfaced to its ``embedded/`` folder,
  in stable page order, so they can be "folded into the audio output alongside
  the document text" (§3.3).

This module is pure domain logic — it never touches the database. The Phase 4
orchestrator appends the descriptions to ``extracted_text`` and flips the
``embedded_images_described`` idempotency flag via crud. ``should_describe_embedded``
encodes exactly when that pass should run.

Gemma runs in the out-of-process Ollama server, so there is no in-process model to
load/free here (that runtime governs the OCR engines). All calls go through the
mockable ``ollama_client`` seam, so tests run without a live server.
"""

from __future__ import annotations

import hashlib
import logging
import re
from pathlib import Path
from typing import Any, Iterable

from app.core.config import settings
from app.core.perf import record_perf
from app.core.tiers import Tier, has_llm
from app.models.enums import FileCategory
from app.services import job_progress
from app.services.extraction import image_positions
from app.services.models import ollama_client, registry, runtime
from app.services.models.registry import Engine, Task

logger = logging.getLogger(__name__)

# Tier D (and below) return this for a text-less image — no model, by design.
TIER_D_IMAGE_SENTINEL = "No readable text was found in this image."
TIER_C_IMAGE_SENTINEL = TIER_D_IMAGE_SENTINEL  # legacy alias for tests/importers

# Description prompt (tune freely — brief §3.3b). Factual, concise, for a listener.
_IMAGE_PROMPT = (
    "You are describing an image for someone who cannot see it. In a few clear "
    "sentences, describe the main subject, the setting, any notable details, and "
    "any visible text. Be factual and concise. Do not include any introductory "
    "preamble such as 'Here is a description of the image:'."
)

_PREAMBLE_RE = re.compile(
    r"^(?:sure[!,.]?\s*)?(?:here(?:'s|\s+is)\s+(?:a\s+)?(?:brief\s+|concise\s+|clear\s+)?description\s+of\s+the\s+image\s*:\s*)",
    re.IGNORECASE,
)


def _strip_preamble(text: str) -> str:
    cleaned = _PREAMBLE_RE.sub("", text.strip()).strip()
    return cleaned or text.strip()


def compute_dhash(image_source: Path | bytes) -> int | None:
    """Compute a 64-bit perceptual difference hash (9x8 grayscale gradient).

    Catches re-encoded or slightly resized duplicate logos/headers/watermarks
    across PDF pages and PowerPoint slides in <1ms without invoking a VLM.
    """
    try:
        import io
        from PIL import Image

        if isinstance(image_source, (bytes, bytearray)):
            im_ctx = Image.open(io.BytesIO(image_source))
        else:
            im_ctx = Image.open(image_source)
        with im_ctx as im:
            gray = im.convert("L").resize((9, 8), Image.Resampling.BILINEAR)
            pixels = gray.tobytes()
        if not pixels or (max(pixels) - min(pixels)) < 8:
            # Flat/uniform images have no spatial gradient; rely on exact SHA-256 instead.
            return None
        bits = 0
        for row in range(8):
            row_start = row * 9
            for col in range(8):
                bits = (bits << 1) | (1 if pixels[row_start + col] > pixels[row_start + col + 1] else 0)
        if bits == 0 or bits == (1 << 64) - 1:
            return None
        return bits
    except Exception:
        return None


def hamming_distance(a: int, b: int) -> int:
    """Bit-count Hamming distance between two 64-bit perceptual hashes."""
    return (a ^ b).bit_count()


def _is_low_color_text_card(image_path: Path) -> bool:
    """True when an image looks like a clean grayscale/UI text screenshot rather than a photo/chart."""
    try:
        import numpy as np
        from PIL import Image

        with Image.open(image_path) as im:
            w, h = im.size
            if w < 150 or h < 80:
                return False
            sample = im.convert("RGB").resize((96, 96), Image.Resampling.BILINEAR)
            arr = np.asarray(sample, dtype=np.float32)
        rg = float(np.std(arr[:, :, 0] - arr[:, :, 1]))
        gb = float(np.std(arr[:, :, 1] - arr[:, :, 2]))
        return (rg + gb) < 18.0
    except Exception:
        return False


def _try_pure_text_screenshot_triage(image_path: Path, tier: Tier) -> str | None:
    """Skip slow VLM inference for crisp text-only screenshots/code cards via RapidOCR."""
    if not getattr(settings, "VISION_TEXT_TRIAGE_ENABLED", True):
        return None
    if not _is_low_color_text_card(image_path):
        return None
    try:
        from app.services.ocr import engines

        ocr_spec = registry.resolve(tier, Task.OCR)
        if ocr_spec.engine is not Engine.RAPIDOCR:
            return None
        with runtime.load_model(
            ocr_spec, lambda: engines.get_engine(Engine.RAPIDOCR)
        ) as engine:
            result = engine.recognize([image_path])
        text = (getattr(result, "text", "") or "").strip()
        conf = getattr(result, "avg_confidence", None)
        words = text.split()
        if len(text) >= 120 and len(words) >= 20 and conf is not None and conf >= 88.0:
            record_perf(
                "vision_text_triage_hit",
                tier=tier.value,
                chars=len(text),
                avg_conf=round(float(conf), 1),
            )
            return f"Text captured from image:\n{text}"
    except Exception:
        return None
    return None


def _full_res_ocr_hint(image_path: Path, tier: Tier) -> str:
    """Extract small/dense text via RapidOCR on the full-resolution image when downscaled."""
    cap = int(getattr(settings, "VISION_MAX_IMAGE_EDGE", 1280) or 0)
    if cap <= 0:
        return ""
    try:
        from PIL import Image

        with Image.open(image_path) as im:
            w, h = im.size
        if max(w, h) <= cap:
            return ""
    except Exception:
        return ""

    try:
        from app.services.ocr import engines

        ocr_spec = registry.resolve(tier, Task.OCR)
        if ocr_spec.engine is not Engine.RAPIDOCR:
            return ""
        with runtime.load_model(
            ocr_spec, lambda: engines.get_engine(Engine.RAPIDOCR)
        ) as engine:
            result = engine.recognize([image_path])
        text = (getattr(result, "text", "") or "").strip()
        if len(text) < 15:
            return ""
        return text[:2000]
    except Exception:
        return ""


def _call_vision_model(model: str, prompt: str, image_path: str | Path) -> str:
    try:
        return ollama_client.generate_with_image(
            model, prompt, image_path, temperature=0.3
        ).strip()
    except TypeError:
        return ollama_client.generate_with_image(model, prompt, image_path).strip()


def describe_image(
    image_path: str | Path,
    tier: Tier,
    *,
    skip_ready_check: bool = False,
) -> str:
    """Describe a single image. Tier A/B use Gemma; Tier D returns the sentinel."""
    spec = registry.resolve(tier, Task.IMAGE_DESCRIPTION)
    if spec.engine is not Engine.OLLAMA or not spec.model:
        return TIER_C_IMAGE_SENTINEL

    if not skip_ready_check:
        ollama_client.require_ready(spec.model)

    path = Path(image_path)
    triaged = _try_pure_text_screenshot_triage(path, tier)
    if triaged:
        return triaged

    prompt = _IMAGE_PROMPT
    hint = _full_res_ocr_hint(path, tier)
    if hint:
        prompt = (
            f"{_IMAGE_PROMPT}\n\n"
            "Verbatim text detected by full-resolution OCR "
            "(use this to preserve exact labels, numbers, and small text):\n"
            f'"""\n{hint}\n"""'
        )
        record_perf(
            "vision_ocr_hint",
            tier=tier.value,
            ocr_hint_chars=len(hint),
        )

    raw = _call_vision_model(spec.model, prompt, image_path)
    if not raw:
        return TIER_C_IMAGE_SENTINEL
    return _strip_preamble(raw)


def _image_index(path: Path) -> int:
    try:
        return int(path.stem.split("_", 1)[1])
    except (IndexError, ValueError):
        return 0


def _classify_embedded_image(
    path: Path,
    seen_hashes: set[str],
    seen_dhashes: list[int] | None = None,
) -> dict[str, Any]:
    """Extract metadata and zero-cost decorative/duplicate hints for one file."""
    data = path.read_bytes()
    size_bytes = len(data)
    digest = hashlib.sha256(data).hexdigest()
    is_exact_duplicate = digest in seen_hashes
    seen_hashes.add(digest)

    dhash = compute_dhash(data)
    is_near_duplicate = False
    if not is_exact_duplicate and dhash is not None and seen_dhashes is not None:
        if any(hamming_distance(dhash, prev) <= 3 for prev in seen_dhashes):
            is_near_duplicate = True
        else:
            seen_dhashes.append(dhash)
    elif dhash is not None and seen_dhashes is not None and dhash not in seen_dhashes:
        seen_dhashes.append(dhash)

    is_duplicate = is_exact_duplicate or is_near_duplicate

    width: int | None = None
    height: int | None = None
    is_animated = False
    try:
        import io
        from PIL import Image

        with Image.open(io.BytesIO(data)) as im:
            width, height = im.size
            is_animated = bool(getattr(im, "is_animated", False))
    except Exception:
        pass

    ext = path.suffix.lower()
    filter_reason: str | None = None
    is_likely_decorative = False

    if is_exact_duplicate:
        filter_reason = "Duplicate"
    elif is_near_duplicate:
        filter_reason = "Near-duplicate (visual)"
    elif ext == ".gif":
        is_likely_decorative = True
        filter_reason = "Animated GIF" if is_animated else "GIF graphic"
    elif width is not None and height is not None and width > 0 and height > 0:
        min_dim = min(width, height)
        max_dim = max(width, height)
        aspect = max_dim / float(min_dim)
        if min_dim < 72 or (aspect >= 5.5 and min_dim < 100):
            is_likely_decorative = True
            filter_reason = "Banner / divider"
        elif max_dim <= 136 and size_bytes < 6000:
            is_likely_decorative = True
            filter_reason = "Small icon"

    idx = _image_index(path)
    return {
        "index": idx,
        "name": path.name,
        "width": width,
        "height": height,
        "size_bytes": size_bytes,
        "is_duplicate": is_duplicate,
        "is_likely_decorative": is_likely_decorative,
        "filter_reason": filter_reason,
        "default_selected": not is_duplicate and not is_likely_decorative,
    }


def inspect_embedded_images(embedded_dir: str | Path) -> list[dict[str, Any]]:
    """Return ordered metadata, smart-filter flags, and source placement anchors."""
    directory = Path(embedded_dir)
    seen_hashes: set[str] = set()
    seen_dhashes: list[int] = []
    positions, page_count = image_positions.ensure_positions(directory)
    items: list[dict[str, Any]] = []
    for path in _ordered_embedded_images(directory):
        item = _classify_embedded_image(path, seen_hashes, seen_dhashes)
        pos = positions.get(item["index"], {})
        item["page"] = pos.get("page")
        item["y_ratio"] = pos.get("y_ratio")
        item["before_text"] = pos.get("before_text")
        item["after_text"] = pos.get("after_text")
        item["placement"] = pos.get("placement")
        item["page_count"] = page_count
        items.append(item)
    return items


def describe_embedded_images(
    embedded_dir: str | Path,
    tier: Tier,
    selected_indices: Iterable[int] | None = None,
    progress_id: int | None = None,
) -> list[str]:
    """Describe embedded images in ``embedded_dir``, in page order (§3.3).

    When ``selected_indices`` is provided, only images whose numeric index matches
    are sent to the Vision LLM; skipped slots stay ``""`` so ``build_embedded_appendix``
    preserves exact 1-based ``img_N`` numbering without running wasted inference.
    """
    if not has_llm(tier):
        return []

    paths = _ordered_embedded_images(embedded_dir)
    selected_set = set(selected_indices) if selected_indices is not None else None
    target_count = (
        len(paths)
        if selected_set is None
        else sum(1 for p in paths if _image_index(p) in selected_set)
    )
    if progress_id is not None and target_count > 0:
        job_progress.configure(progress_id, "Analyzing images", total=target_count)

    ready_checked = False
    results: list[str] = []
    described_by_dhash: list[tuple[int, str]] = []
    for path in paths:
        if selected_set is not None and _image_index(path) not in selected_set:
            results.append("")
            continue
        job_progress.raise_if_cancelled(progress_id)
        dhash = compute_dhash(path)
        reused: str | None = None
        if dhash is not None:
            for prev_hash, prev_desc in described_by_dhash:
                if hamming_distance(dhash, prev_hash) <= 3:
                    reused = prev_desc
                    break
        if reused is not None:
            results.append(reused)
            record_perf("vision_dhash_dedup_hit", tier=tier.value)
        else:
            try:
                desc = describe_image(path, tier, skip_ready_check=ready_checked)
            except TypeError:
                desc = describe_image(path, tier)
            results.append(desc)
            if dhash is not None and desc:
                described_by_dhash.append((dhash, desc))
            ready_checked = True
        if progress_id is not None and target_count > 0:
            job_progress.advance(progress_id)
    return results


def build_embedded_appendix(descriptions: list[str]) -> str:
    """Format descriptions as ``[Embedded image N: ...]`` blocks (empties skipped)."""
    blocks = []
    for index, description in enumerate(descriptions, start=1):
        text = (description or "").strip()
        if text:
            blocks.append(f"[Embedded image {index}: {text}]")
    return "\n\n".join(blocks)


_EMBEDDED_MARKER_RE = re.compile(r"\[Embedded image\s+\d+\s*:\s*")


def strip_embedded_descriptions(existing_text: str | None) -> str:
    """Remove any trailing ``[Embedded image N: ...]`` appendix from extracted text."""
    text = existing_text or ""
    match = _EMBEDDED_MARKER_RE.search(text)
    if match is None:
        return text.rstrip()
    return text[: match.start()].rstrip()


def append_embedded_descriptions(existing_text: str | None, descriptions: list[str]) -> str:
    """Append the embedded-image appendix to a document's extracted text (once)."""
    appendix = build_embedded_appendix(descriptions)
    base = (existing_text or "").rstrip()
    if not appendix:
        return base
    return f"{base}\n\n{appendix}" if base else appendix


def should_describe_embedded(
    *,
    category: FileCategory,
    embedded_image_count: int,
    already_described: bool,
    tier: Tier,
    force: bool = False,
) -> bool:
    """True when the embedded-image pass should run for a record (§3.3).

    Only for DOCUMENTs that actually have embedded images, that haven't been
    described yet (or when explicitly re-analyzing via ``force=True``), on a tier
    with an image model (A/B). The idempotency guard (``already_described``) is
    what stops an accidental duplicate pass from double-appending.
    """
    return (
        category is FileCategory.DOCUMENT
        and embedded_image_count > 0
        and (not already_described or force)
        and has_llm(tier)
    )


def _ordered_embedded_images(embedded_dir: str | Path) -> list[Path]:
    """Embedded images sorted by their numeric index (img_1, img_2, ... img_10)."""
    directory = Path(embedded_dir)
    if not directory.exists():
        return []

    return sorted(directory.glob("img_*"), key=_image_index)
