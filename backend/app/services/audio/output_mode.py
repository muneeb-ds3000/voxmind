"""The ``OutputModeController`` (§10.2) — picks the text a mode should speak.

This is where the documented ``OutputModeController`` class finally lives (as the
Text Understanding brief anticipated). It selects between the three output modes
and hands the right source text to TTS:

* **FULL_TEXT** → the record's ``extracted_text`` verbatim (must be present).
* **SUMMARIZE** → the stored ``summary`` if present; otherwise generate it once via
  the Text Understanding pure function ``summarize_text`` (all tiers: Gemma on A/B,
  ``sumy`` on C), persist it to the ``summary`` column, and use it.
* **EXPLAIN**   → the stored ``explanation`` if present; otherwise generate it via
  ``explain_text`` (Tiers A/B only), persist it, and use it. On Tier C / BELOW_MIN
  it raises ``ExplainNotAvailableError`` (the endpoint rejects it with 400 first;
  this is defense-in-depth).

It reuses the Text Understanding **pure functions** (not their pipeline/status
machinery), so audio generation keeps its own single status. Generated
summary/explanation are persisted WITHOUT changing status (``crud.audio.save_*``),
because the record must stay ``GENERATING_AUDIO`` while audio is produced.
"""

from __future__ import annotations

import logging

from sqlalchemy.orm import Session

from app.core.tiers.tier import Tier
from app.crud import audio as audio_crud
from app.models.enums import OutputMode
from app.models.processed_content import ProcessedContent
from app.services.audio.speech_text import strip_markdown_for_speech
from app.services.text_understanding import explain as explain_service
from app.services.text_understanding import summarize as summarize_service
from app.services.text_understanding.explain import (  # noqa: F401  (re-exported)
    EXPLAIN_UNAVAILABLE_MESSAGE,
    ExplainNotAvailableError,
)

logger = logging.getLogger(__name__)


class OutputModeController:
    """Selects Full Text / Summarize / Explain and returns the text to speak."""

    @staticmethod
    def resolve_source_text(
        db: Session, pc: ProcessedContent, mode: OutputMode, tier: Tier
    ) -> str:
        """Return the source text for ``mode`` (generating summary/explanation on
        demand and persisting it). Raises ``ExplainNotAvailableError`` for Explain
        on Tier C, or ``ValueError`` if there is no text to speak."""
        extracted = (pc.extracted_text or "").strip()

        if mode is OutputMode.FULL_TEXT:
            if not extracted:
                raise ValueError("This file has no extracted text to read.")
            # Markdown source files (and some extractors) carry formatting too.
            return strip_markdown_for_speech(pc.extracted_text)

        if mode is OutputMode.SUMMARIZE:
            if pc.summary and pc.summary.strip():
                return strip_markdown_for_speech(pc.summary)
            summary = summarize_service.summarize_text(extracted, tier)
            # Persist the Markdown the screen renders; speak the stripped form.
            audio_crud.save_summary(db, pc, summary)
            return strip_markdown_for_speech(summary)

        if mode is OutputMode.EXPLAIN:
            if tier in (Tier.C, Tier.BELOW_MIN):
                # No instruction-following LLM fits (§8.4) — rejected upstream (400).
                raise ExplainNotAvailableError(EXPLAIN_UNAVAILABLE_MESSAGE)
            if pc.explanation and pc.explanation.strip():
                return strip_markdown_for_speech(pc.explanation)
            explanation = explain_service.explain_text(extracted, tier)
            audio_crud.save_explanation(db, pc, explanation)
            return strip_markdown_for_speech(explanation)

        raise ValueError(f"Unknown output mode: {mode!r}")  # pragma: no cover
