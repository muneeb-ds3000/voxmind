"""Audio file handling — segment, synthesize, concatenate, write, measure, store.

Pure domain logic over a ``TTSEngine``; it never touches the database. Everything
here is **stdlib only** (``wave`` for WAV I/O, ``re`` for segmentation), so the
module and its tests need no ``soundfile``/``numpy`` and no real TTS package — the
engine is the only injected dependency (Audio brief Gap note 1 / testing section).

Responsibilities:
* **Segment** long source text into pieces ``<= TTS_MAX_CHARS_PER_SEGMENT`` on
  sentence boundaries (TTS engines have practical per-call length limits).
* **Synthesize + concatenate** each segment into one continuous ``AudioData``
  (16-bit PCM byte-join — the segments share the engine's native rate, no resample).
* **Write** the WAV via the stdlib ``wave`` module (no encoder needed) and
  **measure** its duration by reading the frame count back (``n_frames / rate``).
* **Storage**: per-user audio paths under ``STORAGE_DIR/{AUDIO_STORAGE_SUBDIR}/``,
  and deletion of a previous file when regenerating (kept out of ``storage.py`` so
  no prior-module file is modified).
"""

from __future__ import annotations

import os
import re
import shutil
import wave
from collections import deque
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path

from app.core.config import settings
from app.models.enums import OutputMode
from app.services import job_progress
from app.services.audio.tts.base import AudioData, TTSEngine

# Sentence-ending punctuation (optionally a closing quote/bracket) + whitespace —
# the natural place to break speech between calls. Matched forward (not a
# lookbehind) so the optional closing quote is allowed (variable width).
_SENTENCE_END = re.compile(r"[.!?][\"')\]]?\s+")


# --------------------------------------------------------------------------- #
# Segmentation
# --------------------------------------------------------------------------- #
def segment_text(text: str, max_chars: int | None = None) -> list[str]:
    """Split ``text`` into segments no longer than ``max_chars`` on sentence bounds.

    Returns ``[text]`` unchanged when it already fits (the common case). Sentences
    are greedily packed into segments; a single sentence longer than ``max_chars``
    is hard-split on whitespace so every returned segment respects the limit. No
    overlap is applied (unlike the LLM chunker) — overlap would repeat speech.
    """
    max_chars = max_chars or settings.TTS_MAX_CHARS_PER_SEGMENT
    text = (text or "").strip()
    if not text:
        return []
    if len(text) <= max_chars:
        return [text]

    segments: list[str] = []
    current = ""
    for sentence in _split_sentences(text):
        if not sentence:
            continue
        if len(sentence) > max_chars:
            if current:
                segments.append(current)
                current = ""
            segments.extend(_hard_split(sentence, max_chars))
            continue
        if not current:
            current = sentence
        elif len(current) + 1 + len(sentence) <= max_chars:
            current = f"{current} {sentence}"
        else:
            segments.append(current)
            current = sentence
    if current:
        segments.append(current)
    return segments


def _split_sentences(text: str) -> list[str]:
    """Split into sentences, keeping each sentence's terminating punctuation."""
    sentences: list[str] = []
    start = 0
    for match in _SENTENCE_END.finditer(text):
        sentences.append(text[start:match.end()].strip())
        start = match.end()
    if start < len(text):
        sentences.append(text[start:].strip())
    return [s for s in sentences if s]


def _hard_split(chunk: str, max_chars: int) -> list[str]:
    """Split an over-long span into ``<= max_chars`` pieces, preferring whitespace."""
    pieces: list[str] = []
    start, n = 0, len(chunk)
    while start < n:
        end = min(start + max_chars, n)
        if end < n:
            space = chunk.rfind(" ", start, end)
            if space > start:
                end = space
        piece = chunk[start:end].strip()
        if piece:
            pieces.append(piece)
        start = max(end, start + 1)
        while start < n and chunk[start] == " ":
            start += 1
    return pieces


# --------------------------------------------------------------------------- #
# Synthesis + concatenation
# --------------------------------------------------------------------------- #
def _collect_segment_timings(
    block: AudioData, segment: str, cursor: float
) -> list[dict[str, object]]:
    chunk_timings = getattr(block, "timings", ()) or ()
    if chunk_timings:
        return [
            {
                "text": span.text,
                "start": round(cursor + span.start_time, 3),
                "end": round(cursor + span.end_time, 3),
            }
            for span in chunk_timings
        ]
    return [
        {
            "text": segment,
            "start": round(cursor, 3),
            "end": round(cursor + block.duration_seconds, 3),
        }
    ]


