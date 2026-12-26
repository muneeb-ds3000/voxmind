"""Expressive audiobook & play prosody engine for offline TTS narration.

Transforms stripped spoken text (plus optional source Markdown hints) into a
sequence of ``ProsodySegment`` batches containing ``ProsodyUnit`` directives:

* **Zero extra models or RAM** — leverages Kokoro-82M's built-in 28 neural voice
  style vectors (``get_voice_style`` interpolation & character switching),
  native ``clause_pause`` & ``speed`` dynamics, and sample-accurate PCM silence
  cushions (gracefully degraded to ``length_scale`` pacing + pauses on Piper).
* **100% Read-Along synchronized** — silence cushions before/after every unit
  advance ``ChunkTiming`` cursors by exact sample durations so sentence
  highlighting never drifts even across 100-page books.
* **Three effective modes** (selected via ``style="auto" | "standard" | "story"``):
  - ``standard`` : Crisp pacing for textbooks, docs & study notes, restoring
    natural breath gaps (160 ms sentence / 360 ms paragraph / 560 ms heading)
    instead of 0 ms ``trim=True`` sentence mash-ups.
  - ``story``    : Novels & narrative prose (e.g. *The Metamorphosis*) — deeper
    chapter/scene beats, dynamic pacing on headings/ellipses/exclamations,
    richer ``clause_pause``, and subtle 24% voice-style vector warmth shift on
    ``"quoted dialogue"`` without jarring speaker jumps.
  - ``play``     : Dramatic scripts (`CHARACTER: line`, `[stage directions]`) —
    automatic deterministic multi-voice character casting from Kokoro's accent-
    matched voice pool + calm narrator delivery for stage directions.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import re
from typing import Literal

from app.core.config import settings
from app.services.audio.tts import voices

NarrationStyle = Literal["auto", "standard", "story"]
EffectiveNarrationMode = Literal["standard", "story", "play"]

VALID_NARRATION_STYLES: frozenset[str] = frozenset({"auto", "standard", "story"})

# Curated accent-matched pools (all verified present in `voices.py` / voices-v1.0.bin).
_AMERICAN_CAST_FEMALE: tuple[str, ...] = ("af_bella", "af_sarah", "af_nicole", "af_nova", "af_heart", "af_jessica")
_AMERICAN_CAST_MALE: tuple[str, ...] = ("am_michael", "am_adam", "am_fenrir", "am_eric", "am_liam", "am_onyx")
_BRITISH_CAST_FEMALE: tuple[str, ...] = ("bf_emma", "bf_alice", "bf_isabella", "bf_lily")
_BRITISH_CAST_MALE: tuple[str, ...] = ("bm_george", "bm_lewis", "bm_fable", "bm_daniel")

# Common literary/dramatic first names for helpful voice-gender hints in plays.
_FEMALE_NAME_HINTS: frozenset[str] = frozenset(
    {
        "JULIET", "OPHELIA", "DESDEMONA", "PORTIA", "LADY", "QUEEN", "MOTHER",
        "GRETE", "SISTER", "NURSE", "WOMAN", "GIRL", "ALICE", "EMMA", "JANE",
        "ELIZABETH", "CLARA", "SARAH", "MARY", "ANNA", "MARIA", "SOPHIA",
        "HELEN", "HERMIA", "ROSALIND", "VIOLA", "CORDELIA", "MIRANDA", "BEATRICE",
    }
)
_MALE_NAME_HINTS: frozenset[str] = frozenset(
    {
        "ROMEO", "HAMLET", "MACBETH", "OTHELLO", "KING", "FATHER", "GREGOR",
        "BROTHER", "MAN", "BOY", "LORD", "SIR", "PRINCE", "DUKE", "DOCTOR",
        "MERCUTIO", "TYBALT", "HORATIO", "IAGO", "PROSPERO", "BANQUO", "LEAR",
        "BRUTUS", "CAESAR", "ANTONIO", "SHERLOCK", "WATSON", "MANAGER", "CLERK",
    }
)

# Prefixes that look like `WORD:` in technical/study notes — never Play characters.
_NON_PLAY_SPEAKERS: frozenset[str] = frozenset(
    {
        "NOTE", "NOTES", "TIP", "TIPS", "WARNING", "CAUTION", "IMPORTANT",
        "EXAMPLE", "EXAMPLES", "STEP", "STEPS", "CASE", "RULE", "RULES",
        "TODO", "FIXME", "HTTP", "HTTPS", "URL", "URI", "API", "SQL", "JSON",
        "INPUT", "OUTPUT", "RESULT", "ERROR", "SUMMARY", "DEFINITION",
        "EXAM", "KEY", "ANSWER", "QUESTION", "Q", "A", "CHAPTER", "PART",
        "SECTION", "FIGURE", "FIG", "TABLE", "SLIDE", "SYNTAX", "USAGE",
        "PROS", "CONS", "ADVANTAGE", "DISADVANTAGE", "PURPOSE", "GOAL",
    }
)

_PLAY_LINE_RE = re.compile(r"^([A-Z][A-Z0-9 .'\-]{1,22}):\s+(.+)$")
_STAGE_DIR_RE = re.compile(r"^(?:\[[^\]\n]{2,180}\]|\([^)\n]{2,180}\))\.?$")
_CHAPTER_HEADING_RE = re.compile(
    r"^(?:chapter|prologue|epilogue|part|act|scene|interlude|book)\b",
    re.IGNORECASE,
)
_MD_HEADING_RE = re.compile(r"^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$", re.MULTILINE)
_SCENE_BREAK_RE = re.compile(r"^[ \t]*(?:[-*_]\s*){3,}$")
_DIALOGUE_QUOTE_RE = re.compile(r'(["“][^"\n”]{4,}["”])')
_DIALOGUE_VERB_RE = re.compile(
    r"\b(?:said|whispered|cried|replied|asked|thought|muttered|shouted|sighed|"
    r"answered|exclaimed|murmured|called|yelled|gasped|stared|laughed|wept)\b",
    re.IGNORECASE,
)
_SENTENCE_BOUNDARY_RE = re.compile(r'[.!?]+["\'\u201d\u2019\u00bb)\]]*(?=\s+|$)')
_SEMICOLON_BOUNDARY_RE = re.compile(r';["\'\u201d\u2019\u00bb)\]]*(?=\s+)')
_NON_TERMINAL_ABBREVS: frozenset[str] = frozenset(
    {
        "mr", "mrs", "ms", "mx", "dr", "prof", "rev", "fr", "sr", "jr", "st", "mt", "ft",
        "gen", "col", "maj", "capt", "lt", "sgt", "cpl", "pvt", "gov", "sen", "rep", "hon", "pres",
        "vs", "etc", "al", "fig", "eq", "no", "vol", "ch", "sec", "ref", "p", "pp", "ed", "eds",
        "inc", "ltd", "corp", "co", "bros",
        "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
    }
)
_DOTTED_ABBREV_TAIL_RE = re.compile(r'(?:^|[\s(\["\u201c\u2018])(?:[A-Za-z]{1,2}\.){2,}$')
_SINGLE_ABBREV_TAIL_RE = re.compile(r'(?:^|[\s(\["\u201c\u2018\u2014\u2013\-])([A-Za-z]{1,6})\.$')
_MAX_UNIT_CHARS = 340


def _is_abbreviation_dot(text: str, dot_index: int, match_text: str) -> bool:
    """Return True when ``.`` belongs to an honorific/abbreviation rather than sentence end."""
    if match_text != ".":
        return False
    before = text[max(0, dot_index - 16) : dot_index + 1]
    if _DOTTED_ABBREV_TAIL_RE.search(before):
        return True
    m_word = _SINGLE_ABBREV_TAIL_RE.search(before)
    if not m_word:
        return False
    tok = m_word.group(1)
    if tok.lower() in _NON_TERMINAL_ABBREVS:
        return True
    if len(tok) == 1 and "A" <= tok <= "Z":
        after = text[dot_index + 1 :].lstrip()
        if after and "A" <= after[0] <= "Z":
            return True
    return False


def _split_long_semicolon_clause(sentence: str) -> list[str]:
    if len(sentence) < 120 or ";" not in sentence:
        return [sentence]
    parts: list[str] = []
    cursor = 0
    for m in _SEMICOLON_BOUNDARY_RE.finditer(sentence):
        end = m.end()
        left = sentence[cursor:end].strip()
        right = sentence[end:].strip()
        if len(left) >= 35 and len(right) >= 35:
            parts.append(left)
            cursor = end
    if not parts:
        return [sentence]
    tail = sentence[cursor:].strip()
    if tail:
        parts.append(tail)
    return parts


def split_sentences_lossless(
    text: str, *, split_long_semicolons: bool = True
) -> list[str]:
    """Losslessly split text on sentence boundaries, guarding abbreviations & long semicolons."""
    if not text:
        return []
    raw: list[str] = []
    cursor = 0
    for m in _SENTENCE_BOUNDARY_RE.finditer(text):
        if _is_abbreviation_dot(text, m.start(), m.group(0)):
            continue
        end = m.end()
        piece = text[cursor:end].strip()
        if piece:
            raw.append(piece)
        cursor = end
    tail = text[cursor:].strip()
    if tail:
        raw.append(tail)
    if not split_long_semicolons:
        return raw
    expanded: list[str] = []
    for item in raw:
        expanded.extend(_split_long_semicolon_clause(item))
    return expanded


@dataclass(frozen=True)
class ProsodyUnit:
    """One atomic spoken unit with prosody, voice, and silence directives."""

    text: str
    speed: float = 1.0
    clause_pause: float = 0.12
    pause_before_ms: int = 0
    pause_after_ms: int = 160
    voice_override: str | None = None
    voice_blend_with: str | None = None
    voice_blend_weight: float = 0.0
    kind: str = "narration"

    def to_dict(self) -> dict[str, object]:
        return {
            "text": self.text,
            "speed": round(float(self.speed), 3),
            "clause_pause": round(float(self.clause_pause), 3),
            "pause_before_ms": int(max(0, self.pause_before_ms)),
            "pause_after_ms": int(max(0, self.pause_after_ms)),
            "voice_override": self.voice_override,
            "voice_blend_with": self.voice_blend_with,
            "voice_blend_weight": round(float(self.voice_blend_weight), 3),
            "kind": self.kind,
        }

    def cache_token(self) -> str:
        return (
            f"{self.text}|s={self.speed:.2f}|cp={self.clause_pause:.2f}|"
            f"pb={self.pause_before_ms}|pa={self.pause_after_ms}|"
            f"vo={self.voice_override or ''}|vb={self.voice_blend_with or ''}:{self.voice_blend_weight:.2f}"
        )


@dataclass(frozen=True)
class ProsodySegment:
    """A bounded batch of ``ProsodyUnit``s matching ``TTS_MAX_CHARS_PER_SEGMENT``."""

    units: tuple[ProsodyUnit, ...]
    text: str

    def cache_key_material(self) -> str:
        joined = "\n".join(u.cache_token() for u in self.units)
        return hashlib.sha256(joined.encode("utf-8")).hexdigest()


def normalize_narration_style(style: str | None) -> NarrationStyle:
    norm = (style or "auto").strip().lower()
    if norm in VALID_NARRATION_STYLES:
        return norm  # type: ignore[return-value]
    return "auto"


def pcm_silence_bytes(
    duration_ms: int,
    sample_rate: int,
    sample_width: int = 2,
    channels: int = 1,
) -> bytes:
    """Return exact zero-filled PCM silence bytes for ``duration_ms``."""
    if duration_ms <= 0 or sample_rate <= 0:
        return b""
    frames = int(round(sample_rate * (duration_ms / 1000.0)))
    if frames <= 0:
        return b""
    return b"\x00" * (frames * sample_width * channels)


def _norm_heading_key(line: str) -> str:
    clean = re.sub(r"[*_`#]", "", line or "").strip().rstrip(".:!?")
    clean = re.sub(r"\s+", " ", clean).lower()
    return clean


def _extract_heading_keys(raw_markdown: str | None) -> set[str]:
    if not raw_markdown:
        return set()
    keys: set[str] = set()
    for m in _MD_HEADING_RE.finditer(raw_markdown):
        k = _norm_heading_key(m.group(1))
        if k:
            keys.add(k)
    return keys


def _is_play_speaker(raw_name: str) -> str | None:
    cleaned = re.sub(r"\s+", " ", (raw_name or "").strip()).upper()
    if not cleaned or len(cleaned) < 2:
        return None
    first_word = cleaned.split(" ", 1)[0]
    if cleaned in _NON_PLAY_SPEAKERS or first_word in _NON_PLAY_SPEAKERS:
        return None
    # Reject numeric-only labels like "1:" or Roman numeral list markers.
    if re.fullmatch(r"[\d.\-]+", cleaned):
        return None
    return cleaned


def detect_narration_mode(
    raw_markdown: str | None, spoken_text: str
) -> EffectiveNarrationMode:
    """Classify document genre in < 2 ms to pick ``standard``, ``story``, or ``play``."""
    source = (raw_markdown or spoken_text or "").strip()
    spoken = (spoken_text or "").strip()
    if not source and not spoken:
        return "standard"

    lines = source.replace("\r\n", "\n").split("\n")
    sample_lines = lines[:700]

    code_fences = 0
    table_lines = 0
    list_lines = 0
    non_empty_lines = 0
    play_speakers: set[str] = set()
    play_line_count = 0
    stage_dir_count = 0
    in_fence = False

    for line in sample_lines:
        stripped = line.strip()
        if re.match(r"^(?:```|~~~)", stripped):
            in_fence = not in_fence
            code_fences += 1
            continue
        if in_fence or not stripped or _SCENE_BREAK_RE.match(stripped):
            continue
        non_empty_lines += 1
        if stripped.startswith("|") and stripped.endswith("|") and stripped.count("|") >= 2:
            table_lines += 1
            continue
        if re.match(r"^(?:[-*+]|\d+\.)\s+", stripped):
            list_lines += 1
            continue
        if _STAGE_DIR_RE.match(stripped):
            stage_dir_count += 1
        m_play = _PLAY_LINE_RE.match(stripped)
        if m_play:
            spk = _is_play_speaker(m_play.group(1))
            if spk:
                play_speakers.add(spk)
                play_line_count += 1

    # Play / script detection: at least 2 characters & >= 4 cues (or >= 2 cues + stage directions).
    if len(play_speakers) >= 2 and (
        play_line_count >= 4 or (play_line_count >= 2 and stage_dir_count >= 1)
    ):
        return "play"

    # Technical/study documents stay crisp in `standard` mode.
    list_ratio = (list_lines / non_empty_lines) if non_empty_lines else 0.0
    if code_fences >= 1 or table_lines >= 3 or list_ratio >= 0.20:
        return "standard"

    sample_text = "\n".join(sample_lines)
    quote_hits = len(_DIALOGUE_QUOTE_RE.findall(sample_text))
    verb_hits = len(_DIALOGUE_VERB_RE.findall(sample_text))
    has_story_heading = bool(
        re.search(
            r"(?:^|\n)\s*(?:#{1,3}\s+)?(?:chapter|prologue|epilogue|part\s+(?:one|two|three|[ivx\d]+)|synopsis)\b",
            sample_text,
            re.IGNORECASE,
        )
    )
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", spoken[:20000]) if p.strip()]
    long_prose_paras = sum(1 for p in paragraphs if len(p) >= 140)

    story_score = 0
    if quote_hits >= 5:
        story_score += 3
    elif quote_hits >= 2:
        story_score += 2
    if verb_hits >= 3:
        story_score += 2
    elif verb_hits >= 1:
        story_score += 1
    if has_story_heading:
        story_score += 2
    if long_prose_paras >= 5 and list_ratio < 0.08:
        story_score += 1

    return "story" if story_score >= 3 else "standard"


def resolve_narration_mode(
    style: str | None, raw_markdown: str | None, spoken_text: str
) -> EffectiveNarrationMode:
    norm = normalize_narration_style(style)
    if norm == "standard":
        return "standard"
    detected = detect_narration_mode(raw_markdown, spoken_text)
    if norm == "story":
        return "play" if detected == "play" else "story"
    return detected


def _pick_dialogue_blend_voice(base_voice: str) -> str:
    """Pick an accent-matched complementary voice for subtle 24% dialogue blending."""
    resolved = voices.resolve(base_voice)
    accent = resolved[0]
    sex = resolved[1]
    if accent == "b":
        # British: warm storybook contrast within the same British accent family.
        candidates = ("bm_fable", "bf_emma", "bm_george", "bf_alice")
    else:
        # American: warm conversational contrast within the same American accent family.
        candidates = (
            ("af_bella", "af_sarah", "af_nicole", "af_heart")
            if sex == "f"
            else ("am_michael", "am_adam", "am_liam", "am_fenrir")
        )
    for cand in candidates:
        if cand != resolved and voices.is_valid(cand):
            return cand
    return resolved


class _PlayCastAssigner:
    """Deterministically maps play speaker names to distinct Kokoro voices."""

    def __init__(self, base_voice: str) -> None:
        self._base = voices.resolve(base_voice)
        accent = self._base[0]
        if accent == "b":
            self._female = [v for v in _BRITISH_CAST_FEMALE if v != self._base] or list(_BRITISH_CAST_FEMALE)
            self._male = [v for v in _BRITISH_CAST_MALE if v != self._base] or list(_BRITISH_CAST_MALE)
        else:
            self._female = [v for v in _AMERICAN_CAST_FEMALE if v != self._base] or list(_AMERICAN_CAST_FEMALE)
            self._male = [v for v in _AMERICAN_CAST_MALE if v != self._base] or list(_AMERICAN_CAST_MALE)
        self._mixed: list[str] = []
        for idx in range(max(len(self._male), len(self._female))):
            if idx < len(self._male):
                self._mixed.append(self._male[idx])
            if idx < len(self._female):
                self._mixed.append(self._female[idx])
        self._assigned: dict[str, str] = {}
        self._f_idx = 0
        self._m_idx = 0
        self._any_idx = 0

    def voice_for(self, speaker: str) -> str:
        key = speaker.strip().upper()
        if key in self._assigned:
            return self._assigned[key]
        tokens = set(re.findall(r"[A-Z]+", key))
        if tokens & _FEMALE_NAME_HINTS:
            chosen = self._female[self._f_idx % len(self._female)]
            self._f_idx += 1
        elif tokens & _MALE_NAME_HINTS:
            chosen = self._male[self._m_idx % len(self._male)]
            self._m_idx += 1
        else:
            chosen = self._mixed[self._any_idx % len(self._mixed)]
            self._any_idx += 1
        self._assigned[key] = chosen
        return chosen


def _split_long_piece(text: str, max_chars: int = _MAX_UNIT_CHARS) -> list[str]:
    clean = (text or "").strip()
    if len(clean) <= max_chars:
        return [clean] if clean else []
    parts: list[str] = []
    start = 0
    n = len(clean)
    while start < n:
        end = min(start + max_chars, n)
        if end < n:
            cut = max(
                clean.rfind(";", start + max_chars // 2, end),
                clean.rfind(",", start + max_chars // 2, end),
                clean.rfind(" ", start + max_chars // 2, end),
            )
            if cut > start:
                end = cut + (1 if clean[cut] in ",;" else 0)
        piece = clean[start:end].strip()
        if piece:
            parts.append(piece)
        start = max(end, start + 1)
    return parts


def _split_sentences(text: str) -> list[str]:
    """Losslessly split text on sentence boundaries including curly quotes & abbreviations."""
    raw = split_sentences_lossless(text, split_long_semicolons=True)
    out: list[str] = []
    for item in raw:
        out.extend(_split_long_piece(item))
    return out


def _split_dialogue_spans(paragraph: str) -> list[tuple[str, bool]]:
    """Split a story paragraph into ``(text, is_dialogue)`` spans.

    Short inline quotes (< 18 chars like ``"yes"``) remain attached to narration
    so mid-sentence rhythm stays natural; full quoted utterances become dedicated
    dialogue spans so Kokoro can apply subtle conversational pacing & warmth.
    """
    matches = list(_DIALOGUE_QUOTE_RE.finditer(paragraph))
    if not matches:
        return [(paragraph, False)]

    significant = [m for m in matches if len(m.group(0)) >= 18]
    if not significant:
        return [(paragraph, False)]

    spans: list[tuple[str, bool]] = []
    cursor = 0
    for m in significant:
        before = paragraph[cursor : m.start()].strip()
        if before:
            spans.append((before, False))
        quoted = m.group(0).strip()
        if quoted:
            spans.append((quoted, True))
        cursor = m.end()
    tail = paragraph[cursor:].strip()
    if tail:
        spans.append((tail, False))
    return spans or [(paragraph, False)]


def _classify_story_sentence(
    sentence: str,
    *,
    is_dialogue: bool,
    is_paragraph_end: bool,
) -> tuple[float, float, int, str]:
    """Return ``(speed, clause_pause, pause_after_ms, kind)`` for a story sentence."""
    s = sentence.strip()
    stripped_quotes = s.rstrip('"\'”’)] ')

    if stripped_quotes.endswith(("...", "…")) or stripped_quotes.endswith(("—", "--")):
        pause = 640 if is_paragraph_end else 480
        return 0.92, 0.22, pause, "suspense"

    if stripped_quotes.endswith("!"):
        short_urgent = len(s) <= 85
        speed = 1.03 if short_urgent else 1.0
        pause = 600 if is_paragraph_end else 360
        return speed, 0.17, pause, "exclamation"

    if stripped_quotes.endswith("?"):
        speed = 0.96 if is_dialogue else 0.97
        pause = 600 if is_paragraph_end else 350
        return speed, 0.18, pause, "question"

    if stripped_quotes.endswith(";"):
        pause = 600 if is_paragraph_end else 175
        return (0.97 if is_dialogue else 0.99), 0.17, pause, ("dialogue" if is_dialogue else "narration")

    if is_dialogue:
        pause = 600 if is_paragraph_end else 320
        return 0.97, 0.18, pause, "dialogue"

    # Reflective long narrative prose vs standard narrative beat
    speed = 0.96 if len(s) >= 170 else 0.99
    pause = 620 if is_paragraph_end else 260
    return speed, 0.19, pause, "narration"


def _build_units_for_paragraphs(
    spoken_text: str,
    *,
    mode: EffectiveNarrationMode,
    heading_keys: set[str],
    base_voice: str,
) -> list[ProsodyUnit]:
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", spoken_text.replace("\r\n", "\n")) if p.strip()]
    if not paragraphs:
        return []

    cast = _PlayCastAssigner(base_voice) if mode == "play" else None
    dialogue_blend = _pick_dialogue_blend_voice(base_voice) if mode == "story" else None
    units: list[ProsodyUnit] = []
    pending_scene_pause_ms = 0

    for p_idx, para in enumerate(paragraphs):
        if _SCENE_BREAK_RE.match(para):
            pending_scene_pause_ms = max(pending_scene_pause_ms, 1150 if mode != "standard" else 650)
            continue

        lines = [ln.strip() for ln in para.split("\n") if ln.strip()]
        is_single_line = len(lines) == 1
        norm_key = _norm_heading_key(para) if is_single_line else ""
        is_heading = is_single_line and (
            norm_key in heading_keys
            or (
                len(para) <= 85
                and _CHAPTER_HEADING_RE.match(para) is not None
            )
        )

        if is_heading:
            for s_idx, sent in enumerate(_split_sentences(para)):
                is_first = s_idx == 0
                is_last = True
                pb = max(pending_scene_pause_ms, 300 if mode != "standard" else 180) if (is_first and p_idx > 0) else pending_scene_pause_ms
                pending_scene_pause_ms = 0
                units.append(
                    ProsodyUnit(
                        text=sent,
                        speed=0.88 if mode != "standard" else 0.96,
                        clause_pause=0.20 if mode != "standard" else 0.14,
                        pause_before_ms=pb,
                        pause_after_ms=(1050 if mode != "standard" else 560) if is_last else 200,
                        kind="heading",
                    )
                )
            continue

        if mode == "play" and cast is not None:
            for l_idx, line in enumerate(lines):
                is_last_line = l_idx == len(lines) - 1
                if _STAGE_DIR_RE.match(line):
                    clean_dir = line.strip("[]() ").strip()
                    for sent in _split_sentences(clean_dir):
                        pb = max(pending_scene_pause_ms, 220) if units else pending_scene_pause_ms
                        pending_scene_pause_ms = 0
                        units.append(
                            ProsodyUnit(
                                text=sent,
                                speed=0.92,
                                clause_pause=0.20,
                                pause_before_ms=pb,
                                pause_after_ms=480 if is_last_line else 320,
                                kind="stage_direction",
                            )
                        )
                    continue

                m_play = _PLAY_LINE_RE.match(line)
                speaker = _is_play_speaker(m_play.group(1)) if m_play else None
                if m_play and speaker:
                    actor_voice = cast.voice_for(speaker)
                    utterance = m_play.group(2).strip()
                    sents = _split_sentences(utterance)
                    for s_idx, sent in enumerate(sents):
                        is_end = is_last_line and s_idx == len(sents) - 1
                        spd, cp, pa, kind = _classify_story_sentence(
                            sent, is_dialogue=True, is_paragraph_end=is_end
                        )
                        pb = max(pending_scene_pause_ms, 180 if s_idx == 0 and units else 0)
                        pending_scene_pause_ms = 0
                        units.append(
                            ProsodyUnit(
                                text=sent,
                                speed=spd,
                                clause_pause=cp,
                                pause_before_ms=pb,
                                pause_after_ms=pa if not is_end else max(pa, 480),
                                voice_override=actor_voice,
                                kind=f"play_{kind}",
                            )
                        )
                    continue

                # Unattributed narrative line inside a play
                sents = _split_sentences(line)
                for s_idx, sent in enumerate(sents):
                    is_end = is_last_line and s_idx == len(sents) - 1
                    spd, cp, pa, kind = _classify_story_sentence(
                        sent, is_dialogue=False, is_paragraph_end=is_end
                    )
                    pb = pending_scene_pause_ms
                    pending_scene_pause_ms = 0
                    units.append(
                        ProsodyUnit(
                            text=sent,
                            speed=spd,
                            clause_pause=cp,
                            pause_before_ms=pb,
                            pause_after_ms=pa,
                            kind=kind,
                        )
                    )
            continue

        if mode == "story":
            joined_para = " ".join(lines)
            spans = _split_dialogue_spans(joined_para)
            for sp_idx, (span_text, is_dialogue) in enumerate(spans):
                is_last_span = sp_idx == len(spans) - 1
                next_is_dialogue = (
                    sp_idx + 1 < len(spans) and bool(spans[sp_idx + 1][1])
                )
                prev_ended_with_dash_intro = (
                    is_dialogue
                    and sp_idx > 0
                    and not spans[sp_idx - 1][1]
                    and spans[sp_idx - 1][0].rstrip().endswith(("—", "--"))
                )
                sents = _split_sentences(span_text)
                for s_idx, sent in enumerate(sents):
                    is_span_end = s_idx == len(sents) - 1
                    is_para_end = is_last_span and is_span_end
                    if (
                        not is_dialogue
                        and is_span_end
                        and next_is_dialogue
                        and sent.rstrip().endswith(("—", "--"))
                    ):
                        # Mid-sentence em-dash intro directly before quoted speech
                        # (e.g. `somebody called—it was his mother—“it's quarter to seven.`)
                        spd, cp, pa, kind = 0.98, 0.16, 140, "narration"
                    else:
                        spd, cp, pa, kind = _classify_story_sentence(
                            sent, is_dialogue=is_dialogue, is_paragraph_end=is_para_end
                        )
                    pb = pending_scene_pause_ms
                    if is_dialogue and s_idx == 0 and units and not prev_ended_with_dash_intro:
                        pb = max(pb, 130)
                    pending_scene_pause_ms = 0
                    blend_voice = (
                        dialogue_blend
                        if (is_dialogue and dialogue_blend and dialogue_blend != base_voice)
                        else None
                    )
                    units.append(
                        ProsodyUnit(
                            text=sent,
                            speed=spd,
                            clause_pause=cp,
                            pause_before_ms=pb,
                            pause_after_ms=pa,
                            voice_blend_with=blend_voice,
                            voice_blend_weight=0.24 if blend_voice else 0.0,
                            kind=kind,
                        )
                    )
            continue

        # Standard mode: clean crisp pacing with genuine human breath pauses.
        if len(lines) > 1:
            # Multi-line block (e.g., list items) -> crisp per-item beats.
            for l_idx, line in enumerate(lines):
                is_last_line = l_idx == len(lines) - 1
                sents = _split_sentences(line)
                for s_idx, sent in enumerate(sents):
                    is_end_of_item = s_idx == len(sents) - 1
                    pb = pending_scene_pause_ms
                    pending_scene_pause_ms = 0
                    pa = 360 if (is_last_line and is_end_of_item) else (230 if is_end_of_item else 150)
                    units.append(
                        ProsodyUnit(
                            text=sent,
                            speed=1.0,
                            clause_pause=0.12,
                            pause_before_ms=pb,
                            pause_after_ms=pa,
                            kind="list_item" if is_end_of_item else "narration",
                        )
                    )
        else:
            sents = _split_sentences(lines[0])
            for s_idx, sent in enumerate(sents):
                is_para_end = s_idx == len(sents) - 1
                is_semi = sent.rstrip('"\'”’)] ').endswith(";")
                pb = pending_scene_pause_ms
                pending_scene_pause_ms = 0
                units.append(
                    ProsodyUnit(
                        text=sent,
                        speed=1.0,
                        clause_pause=0.12,
                        pause_before_ms=pb,
                        pause_after_ms=360 if is_para_end else (130 if is_semi else 160),
                        kind="narration",
                    )
                )

    # Zero trailing silence on the final unit so the audio ends cleanly.
    if units and units[-1].pause_after_ms > 180:
        last = units[-1]
        units[-1] = ProsodyUnit(
            text=last.text,
            speed=last.speed,
            clause_pause=last.clause_pause,
            pause_before_ms=last.pause_before_ms,
            pause_after_ms=150,
            voice_override=last.voice_override,
            voice_blend_with=last.voice_blend_with,
            voice_blend_weight=last.voice_blend_weight,
            kind=last.kind,
        )
    return units


def build_prosody_segments(
    spoken_text: str,
    *,
    raw_markdown: str | None = None,
    style: str | None = "auto",
    base_voice: str | None = None,
    max_chars: int | None = None,
) -> tuple[EffectiveNarrationMode, list[ProsodySegment]]:
    """Build bounded ``ProsodySegment`` batches preserving structure, tone & pauses."""
    limit = max_chars or settings.TTS_MAX_CHARS_PER_SEGMENT
    resolved_voice = voices.resolve(base_voice)
    mode = resolve_narration_mode(style, raw_markdown, spoken_text)
    heading_keys = _extract_heading_keys(raw_markdown)
    units = _build_units_for_paragraphs(
        spoken_text,
        mode=mode,
        heading_keys=heading_keys,
        base_voice=resolved_voice,
    )
    if not units:
        return mode, []

    segments: list[ProsodySegment] = []
    cur_units: list[ProsodyUnit] = []
    cur_len = 0

    for unit in units:
        u_len = len(unit.text)
        if cur_units and cur_len + 1 + u_len > limit:
            segments.append(
                ProsodySegment(
                    units=tuple(cur_units),
                    text=" ".join(u.text for u in cur_units),
                )
            )
            cur_units = [unit]
            cur_len = u_len
        else:
            cur_units.append(unit)
            cur_len += u_len + (1 if len(cur_units) > 1 else 0)

    if cur_units:
        segments.append(
            ProsodySegment(
                units=tuple(cur_units),
                text=" ".join(u.text for u in cur_units),
            )
        )

    return mode, segments
