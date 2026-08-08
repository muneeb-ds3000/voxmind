"""Short spoken samples so a voice can be heard before it is chosen.

Picking a narration voice from a list of names is guesswork — "Fenrir" and
"Puck" tell you nothing about what you are about to listen to for half an hour.

Samples are synthesized on demand and cached on disk. Kokoro renders this
sentence in about a second, so the first request is quick and every later one is
a file read. The cache lives under ``STORAGE_DIR`` beside other generated audio
rather than in the model directory, because it is output, not a downloaded
asset — and it is disposable: deleting it costs one re-synthesis.

Nothing here is per-user, so the cache is shared: one file per voice, for
everyone.
"""

from __future__ import annotations

import logging
import threading
from pathlib import Path

from app.core.config import settings
from app.services.audio import audio_file
from app.services.audio.tts import voices
from app.services.audio.tts.kokoro import KokoroEngine

logger = logging.getLogger(__name__)

# Deliberately chosen to expose the things voices differ on: a number, an
# abbreviation, a decimal, and a question. Short enough to render fast, long
# enough to judge pace and clarity.
SAMPLE_TEXT = (
    "This is how I sound when I read your documents. "
    "The report covers 38 pages and took 4.7 seconds to process. "
    "Shall we begin?"
)

# One synthesis at a time. Two people opening Settings together would otherwise
# load the model twice and race on the same output path.
_lock = threading.Lock()

# Kokoro takes the voice per call, so ONE loaded pipeline per accent serves every
# voice in it. Kept between requests deliberately: building a fresh engine per
# preview meant reloading the model each time — measured at ~80 seconds for a
# two-second clip. Held rather than freed because the model is small (82M
# parameters) and auditioning voices means many requests in a row.
_engines: dict[str, KokoroEngine] = {}


def _engine_for(voice_id: str) -> KokoroEngine:
    lang = voices.lang_code_for(voice_id)
    engine = _engines.get(lang)
    if engine is None:
        engine = KokoroEngine(voice=voice_id)
        _engines[lang] = engine
    engine.set_voice(voice_id)
    return engine


def sample_path(voice_id: str) -> Path:
    """Where a voice's cached sample lives."""
    resolved = voices.resolve(voice_id)
    directory = Path(settings.STORAGE_DIR) / "voice-samples"
    return directory / f"{resolved}.{settings.AUDIO_FORMAT}"


def get_or_render(voice_id: str) -> Path:
    """Return the sample for ``voice_id``, synthesizing it once if needed."""
    resolved = voices.resolve(voice_id)
    path = sample_path(resolved)
    if path.exists() and path.stat().st_size > 0:
        return path

    with _lock:
        # Re-check: another request may have rendered it while we waited.
        if path.exists() and path.stat().st_size > 0:
            return path

        path.parent.mkdir(parents=True, exist_ok=True)
        audio_file.render(_engine_for(resolved), SAMPLE_TEXT, path)
        logger.info("Rendered voice sample for %s", resolved)
    return path