def _engine_workers(engine: TTSEngine, total_segments: int) -> int:
    if total_segments <= 2:
        return 1
    probe = getattr(engine, "parallel_workers", None)
    if not callable(probe):
        return 1
    try:
        return max(1, min(int(probe()), total_segments - 1))
    except Exception:  # noqa: BLE001
        return 1


def _iter_synthesized_segments(
    engine: TTSEngine,
    segments: list[str],
    progress_id: int | None,
):
    """Yield synthesized ``AudioData`` blocks in exact segment order.

    Synthesizes segment 1 synchronously so progressive ``Listen now`` starts
    immediately, then runs a bounded worker pool for remaining segments when
    ``engine.parallel_workers() > 1``.
    """
    workers = _engine_workers(engine, len(segments))
    if workers <= 1:
        for segment in segments:
            job_progress.raise_if_cancelled(progress_id)
            yield segment, engine.synthesize(segment)
        return

    # Segment 1 first for lowest time-to-first-audio in progressive live streaming.
    job_progress.raise_if_cancelled(progress_id)
    yield segments[0], engine.synthesize(segments[0])

    max_in_flight = workers * 2
    next_submit = 1
    total = len(segments)
    pending: deque[tuple[str, Future[AudioData]]] = deque()
    with ThreadPoolExecutor(max_workers=workers) as pool:
        try:
            while next_submit < total and len(pending) < max_in_flight:
                job_progress.raise_if_cancelled(progress_id)
                seg = segments[next_submit]
                pending.append((seg, pool.submit(engine.synthesize, seg)))
                next_submit += 1

            while pending:
                job_progress.raise_if_cancelled(progress_id)
                seg, fut = pending.popleft()
                block = fut.result()
                while next_submit < total and len(pending) < max_in_flight:
                    job_progress.raise_if_cancelled(progress_id)
                    nxt = segments[next_submit]
                    pending.append((nxt, pool.submit(engine.synthesize, nxt)))
                    next_submit += 1
                yield seg, block
        except Exception:
            for _seg, fut in pending:
                fut.cancel()
            raise


def synthesize_with_timings(
    engine: TTSEngine, text: str, progress_id: int | None = None
) -> tuple[AudioData, list[dict[str, object]]]:
    """Segment ``text``, synthesize each segment, and collect read-along timings."""
    segments = segment_text(text)
    if not segments:
        raise ValueError("No text to synthesize.")

    # Single-segment runs keep total=1 (indeterminate bar) while recording real
    # elapsed/finished duration so the completion badge still shows on completion.
    if progress_id is not None:
        job_progress.configure(progress_id, "Generating audio", total=len(segments))

    parts: list[AudioData] = []
    timings: list[dict[str, object]] = []
    cursor = 0.0
    for segment, block in _iter_synthesized_segments(engine, segments, progress_id):
        parts.append(block)
        timings.extend(_collect_segment_timings(block, segment, cursor))
        cursor += block.duration_seconds
        if progress_id is not None:
            job_progress.advance(progress_id)

    return concatenate(parts), timings


def synthesize(
    engine: TTSEngine, text: str, progress_id: int | None = None
) -> AudioData:
    """Segment ``text``, synthesize each segment, and concatenate into one block.

    Raises ``ValueError`` if there is nothing to speak (blank text) — the pipeline
    turns that into a sanitized FAILED, though the endpoint guards readiness first.

    ``progress_id`` reports one unit per segment (§5.14). Segments are the real
    unit of work here, so this progress is genuine rather than a timer; a single
    segment reports nothing and the UI stays indeterminate.
    """
    audio, _timings = synthesize_with_timings(engine, text, progress_id)
    return audio


def concatenate(parts: list[AudioData]) -> AudioData:
    """Join same-rate PCM blocks into one continuous ``AudioData``."""
    if not parts:
        raise ValueError("No audio to concatenate.")
    first = parts[0]
    pcm = b"".join(part.pcm for part in parts)
    return AudioData(
        pcm=pcm,
        sample_rate=first.sample_rate,
        sample_width=first.sample_width,
        channels=first.channels,
    )


