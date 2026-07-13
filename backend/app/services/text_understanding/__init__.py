"""Text Understanding module (Impl. Ref. §2.3 / §12.3, FR-10–FR-13).

Takes ``ProcessedContent.extracted_text`` (produced upstream by Document Input or
Image Understanding) and, on the user's request, produces either a **Summarize**
output or an **Explain** output — two SEPARATE, DISTINCT features:

* **Summarize** = remove the unimportant details, keep only the key points
  (condensation). All tiers: Gemma on A/B, ``sumy`` (extractive) on C.
* **Explain**   = rewrite the content in simple, plain words (simplification).
  Tiers A/B only — an instruction-following LLM is required, which Tier C lacks.

``Full Text`` (the raw ``extracted_text`` read verbatim) is NOT a Text
Understanding operation — that output-mode choice lives at the Audio stage.

Pieces (built in the reference's order):
* ``preprocess`` — clean raw extracted text (FR-10).
* ``chunker``    — split long text for the LLM path (FR-11).
* ``prompts``    — the Summarize / combine / Explain prompt templates.
* ``summarize``  — LLM map-reduce (A/B) + sumy (C) (FR-12).
* ``explain``    — LLM (A/B); rejected on C (FR-13).
* ``pipeline``   — the two BackgroundTask entrypoints + status transitions.

Reuses the shared model runtime (``app.services.models`` + ``app.core.tiers``)
unchanged; the only network endpoint is the LOCAL Ollama server.
"""

from __future__ import annotations
