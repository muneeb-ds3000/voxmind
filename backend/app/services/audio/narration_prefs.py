"""Read and write the narration decisions stored on a document.

One JSON column carries three different things, and the difference between them
is who decided and how long the decision lasts:

* ``skip`` and ``lines`` — what the automatic passes worked out. Tied to a hash
  of the text they were judged against, so editing the document throws them away
  and they are worked out again.
* ``muted`` — passages the reader chose not to hear. **Not** tied to the hash. A
  person who muted a paragraph did not change their mind because a different
  paragraph was edited, and silently un-muting it would be the software
  overruling them.

Kept in one module because that distinction is easy to lose at a call site, and
losing it means either recomputing a person's choices away or caching a stale
machine judgement forever.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import uuid
from datetime import datetime, timezone
from typing import Iterable

from app.models.enums import OutputMode
from app.models.processed_content import ProcessedContent
from app.services.extraction.typography import normalise

logger = logging.getLogger(__name__)

_INLINE_MD_RE = re.compile(r"(\*\*|__|~~|`)")


def _strip_inline_md(text: str) -> str:
    """Strip common inline Markdown delimiters so phrase matching spans bold/code runs."""
    return _INLINE_MD_RE.sub("", text).replace("*", "")


def _parse_utc(raw: str | datetime | None) -> datetime | None:
    if raw is None:
        return None
    if isinstance(raw, str):
        try:
            raw = datetime.fromisoformat(raw)
        except ValueError:
            return None
    if raw.tzinfo is None:
        return raw.replace(tzinfo=timezone.utc)
    return raw


def load_labels(pc: ProcessedContent | None) -> dict:
    """Safely parse ``pc.narration_labels`` JSON into a mutable dictionary."""
    if pc is None or not pc.narration_labels:
        return {}
    try:
        stored = json.loads(pc.narration_labels)
        return stored if isinstance(stored, dict) else {}
    except (ValueError, TypeError):
        logger.info("Unreadable narration decisions; starting from empty.")
        return {}


def save_labels(pc: ProcessedContent | None, data: dict) -> None:
    """Serialize ``data`` back onto ``pc.narration_labels``."""
    if pc is None:
        return
    pc.narration_labels = json.dumps(data)


def _load(pc: ProcessedContent) -> dict:
    return load_labels(pc)


def _save(pc: ProcessedContent, data: dict) -> None:
    save_labels(pc, data)


# --------------------------------------------------------------------------- #
# The reader's own choices
# --------------------------------------------------------------------------- #
def muted_lines(pc: ProcessedContent) -> set[str]:
    """Passages the reader asked not to hear, normalised for matching."""
    return {str(line) for line in _load(pc).get("muted", [])}


def prune_muted_lines(pc: ProcessedContent, text: str) -> int:
    """Drop muted line and phrase entries that no longer appear in ``text``.

    A mute is keyed on the passage it was applied to, so editing that passage
    orphans it: the key stops matching and the passage quietly starts being read
    aloud again. Line mutes and sub-sentence phrase mutes are checked
    independently so removing only a muted phrase (or editing a document that
    has only phrase mutes) still prunes and reports it cleanly.
    """
    current_lines = muted_lines(pc)
    curr_phrases = muted_phrases(pc)
    if not current_lines and not curr_phrases:
        return 0

    raw_text = text or ""
    present = {normalise(line) for line in raw_text.split("\n") if line.strip()}
    surviving_lines = current_lines & present

    norm_text = normalise(raw_text)
    norm_plain = normalise(_strip_inline_md(raw_text))
    surviving_phrases = {
        p for p in curr_phrases if p in norm_text or p in norm_plain
    }

    lines_dropped = len(current_lines) - len(surviving_lines)
    phrases_dropped = len(curr_phrases) - len(surviving_phrases)
    if lines_dropped == 0 and phrases_dropped == 0:
        return 0

    data = _load(pc)
    if current_lines:
        data["muted"] = sorted(surviving_lines)
    if curr_phrases:
        data["muted_phrases"] = sorted(surviving_phrases)

    _save(pc, data)
    return lines_dropped + phrases_dropped


def set_muted_lines(pc: ProcessedContent, lines: list[str]) -> set[str]:
    """Replace the muted set. Returns what is stored afterwards.

    A whole-set write rather than add/remove calls: the client always knows the
    complete set it is showing, and replacing it makes the operation idempotent
    — a retry after a dropped connection cannot mute something twice or leave
    the two out of step.
    """
    data = _load(pc)
    normalised = sorted({normalise(line) for line in lines if line and line.strip()})
    data["muted"] = normalised
    _save(pc, data)
    return set(normalised)


def muted_phrases(pc: ProcessedContent) -> set[str]:
    """Sub-sentence phrases the reader asked not to hear, normalised."""
    return {str(phrase) for phrase in _load(pc).get("muted_phrases", [])}


def set_muted_phrases(pc: ProcessedContent, phrases: list[str]) -> set[str]:
    """Replace the muted phrases set."""
    data = _load(pc)
    normalised = sorted({normalise(p) for p in phrases if p and p.strip()})
    data["muted_phrases"] = normalised
    _save(pc, data)
    return set(normalised)


def set_narration_mutes(
    pc: ProcessedContent, lines: list[str], phrases: list[str] | None = None
) -> tuple[set[str], set[str]]:
    """Replace both lines and phrases in a single transaction."""
    data = _load(pc)
    normalised_lines = sorted({normalise(l) for l in lines if l and l.strip()})
    data["muted"] = normalised_lines
    if phrases is not None:
        normalised_phrases = sorted({normalise(p) for p in phrases if p and p.strip()})
        data["muted_phrases"] = normalised_phrases
    else:
        normalised_phrases = sorted(data.get("muted_phrases", []))
    _save(pc, data)
    return set(normalised_lines), set(normalised_phrases)


# --------------------------------------------------------------------------- #
# What the automatic passes worked out
# --------------------------------------------------------------------------- #
def automatic(pc: ProcessedContent, digest: str) -> tuple[set[str], set[str]] | None:
    """Cached ``(section labels, reader-only lines)`` for this exact text.

    ``None`` when absent, stale, or written before line decisions existed — all
    of which mean "work it out again", which costs a model call and never a
    recording.
    """
    data = _load(pc)
    if data.get("hash") != digest or "lines" not in data:
        return None
    return (
        {str(label) for label in data.get("skip", [])},
        {str(line) for line in data.get("lines", [])},
    )


def remember_automatic(
    pc: ProcessedContent, digest: str, labels: set[str], lines: set[str]
) -> None:
    """Store the automatic decisions, leaving the reader's own choices alone."""
    data = _load(pc)
    data.update({"hash": digest, "skip": sorted(labels), "lines": sorted(lines)})
    _save(pc, data)


