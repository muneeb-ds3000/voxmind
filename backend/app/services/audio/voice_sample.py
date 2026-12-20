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

import io
import logging
import threading
import wave
from pathlib import Path

from app.core.config import settings
from app.core.tiers import get_active_tier
from app.services.audio import audio_file
from app.services.audio.tts import voices
from app.services.audio.tts.factory import resolve_kokoro_device
from app.services.audio.tts.kokoro import KokoroEngine

logger = logging.getLogger(__name__)

# Generic on purpose. An earlier version quoted a specific document ("38
# pages…"), which reads as a claim about the file you are looking at rather than
# a demonstration of the voice.
SAMPLE_TEXT = "This is how I sound when reading your document."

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
    try:
        gpu_usable = bool(get_active_tier().usable_gpu)
    except Exception:
        gpu_usable = False
    device = resolve_kokoro_device(gpu_usable)
    cache_key = f"{lang}:{device}"
    engine = _engines.get(cache_key)
    if engine is None:
        engine = KokoroEngine(voice=voice_id, device=device)
        _engines[cache_key] = engine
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


def evict_engines(*, cuda_only: bool = False) -> int:
    """Release cached voice-preview ``KokoroEngine`` instances to reclaim RAM/VRAM."""
    with _lock:
        if cuda_only:
            keys = [k for k in list(_engines) if k.endswith(":cuda")]
        else:
            keys = list(_engines)
        for k in keys:
            eng = _engines.pop(k, None)
            if eng is not None and getattr(eng, "_pipeline", None) is not None:
                eng._pipeline = None
        return len(keys)


def render_preview_wav_bytes(voice_id: str | None, spoken_text: str) -> bytes:
    """Synthesize a custom pronunciation preview phrase to in-memory WAV bytes."""
    clean = (spoken_text or "").strip()
    if not clean:
        raise ValueError("Preview text must not be empty.")
    resolved = voices.resolve(voice_id)
    with _lock:
        audio = audio_file.synthesize(_engine_for(resolved), clean)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setnchannels(audio.channels)
        wav.setsampwidth(audio.sample_width)
        wav.setframerate(audio.sample_rate)
        wav.writeframes(audio.pcm)
    return buf.getvalue()
