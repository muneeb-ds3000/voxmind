"""Image Understanding domain services (§3.3, §8.5).

* ``description`` — describe standalone images (3b) and embedded document images
  (3c) via Gemma on Tiers A/B; Tier C returns a sentinel.
* ``pipeline``    — the BackgroundTask orchestrator (added in Phase 4).

Description logic is pure (no DB); the Phase 4 pipeline persists results through
crud. Gemma runs in the local Ollama server via the mockable ``ollama_client``,
so these import cleanly and are unit-testable without a live model.
"""

from __future__ import annotations

from app.services.image_understanding.description import (
    TIER_C_IMAGE_SENTINEL,
    append_embedded_descriptions,
    build_embedded_appendix,
    describe_embedded_images,
    describe_image,
    should_describe_embedded,
)

__all__ = [
    "describe_image",
    "describe_embedded_images",
    "build_embedded_appendix",
    "append_embedded_descriptions",
    "should_describe_embedded",
    "TIER_C_IMAGE_SENTINEL",
]
