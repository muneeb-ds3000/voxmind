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

    Raises ``ContentNotEditableError`` when the mode has no content yet — there
    is nothing to edit, and creating content this way would bypass the pipeline
    that decides what a summary is.
    """
    cleaned = (text or "").strip()
    if not cleaned:
        raise ContentNotEditableError("The text cannot be empty.")

    if mode is OutputMode.FULL_TEXT:
        if not (pc.extracted_text or "").strip():
            raise ContentNotEditableError("This document has no extracted text yet.")
        pc.extracted_text = cleaned
        # A muted passage is keyed on the line it was applied to. Editing that
        # line orphans the key, and the passage silently starts being read aloud
        # again — nothing broken, nothing said. Pruning here makes it something
        # the endpoint can report instead of a surprise during playback.
        orphaned = narration_prefs.prune_muted_lines(pc, cleaned)
        if orphaned:
            logger.info("Edit orphaned %d muted passage(s) on content %s", orphaned, pc.id)
        db.add(pc)
        db.commit()
        db.refresh(pc)
        return pc

    if refinement_crud.live_output(pc, mode) is None:
        raise ContentNotEditableError("Generate this first, then you can edit it.")

    # Record where the thread started before overwriting it, so the pre-edit
    # version is restorable even if this is the first change ever made.
    refinement_crud.ensure_baseline(db, pc, mode)
    refinement_crud.add_turn(db, pc, mode, MANUAL_EDIT_INSTRUCTION, cleaned)
    db.refresh(pc)
    return pc