# --------------------------------------------------------------------------- #
# WAV write + duration (stdlib ``wave`` — no encoder)
# --------------------------------------------------------------------------- #
def write_wav(audio: AudioData, path: str | Path) -> Path:
    """Write ``audio`` to a WAV file at ``path`` (creating parent dirs)."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(audio.channels)
        wav.setsampwidth(audio.sample_width)
        wav.setframerate(audio.sample_rate)
        wav.writeframes(audio.pcm)
    return path


def wav_duration_seconds(path: str | Path) -> float:
    """Duration of a WAV file in seconds, read back via the stdlib ``wave`` module."""
    with wave.open(str(path), "rb") as wav:
        frames = wav.getnframes()
        rate = wav.getframerate()
        return frames / rate if rate else 0.0


def render_with_timings(
    engine: TTSEngine,
    text: str,
    out_path: str | Path,
    progress_id: int | None = None,
    *,
    on_segment: Callable[[AudioData, list[dict[str, object]], int, int], None] | None = None,
) -> tuple[str, float, list[dict[str, object]]]:
    """Synthesize ``text`` streaming PCM frames directly to disk, return ``(engine_name, duration, timings)``."""
    segments = segment_text(text)
    if not segments:
        raise ValueError("No text to synthesize.")

    if progress_id is not None:
        job_progress.configure(progress_id, "Generating audio", total=len(segments))

    dest = Path(out_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest.with_name(f".{dest.stem}.{os.getpid()}.tmp{dest.suffix}")

    timings: list[dict[str, object]] = []
    cursor = 0.0
    wav_handle: wave.Wave_write | None = None
    total_segments = len(segments)
    try:
        for idx, (segment, block) in enumerate(
            _iter_synthesized_segments(engine, segments, progress_id), start=1
        ):
            if wav_handle is None:
                wav_handle = wave.open(str(tmp_path), "wb")
                wav_handle.setnchannels(block.channels)
                wav_handle.setsampwidth(block.sample_width)
                wav_handle.setframerate(block.sample_rate)
            if block.pcm:
                wav_handle.writeframes(block.pcm)

            added_timings = _collect_segment_timings(block, segment, cursor)
            timings.extend(added_timings)
            cursor += block.duration_seconds
            if progress_id is not None:
                job_progress.advance(progress_id)
            if on_segment is not None:
                on_segment(block, added_timings, idx, total_segments)

        if wav_handle is not None:
            wav_handle.close()
            wav_handle = None
        os.replace(tmp_path, dest)
    except Exception:
        if wav_handle is not None:
            try:
                wav_handle.close()
            except Exception:
                pass
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise

    return engine.name, wav_duration_seconds(dest), timings


def render(
    engine: TTSEngine,
    text: str,
    out_path: str | Path,
    progress_id: int | None = None,
) -> tuple[str, float]:
    """Full flow: synthesize ``text``, write the WAV, return ``(engine_name, duration)``."""
    name, duration, _timings = render_with_timings(engine, text, out_path, progress_id)
    return name, duration


# --------------------------------------------------------------------------- #
# Per-user audio storage (kept here so app/services/storage.py is untouched)
# --------------------------------------------------------------------------- #
def _storage_root() -> Path:
    return Path(settings.STORAGE_DIR).resolve()


def audio_dir(user_id: int, processed_content_id: int) -> Path:
    """Absolute directory holding one file's generated audio."""
    return (
        _storage_root()
        / settings.AUDIO_STORAGE_SUBDIR
        / str(user_id)
        / str(processed_content_id)
    )


def audio_relpath(user_id: int, processed_content_id: int, mode: OutputMode) -> str:
    """Audio path RELATIVE to STORAGE_DIR (stored in the DB; forward slashes)."""
    return (
        f"{settings.AUDIO_STORAGE_SUBDIR}/{user_id}/{processed_content_id}/"
        f"{mode.value}.{settings.AUDIO_FORMAT}"
    )


def absolute_audio_path(relative_path: str) -> Path:
    """Resolve a stored (relative) audio path back to an absolute filesystem path."""
    return _storage_root() / relative_path


def delete_audio_relpath(relative_path: str | None) -> None:
    """Delete one audio file by its stored relative path (idempotent)."""
    if not relative_path:
        return
    target = absolute_audio_path(relative_path)
    if target.exists():
        target.unlink()


def delete_audio_dir(user_id: int, processed_content_id: int) -> None:
    """Remove all generated audio for one file (idempotent best-effort)."""
    target = audio_dir(user_id, processed_content_id)
    if target.exists():
        shutil.rmtree(target, ignore_errors=True)
