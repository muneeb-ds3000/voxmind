"""Reusable model runtime (Impl. Ref. §6.4, §7, §8).

Built first by the Image Understanding module (the first model-consuming
module) and imported unchanged by Text Understanding (Gemma Summarize/Explain)
and Audio (TTS loading). Three pieces:

* ``runtime``       — sequential load→run→free context manager (§6.4).
* ``ollama_client`` — talks to the LOCAL Ollama server for Gemma (§7, §8).
* ``registry``      — which engine/model per (tier, task) + presence checks (§8.1).

Heavy dependencies (ollama, paddleocr, pytesseract) are imported lazily inside
functions, so importing this package never requires the model stack — unit tests
run against injected fakes.
"""

from __future__ import annotations

from app.services.models.errors import ModelUnavailableError
from app.services.models.registry import (
    Engine,
    ModelSpec,
    Task,
    check_available,
    check_text_available,
    ocr_fallback_spec,
    resolve,
)
from app.services.models.runtime import (
    load_model,
    reset_runtime,
    should_keep_resident,
)

__all__ = [
    "ModelUnavailableError",
    "Engine",
    "ModelSpec",
    "Task",
    "resolve",
    "ocr_fallback_spec",
    "check_available",
    "check_text_available",
    "load_model",
    "reset_runtime",
    "should_keep_resident",
]