# --------------------------------------------------------------------------- #
# Freshness & staleness tracking after manual / AI edits
# --------------------------------------------------------------------------- #
def full_text_edited_at(pc: ProcessedContent | None) -> datetime | None:
    """When ``extracted_text`` was manually edited or restored, if ever."""
    if pc is None:
        return None
    return _parse_utc(_load(pc).get("full_text_edited_at"))


def mark_full_text_edited(
    pc: ProcessedContent, when: datetime | None = None
) -> datetime:
    """Stamp ``full_text_edited_at`` in ``narration_labels`` without altering DB schema."""
    stamp = when or datetime.now(timezone.utc)
    data = _load(pc)
    data["full_text_edited_at"] = stamp.isoformat()
    if "study_pack" in data and "study_pack_hash" not in data:
        data["study_pack_dirty"] = True
    _save(pc, data)
    return stamp


def mark_study_pack_dirty_if_unhashed(pc: ProcessedContent) -> None:
    """Flag legacy cached study packs (saved without a hash) as stale after edits."""
    data = _load(pc)
    if "study_pack" in data and "study_pack_hash" not in data:
        data["study_pack_dirty"] = True
        _save(pc, data)


def compute_study_pack_hash(pc: ProcessedContent) -> str:
    """Digest of the source text used to build flashcard & quiz Study Packs."""
    source = (pc.summary or pc.extracted_text or "").strip()
    return hashlib.sha256(source.encode("utf-8")).hexdigest()


def is_study_pack_stale(pc: ProcessedContent | None) -> bool:
    """True when a cached Study Pack predates edits to the summary or full text."""
    if pc is None:
        return False
    data = _load(pc)
    if "study_pack" not in data:
        return False
    if data.get("study_pack_dirty"):
        return True
    stored_hash = data.get("study_pack_hash")
    if not stored_hash:
        return False
    return stored_hash != compute_study_pack_hash(pc)


def compute_audio_source_hash(pc: ProcessedContent, mode: OutputMode) -> str:
    """Digest capturing the live text and (for full text) active mutes for a mode."""
    if mode is OutputMode.FULL_TEXT:
        base = (pc.extracted_text or "").strip()
        mutes = json.dumps(
            {"lines": sorted(muted_lines(pc)), "phrases": sorted(muted_phrases(pc))},
            sort_keys=True,
        )
        payload = f"{base}\n::mutes::{mutes}"
    elif mode is OutputMode.SUMMARIZE:
        payload = (pc.summary or "").strip()
    else:
        payload = (pc.explanation or "").strip()
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def record_audio_source_hash(pc: ProcessedContent, mode: OutputMode) -> None:
    """Record the exact text+mute digest that ``GeneratedAudio`` for ``mode`` speaks."""
    data = _load(pc)
    hashes = data.get("audio_hashes")
    if not isinstance(hashes, dict):
        hashes = {}
    hashes[mode.value] = compute_audio_source_hash(pc, mode)
    data["audio_hashes"] = hashes
    _save(pc, data)


