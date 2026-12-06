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

import hashlib
import logging

from sqlalchemy.orm import Session

from app.core.tiers import Tier, has_llm
from app.crud import audio as audio_crud
from app.models.enums import OutputMode
from app.models.processed_content import ProcessedContent
from app.services.audio import heading_labels, narration_prefs, reader_only
from app.services.audio.code_narration import prepare_code_for_speech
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
        db: Session,
        pc: ProcessedContent,
        mode: OutputMode,
        tier: Tier,
        *,
        skip_redundant_headings: bool = True,
        custom_lexicon: dict[str, str] | None = None,
        code_narration_mode: str = "ai",
    ) -> str:
        """Return the source text for ``mode`` (generating summary/explanation on
        demand and persisting it). Raises ``ExplainNotAvailableError`` for Explain
        on Tier C, or ``ValueError`` if there is no text to speak.

        ``skip_redundant_headings`` shapes the *spoken* form only. What gets
        persisted below is untouched by it — the screen and the download must
        show the document, not a narration of it."""
        extracted = (pc.extracted_text or "").strip()

        def speak(text: str | None) -> str:
            spoken_text = prepare_code_for_speech(
                text, tier, pc, mode=code_narration_mode
            )
            if pc is not None and db is not None:
                db.add(pc)
                try:
                    db.commit()
                except Exception:
                    db.rollback()
            labels, lines = (
                _narration_decisions(db, pc, spoken_text or "", tier)
                if skip_redundant_headings
                else (None, set())
            )
            # Muted passages apply whatever the cleaner-listening setting says.
            # Turning off the automatic tidying is not a request to be read the
            # paragraphs you explicitly asked to skip.
            return strip_markdown_for_speech(
                spoken_text,
                skip_redundant_headings=skip_redundant_headings,
                skip_labels=labels,
                skip_lines=lines | narration_prefs.muted_lines(pc),
                skip_phrases=narration_prefs.muted_phrases(pc),
                apply_lexicon=True,
                custom_lexicon=custom_lexicon,
            )

        if mode is OutputMode.FULL_TEXT:
            if not extracted:
                raise ValueError("This file has no extracted text to read.")
            # Markdown source files (and some extractors) carry formatting too.
            return speak(pc.extracted_text)

        if mode is OutputMode.SUMMARIZE:
            if pc.summary and pc.summary.strip():
                return speak(pc.summary)
            summary = summarize_service.summarize_text(extracted, tier)
            # Persist the Markdown the screen renders; speak the stripped form.
            audio_crud.save_summary(db, pc, summary)
            return speak(summary)

        if mode is OutputMode.EXPLAIN:
            if not has_llm(tier):
                # No instruction-following LLM fits (§8.4) — rejected upstream (400).
                raise ExplainNotAvailableError(EXPLAIN_UNAVAILABLE_MESSAGE)
            if pc.explanation and pc.explanation.strip():
                return speak(pc.explanation)
            explanation = explain_service.explain_text(extracted, tier)
            audio_crud.save_explanation(db, pc, explanation)
            return speak(explanation)

        raise ValueError(f"Unknown output mode: {mode!r}")  # pragma: no cover


def _narration_decisions(
    db: Session, pc: ProcessedContent, text: str, tier: Tier
) -> tuple[set[str] | None, set[str]]:
    """What narration should leave out: ``(section labels, whole lines)``.

    Two judgements, cached together because they belong to the same text and are
    invalidated by the same edit. Each costs a language-model call, and the
    answer belongs to the text rather than to any one recording — so
    regenerating audio, or switching voice, reuses them; editing the text
    invalidates them, because the hash no longer matches.

    A ``None`` label set means "no opinion": the caller falls back to deciding by
    repeat count. An empty *line* set means "leave every line in", which is the
    safe direction and what every failure resolves to.
    """
    if not text.strip():
        return None, set()

    label_shortlist = heading_labels.candidates(text)
    line_shortlist = reader_only.candidates(text)
    if not label_shortlist and not line_shortlist:
        # The common case for model output, and it must not cost anything.
        return set(), set()

    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    cached = narration_prefs.automatic(pc, digest)
    if cached is not None:
        return cached

    labels = heading_labels.labels_to_skip(text, tier) if label_shortlist else set()
    lines = reader_only.lines_to_skip(text, tier) if line_shortlist else set()

    narration_prefs.remember_automatic(pc, digest, labels, lines)
    db.add(pc)
    db.commit()
    return labels, lines
