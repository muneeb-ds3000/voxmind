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


VOICES: tuple[Voice, ...] = (
    Voice("af_heart", "Heart", "female", "American"),
    Voice("af_bella", "Bella", "female", "American"),
    Voice("am_michael", "Michael", "male", "American"),
    Voice("am_adam", "Adam", "male", "American"),
    Voice("bf_emma", "Emma", "female", "British"),
    Voice("bm_george", "George", "male", "British"),
)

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
