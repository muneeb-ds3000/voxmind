"""The selectable Kokoro voices — one source of truth.

Kokoro ships every voice inside the model snapshot already downloaded at setup,
so offering a choice costs nothing: no extra download, no extra dependency, and
no change to the offline guarantee.

Only a curated subset is exposed. The snapshot carries 28 English voices (plus
non-English ones outside the v1 language scope, §12.7), and presenting all of
them would be a worse experience than presenting a few good ones. The shortlist
covers the axis people actually care about — a male and a female option, in each
of the two English accents.

Naming is Kokoro's own convention, and it encodes what the pipeline needs:
first letter is the language ('a' American, 'b' British), second is the sex
('f'/'m'). ``lang_code_for`` reads the first letter back out, which is why a
British voice cannot be paired with an American pipeline by accident.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Voice:
    """A selectable voice, as offered to the user."""

    id: str
    label: str
    sex: str      # "female" | "male"
    accent: str   # "American" | "British"


# Every English voice in the snapshot. Non-English ones are omitted because the
# rest of the pipeline is English-only by design (§12.7) — offering a Japanese
# voice to read an English document would just sound broken.
_ENGLISH_VOICE_IDS: tuple[str, ...] = (
    # American female
    "af_alloy", "af_aoede", "af_bella", "af_heart", "af_jessica", "af_kore",
    "af_nicole", "af_nova", "af_river", "af_sarah", "af_sky",
    # American male
    "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael",
    "am_onyx", "am_puck", "am_santa",
    # British female
    "bf_alice", "bf_emma", "bf_isabella", "bf_lily",
    # British male
    "bm_daniel", "bm_fable", "bm_george", "bm_lewis",
)

_ACCENTS = {"a": "American", "b": "British"}
_SEXES = {"f": "female", "m": "male"}


def _describe(voice_id: str) -> Voice:
    """Read a voice's accent and sex out of its own id.

    Derived rather than tabulated: the id already encodes both, so a hand-kept
    table would be 28 more lines that could silently disagree with the model.
    """
    prefix, name = voice_id.split("_", 1)
    return Voice(
        id=voice_id,
        label=name.capitalize(),
        sex=_SEXES[prefix[1]],
        accent=_ACCENTS[prefix[0]],
    )


VOICES: tuple[Voice, ...] = tuple(_describe(v) for v in _ENGLISH_VOICE_IDS)

DEFAULT_VOICE = "af_heart"

_BY_ID = {v.id: v for v in VOICES}


def is_valid(voice_id: str | None) -> bool:
    return voice_id in _BY_ID


def resolve(voice_id: str | None) -> str:
    """The voice to synthesize with, falling back to the default.

    Unknown ids fall back rather than raise: a voice removed from the shortlist
    in a later version must not make a user's saved preference un-loadable, and
    reading a document in the wrong voice beats refusing to read it at all.
    """
    return voice_id if is_valid(voice_id) else DEFAULT_VOICE


def lang_code_for(voice_id: str | None) -> str:
    """Kokoro pipeline language code implied by the voice id ('a' or 'b').

    Load-bearing: a British voice on an American pipeline mispronounces, so this
    is derived from the id rather than configured separately, which makes the
    two impossible to get out of step.
    """
    return resolve(voice_id)[0]
