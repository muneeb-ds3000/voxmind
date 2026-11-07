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

import logging
import re
from pathlib import Path

from app.core.tiers.tier import Tier
from app.models.enums import FileCategory
from app.services.models import ollama_client, registry
from app.services.models.registry import Engine, Task

logger = logging.getLogger(__name__)

# Tier C (and below) return this for a text-less image — no model, by design.
TIER_C_IMAGE_SENTINEL = "No readable text was found in this image."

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


def describe_image(image_path: str | Path, tier: Tier) -> str:
    """Describe a single image. Tier A/B use Gemma; Tier C returns the sentinel."""
    spec = registry.resolve(tier, Task.IMAGE_DESCRIPTION)
    if spec.engine is not Engine.OLLAMA or not spec.model:
        return TIER_C_IMAGE_SENTINEL

    ollama_client.require_ready(spec.model)
    raw = ollama_client.generate_with_image(
        spec.model, _IMAGE_PROMPT, image_path
    ).strip()
    if not raw:
        return TIER_C_IMAGE_SENTINEL
    return _strip_preamble(raw)


def describe_embedded_images(embedded_dir: str | Path, tier: Tier) -> list[str]:
    """Describe every embedded image in ``embedded_dir``, in page order (§3.3).

    Returns one description per image. On Tier C (no image model) returns an empty
    list — the orchestrator still marks the pass done, just with no descriptions.
    """
    if tier not in (Tier.A, Tier.B):
        return []
    return [describe_image(path, tier) for path in _ordered_embedded_images(embedded_dir)]


def build_embedded_appendix(descriptions: list[str]) -> str:
    """Format descriptions as ``[Embedded image N: ...]`` blocks (empties skipped)."""
    blocks = []
    for index, description in enumerate(descriptions, start=1):
        text = (description or "").strip()
        if text:
            blocks.append(f"[Embedded image {index}: {text}]")
    return "\n\n".join(blocks)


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
) -> bool:
    """True when the embedded-image pass should run for a record (§3.3).

    Only for DOCUMENTs that actually have embedded images, that haven't been
    described yet, on a tier with an image model (A/B). The idempotency guard
    (``already_described``) is what stops a re-run from double-appending.
    """
    return (
        category is FileCategory.DOCUMENT
        and embedded_image_count > 0
        and not already_described
        and tier in (Tier.A, Tier.B)
    )


def _ordered_embedded_images(embedded_dir: str | Path) -> list[Path]:
    """Embedded images sorted by their numeric index (img_1, img_2, ... img_10)."""
    directory = Path(embedded_dir)
    if not directory.exists():
        return []

    def _index(path: Path) -> int:
        try:
            return int(path.stem.split("_", 1)[1])
        except (IndexError, ValueError):
            return 0

    return sorted(directory.glob("img_*"), key=_index)
