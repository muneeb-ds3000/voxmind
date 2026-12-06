"""Save a user's own edits to extracted text, a summary, or an explanation.

Everything the app produces is a draft. Refinement covers "ask the model to
change it"; this covers "I will change it myself", which is often faster and is
the only option when what you want is a specific wording rather than a
direction.

Two decisions worth stating, because they are the ones that make manual editing
safe rather than confusing:

**An edit is a refinement turn.** For Summarize and Explain it goes through the
same thread as a model refinement, with the instruction recorded as a manual
edit. The version history therefore stays complete and honest — you can see that
a human changed it, and restore the version before. Adding a parallel edit
history would have meant two sources of truth for "what does this say now".

**Refinement afterwards builds on the edit.** The next model instruction takes
the edited text as its current version, with the ORIGINAL DOCUMENT still the
ground truth for facts. So a user can rewrite a paragraph and then ask for it to
be expanded, and the model both respects the edit and stays grounded — which is
what the refine prompt already does, since it anchors on the source and treats
the current version as a starting point.

Full text is the exception: it is not refinable (there is no thread), so an edit
writes straight to the column. It stays the user's transcript of their own
document.
"""

from __future__ import annotations

import logging

from sqlalchemy.orm import Session

from app.crud import refinement as refinement_crud
from app.models.enums import OutputMode
from app.models.processed_content import ProcessedContent
from app.services.audio import narration_prefs

logger = logging.getLogger(__name__)

#: Recorded as the instruction on a manually edited turn. Read by the UI to
#: label the version, and by nothing else — the model never sees it, because a
#: manual edit is not an instruction to follow.
MANUAL_EDIT_INSTRUCTION = "(edited by hand)"


class ContentNotEditableError(ValueError):
    """The requested mode has nothing to edit yet."""


def edit_content(
    db: Session, pc: ProcessedContent, mode: OutputMode, text: str
) -> ProcessedContent:
    """Replace the text for ``mode`` with the user's version.

    Records an initial baseline if this is the first edit for ``mode`` and
    appends a ``MANUAL_EDIT_INSTRUCTION`` turn so Full text, Summary, and
    Explanation all share the same non-destructive version rollback trail.
    """
    cleaned = (text or "").strip()
    if not cleaned:
        raise ContentNotEditableError("The text cannot be empty.")

    if not (refinement_crud.live_output(pc, mode) or "").strip():
        if mode is OutputMode.FULL_TEXT:
            raise ContentNotEditableError("This document has no extracted text yet.")
        raise ContentNotEditableError("Generate this first, then you can edit it.")

    muted_before = (
        len(narration_prefs.muted_lines(pc)) + len(narration_prefs.muted_phrases(pc))
        if mode is OutputMode.FULL_TEXT
        else 0
    )

    refinement_crud.ensure_baseline(db, pc, mode)
    refinement_crud.add_turn(db, pc, mode, MANUAL_EDIT_INSTRUCTION, cleaned)
    db.refresh(pc)

    if mode is OutputMode.FULL_TEXT:
        try:
            from app.services import rag

            uf = getattr(pc, "uploaded_file", None)
            if uf is not None:
                rag.index_document(
                    db,
                    file_id=uf.id,
                    user_id=uf.user_id,
                    text=cleaned,
                    page_count=pc.page_count,
                    commit=True,
                )
        except Exception as exc:
            logger.warning("RAG reindex skipped on content edit for pc=%s: %s", pc.id, exc)

        muted_after = len(narration_prefs.muted_lines(pc)) + len(
            narration_prefs.muted_phrases(pc)
        )
        orphaned = max(0, muted_before - muted_after)
        if orphaned:
            logger.info(
                "Edit orphaned %d muted passage(s) on content %s", orphaned, pc.id
            )

    return pc