def audio_stale_modes(
    pc: ProcessedContent | None, audio_rows: Iterable[object] | None
) -> list[OutputMode]:
    """Return output modes whose existing audio is out of sync with current text/mutes."""
    if pc is None or not audio_rows:
        return []
    data = _load(pc)
    hashes = data.get("audio_hashes")
    if not isinstance(hashes, dict):
        hashes = {}

    edited_ft = _parse_utc(data.get("full_text_edited_at"))
    sum_at = _parse_utc(pc.summary_generated_at)
    exp_at = _parse_utc(pc.explanation_generated_at)

    stale: list[OutputMode] = []
    for audio in audio_rows:
        mode = getattr(audio, "output_mode", None)
        if not isinstance(mode, OutputMode):
            continue
        recorded_hash = hashes.get(mode.value)
        if recorded_hash:
            if recorded_hash != compute_audio_source_hash(pc, mode):
                stale.append(mode)
            continue

        # Fallback for audio generated before hash tracking existed.
        audio_updated = _parse_utc(getattr(audio, "updated_at", None))
        if audio_updated is None:
            continue
        text_stamp = (
            edited_ft
            if mode is OutputMode.FULL_TEXT
            else sum_at
            if mode is OutputMode.SUMMARIZE
            else exp_at
        )
        if text_stamp is not None and audio_updated < text_stamp:
            stale.append(mode)

    return stale


def audio_timings(pc: ProcessedContent | None, mode_value: str) -> list[dict]:
    """Return saved read-along chunk timings for ``mode_value``."""
    if pc is None:
        return []
    data = _load(pc)
    by_mode = data.get("audio_timings")
    if not isinstance(by_mode, dict):
        return []
    entries = by_mode.get(mode_value)
    return list(entries) if isinstance(entries, list) else []


def set_audio_timings(
    pc: ProcessedContent, mode_value: str, timings: list[dict]
) -> None:
    """Persist read-along timings for one output mode in ``narration_labels``."""
    data = _load(pc)
    by_mode = data.get("audio_timings")
    if not isinstance(by_mode, dict):
        by_mode = {}
    by_mode[mode_value] = timings
    data["audio_timings"] = by_mode
    _save(pc, data)


_MAX_STUDY_NOTES = 200
_VALID_NOTE_COLORS = {"sunny", "blue", "mint", "coral"}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_study_notes(pc: ProcessedContent | None) -> list[dict]:
    """Return persisted inline highlights and study margin notes, oldest-first."""
    if pc is None:
        return []
    raw = _load(pc).get("study_notes")
    if not isinstance(raw, list):
        return []
    cleaned: list[dict] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        nid = str(item.get("id") or "").strip()
        mode = str(item.get("mode") or "full_text").strip()
        quote = str(item.get("quote") or "")
        note = str(item.get("note") or "")
        color = str(item.get("color") or "sunny")
        if color not in _VALID_NOTE_COLORS:
            color = "sunny"
        if not nid or (not quote.strip() and not note.strip()):
            continue
        created_at = str(item.get("created_at") or _now_iso())
        updated_at = str(item.get("updated_at") or created_at)
        block_line = item.get("block_line")
        cleaned.append(
            {
                "id": nid,
                "mode": mode,
                "quote": quote,
                "note": note,
                "color": color,
                "block_line": int(block_line) if isinstance(block_line, int) else None,
                "created_at": created_at,
                "updated_at": updated_at,
            }
        )
    return cleaned


def add_study_note(
    pc: ProcessedContent,
    *,
    mode: str,
    quote: str = "",
    note: str = "",
    color: str = "sunny",
    block_line: int | None = None,
) -> dict:
    """Append a highlight/study note to ``pc.narration_labels['study_notes']``."""
    data = _load(pc)
    notes = get_study_notes(pc)
    now = _now_iso()
    entry = {
        "id": uuid.uuid4().hex[:12],
        "mode": mode,
        "quote": quote.strip(),
        "note": note.strip(),
        "color": color if color in _VALID_NOTE_COLORS else "sunny",
        "block_line": block_line,
        "created_at": now,
        "updated_at": now,
    }
    notes.append(entry)
    if len(notes) > _MAX_STUDY_NOTES:
        notes = notes[-_MAX_STUDY_NOTES:]
    data["study_notes"] = notes
    _save(pc, data)
    return entry


def update_study_note(
    pc: ProcessedContent,
    note_id: str,
    *,
    note: str | None = None,
    color: str | None = None,
) -> dict | None:
    """Update a study note's text and/or color; returns ``None`` if not found."""
    data = _load(pc)
    notes = get_study_notes(pc)
    updated_item: dict | None = None
    for item in notes:
        if item["id"] == note_id:
            if note is not None:
                stripped = note.strip()
                if not item["quote"].strip() and not stripped:
                    raise ValueError("A note without a highlighted quote cannot be empty.")
                item["note"] = stripped
            if color is not None and color in _VALID_NOTE_COLORS:
                item["color"] = color
            item["updated_at"] = _now_iso()
            updated_item = item
            break
    if updated_item is None:
        return None
    data["study_notes"] = notes
    _save(pc, data)
    return updated_item


def delete_study_note(pc: ProcessedContent, note_id: str) -> bool:
    """Delete a study note by ID; returns True when removed."""
    data = _load(pc)
    notes = get_study_notes(pc)
    filtered = [item for item in notes if item["id"] != note_id]
    if len(filtered) == len(notes):
        return False
    data["study_notes"] = filtered
    _save(pc, data)
    return True
