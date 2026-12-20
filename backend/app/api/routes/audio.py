"""Audio Generation endpoints (Audio brief; §10.2 ``AudioGenerator``).

A NEW router (the Document Input ``files`` router is left untouched). It shares the
``/files`` prefix so the paths read ``/api/files/{id}/audio*``. Every route requires
``CurrentUser`` and is owner-scoped: another user's ``file_id`` returns ``404`` —
never ``403`` — so existence isn't leaked (SRS 2.4.6 / 2.4.7).

* ``POST /files/{id}/audio``          — generate audio for a mode (background).
* ``GET  /files/{id}/audio``          — stream the WAV for playback (Range-capable,
                                        FR-16).
* ``GET  /files/{id}/audio/download`` — download the WAV as an attachment (FR-17).
* ``GET  /files/{id}/audio/info``     — availability + metadata (the additive
                                        equivalent of the brief's "audio block on
                                        FileDetail", without modifying that schema).

Playback note (for the later frontend): auth is a Bearer token, which a raw
``<audio>`` element can't send. The frontend fetches this stream as a blob with the
Authorization header and sets it as an object URL; the backend just serves the
auth-gated, Range-capable stream.
"""

from __future__ import annotations

import re
from pathlib import Path

from fastapi import (
    APIRouter,
    BackgroundTasks,
    HTTPException,
    Request,
    Response,
    status,
)
from fastapi.responses import FileResponse, StreamingResponse

from pydantic import BaseModel, Field

from app.api.deps import CurrentUser, DbSession, FlexibleUser
from app.core.tiers import Tier, get_active_tier, has_llm
from app.crud import audio as audio_crud
from app.crud import file as file_crud
from app.models.enums import OutputMode, ProcessingStatus
from app.models.processed_content import ProcessedContent
from app.services import job_progress
from app.services.audio import audio_file, live_stream, narration_prefs
from app.services.audio.pipeline import run_audio_generation
from app.schemas.audio import (
    AudioGenerateRequest,
    AudioInfo,
    AudioJobResponse,
    AudioLiveStatus,
    LiveAudioChunkInfo,
    MutedLinesRequest,
    MutedLinesResponse,
)

router = APIRouter(prefix="/files", tags=["audio"])

_AUDIO_MEDIA_TYPE = "audio/wav"


# --------------------------------------------------------------------------- #
# POST /files/{id}/audio — generate (background)
# --------------------------------------------------------------------------- #
@router.post(
    "/{file_id}/audio",
    response_model=AudioJobResponse,
    summary="Generate audio for a file in a chosen output mode",
)
def generate_audio(
    file_id: int,
    body: AudioGenerateRequest,
    current_user: CurrentUser,
    db: DbSession,
    background_tasks: BackgroundTasks,
) -> AudioJobResponse:
    """Schedule audio generation for the caller's file in ``body.mode``.

    ``404`` if not owned; ``400`` if ``explain`` on Tier C; ``409`` if a job is
    already running or the file is not ready. Creates/updates the one-to-one
    ``GeneratedAudio``. Poll ``GET /files/{id}/status`` for completion.
    """
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _file_not_found()

    mode = body.mode
    # Explain needs an instruction-following LLM, which Tier D cannot run (§8.4).
    if mode is OutputMode.EXPLAIN and not has_llm(get_active_tier().tier):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Explain is not available on this device tier (Tier D). "
                "Use Full Text or Summarize instead."
            ),
        )

    pc = uf.processed_content
    _ensure_audio_job_allowed(pc)

    # Flip to GENERATING_AUDIO synchronously so a concurrent request 409s race-free
    # and the response reflects the in-progress state; the task settles it.
    file_crud.update_status(db, pc, ProcessingStatus.GENERATING_AUDIO)
    job_progress.set_owner(pc.id, current_user.id, file_id=uf.id)
    job_progress.start(pc.id, "Generating audio")
    background_tasks.add_task(run_audio_generation, db.get_bind(), pc.id, mode)
    return AudioJobResponse(status=ProcessingStatus.GENERATING_AUDIO, mode=mode)


def _ensure_audio_job_allowed(pc: ProcessedContent | None) -> None:
    """409 if an audio job is already running, or the file is not ready.

    Ready = the record has extracted text and is at rest (``EXTRACTED`` from the
    text pipeline, or ``COMPLETED`` from a previous audio run — so switching modes
    regenerates cleanly).
    """
    if pc is not None and pc.status is ProcessingStatus.GENERATING_AUDIO:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An audio generation job is already running for this file.",
        )
    ready = (
        pc is not None
        and pc.status in (ProcessingStatus.EXTRACTED, ProcessingStatus.COMPLETED)
        and bool(pc.extracted_text and pc.extracted_text.strip())
    )
    if not ready:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="File is not ready for audio generation.",
        )


# --------------------------------------------------------------------------- #
# GET /files/{id}/audio — stream for playback (Range-capable, FR-16)
# --------------------------------------------------------------------------- #
@router.get("/{file_id}/audio", summary="Stream generated audio (playback)")
def stream_audio(
    file_id: int,
    request: Request,
    current_user: FlexibleUser,
    db: DbSession,
    mode: OutputMode | None = None,
) -> Response:
    """Serve the WAV for in-browser playback; honors HTTP Range for seeking.

    ``mode`` selects which reading to play now that the three coexist. Omitting
    it keeps the pre-existing behaviour (the most recent audio), so links made
    before modes were separated still resolve.
    """
    _uf, _pc, audio = _load_owned_audio(db, current_user.id, file_id, mode)
    path = audio_file.absolute_audio_path(audio.file_path)
    if not path.exists():
        raise _audio_not_found()
    return _serve_wav(request, path)


# --------------------------------------------------------------------------- #
# GET /files/{id}/audio/download — download as attachment (FR-17)
# --------------------------------------------------------------------------- #
@router.get("/{file_id}/audio/download", summary="Download generated audio")
def download_audio(
    file_id: int,
    request: Request,
    current_user: CurrentUser,
    db: DbSession,
    mode: OutputMode | None = None,
) -> Response:
    """Serve the WAV with a ``Content-Disposition: attachment`` (download)."""
    uf, _pc, audio = _load_owned_audio(db, current_user.id, file_id, mode)
    path = audio_file.absolute_audio_path(audio.file_path)
    if not path.exists():
        raise _audio_not_found()
    filename = _download_filename(uf.original_filename, audio.output_mode, path.suffix)
    return _serve_wav(request, path, download_name=filename)


# --------------------------------------------------------------------------- #
# GET /files/{id}/audio/info — availability + metadata (additive FileDetail block)
# --------------------------------------------------------------------------- #
@router.get(
    "/{file_id}/audio/info",
    response_model=AudioInfo,
    summary="Whether audio exists for a file, and its metadata",
)
def get_audio_info(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    mode: OutputMode | None = None,
) -> AudioInfo:
    """The audio block the frontend reads to render the result page (FR-18).

    ``by_mode`` carries every mode that has audio, so the result page can mark
    "Listen" done for the mode being viewed and only that one. Previously this
    reported a single document-level answer, which is why generating full-text
    audio made Summarize and Explain both look finished.
    """
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _file_not_found()
    pc = uf.processed_content
    if pc is None:
        return AudioInfo.unavailable()

    all_audio = audio_crud.list_for_processed_content(db, pc.id)
    by_mode = {a.output_mode.value: AudioInfo.from_orm_audio(a) for a in all_audio}

    selected = next(
        (a for a in all_audio if mode is None or a.output_mode is mode), None
    )
    info = AudioInfo.unavailable() if selected is None else AudioInfo.from_orm_audio(selected)
    info.by_mode = by_mode
    return info


@router.get(
    "/{file_id}/narration/muted",
    response_model=MutedLinesResponse,
    summary="Passages the reader has muted for narration",
)
def get_muted_lines(
    file_id: int, current_user: CurrentUser, db: DbSession
) -> MutedLinesResponse:
    """Which passages this document will not read aloud."""
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _file_not_found()
    pc = uf.processed_content
    if pc is None:
        return MutedLinesResponse(lines=[], phrases=[])
    return MutedLinesResponse(
        lines=sorted(narration_prefs.muted_lines(pc)),
        phrases=sorted(narration_prefs.muted_phrases(pc)),
    )


@router.put(
    "/{file_id}/narration/muted",
    response_model=MutedLinesResponse,
    summary="Choose which passages narration should skip",
)
def set_muted_lines(
    file_id: int, body: MutedLinesRequest, current_user: CurrentUser, db: DbSession
) -> MutedLinesResponse:
    """Replace the muted set for this document.

    Only narration is affected. The stored text is untouched, so the page and
    the Word download still show the whole document — muting a passage is a
    statement about listening, not an edit.

    Existing audio is deliberately left alone: it was correct when it was made,
    and silently deleting a recording someone is part-way through would be worse
    than letting them regenerate when they choose to.
    """
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None:
        raise _file_not_found()
    pc = uf.processed_content
    if pc is None:
        raise _file_not_found()

    stored_lines, stored_phrases = narration_prefs.set_narration_mutes(
        pc, body.lines, body.phrases
    )
    db.add(pc)
    db.commit()
    return MutedLinesResponse(
        lines=sorted(stored_lines),
        phrases=sorted(stored_phrases),
    )


@router.get(
    "/{file_id}/audio/timings",
    summary="Get frame-accurate read-along audio segment timings",
)
def get_audio_timings(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    mode: OutputMode | None = None,
) -> dict:
    """Return timed text spans for synchronized read-along highlighting."""
    _uf, pc, audio = _load_owned_audio(db, current_user.id, file_id, mode)
    resolved_mode = mode or audio.output_mode
    spans = narration_prefs.audio_timings(pc, resolved_mode.value)
    return {
        "file_id": file_id,
        "mode": resolved_mode.value,
        "timings": spans,
    }


@router.get(
    "/{file_id}/audio/live",
    response_model=AudioLiveStatus,
    summary="Live progressive audio chunks while audio generation is running",
)
def get_live_audio_status(
    file_id: int,
    current_user: CurrentUser,
    db: DbSession,
    mode: OutputMode = OutputMode.FULL_TEXT,
) -> AudioLiveStatus:
    """Return currently playable WAV chunks and cumulative read-along timings."""
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _file_not_found()
    pc = uf.processed_content
    final_exists = audio_crud.get_by_processed_content(db, pc.id, mode) is not None
    sess = live_stream.get_session(pc.id, mode)
    if sess is None:
        return AudioLiveStatus(
            active=pc.status is ProcessingStatus.GENERATING_AUDIO,
            job_id=None,
            mode=mode,
            final_available=final_exists,
        )
    return AudioLiveStatus(
        active=not sess.done and not sess.cancelled and not sess.failed,
        job_id=sess.job_id,
        mode=mode,
        total_segments=sess.total_segments,
        completed_segments=sess.completed_segments,
        ready_duration_seconds=round(sess.ready_duration, 3),
        chunks=[
            LiveAudioChunkInfo(
                index=c.index,
                duration_seconds=c.duration_seconds,
                start_offset=c.start_offset,
            )
            for c in sess.chunks
        ],
        timings=list(sess.timings),
        done=sess.done,
        final_available=final_exists,
    )


@router.get(
    "/{file_id}/audio/live/{chunk_index}",
    summary="Stream one progressive WAV chunk (Range-capable)",
)
def stream_live_audio_chunk(
    file_id: int,
    chunk_index: int,
    request: Request,
    current_user: FlexibleUser,
    db: DbSession,
    mode: OutputMode = OutputMode.FULL_TEXT,
) -> Response:
    """Serve one completed live audio chunk via ``_serve_wav``."""
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _file_not_found()
    chunk_path = live_stream.get_chunk_path(uf.processed_content.id, mode, chunk_index)
    if chunk_path is None or not chunk_path.is_file():
        raise _audio_not_found()
    return _serve_wav(request, chunk_path)


class SeekPriorityRequest(BaseModel):
    mode: OutputMode = OutputMode.FULL_TEXT
    target_segment: int | None = Field(default=None, ge=0)
    char_ratio: float | None = Field(default=None, ge=0.0, le=1.0)


@router.post(
    "/{file_id}/audio/live/seek-priority",
    summary="Prioritize synthesizing a target segment first during live generation (Seek-First)",
)
def prioritize_live_audio_segment(
    file_id: int,
    body: SeekPriorityRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> dict:
    """Bump the requested segment + lookahead to the front of the active TTS queue."""
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _file_not_found()
    pc = uf.processed_content
    sess = live_stream.get_session(pc.id, body.mode)
    if sess is None or sess.total_segments <= 0:
        return {"accepted": False, "target_segment": 0, "ready": False}
    if body.target_segment is not None:
        seg = body.target_segment
    elif body.char_ratio is not None:
        seg = int(round(body.char_ratio * max(0, sess.total_segments - 1)))
    else:
        seg = 0
    accepted, clamped, ready = live_stream.request_seek_priority(pc.id, body.mode, seg)
    return {"accepted": accepted, "target_segment": clamped, "ready": ready}


@router.get(
    "/{file_id}/audio/live/segment/{segment_index}",
    summary="Stream one seek-prioritized live audio segment",
)
def stream_priority_audio_segment(
    file_id: int,
    segment_index: int,
    request: Request,
    current_user: FlexibleUser,
    db: DbSession,
    mode: OutputMode = OutputMode.FULL_TEXT,
) -> Response:
    uf = file_crud.get_file_for_user(db, current_user.id, file_id)
    if uf is None or uf.processed_content is None:
        raise _file_not_found()
    seg_path = live_stream.get_priority_segment_path(
        uf.processed_content.id, mode, segment_index
    )
    if seg_path is None or not seg_path.is_file():
        raise _audio_not_found()
    return _serve_wav(request, seg_path)


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _load_owned_audio(db, user_id: int, file_id: int, mode: OutputMode | None = None):
    """Return ``(uf, pc, GeneratedAudio)`` for the owner, or raise 404.

    Ownership is checked first (404 for another user's file), then the presence of
    generated audio (404 if none yet) — neither leaks the other. With ``mode``,
    "present" means *that mode* has audio, so asking to play a summary reading
    that was never generated 404s instead of quietly playing the full text.
    """
    uf = file_crud.get_file_for_user(db, user_id, file_id)
    if uf is None:
        raise _file_not_found()
    pc = uf.processed_content
    audio = (
        audio_crud.get_by_processed_content(db, pc.id, mode) if pc is not None else None
    )
    if audio is None:
        raise _audio_not_found()
    return uf, pc, audio


def _iter_file_range(path: Path, start: int, length: int, chunk_size: int = 65536):
    remaining = length
    with path.open("rb") as fh:
        fh.seek(start)
        while remaining > 0:
            data = fh.read(min(chunk_size, remaining))
            if not data:
                break
            remaining -= len(data)
            yield data


def _media_type_for_audio(path: Path) -> str:
    return "audio/ogg" if path.suffix.lower() == ".ogg" else _AUDIO_MEDIA_TYPE


def _serve_wav(
    request: Request, path: Path, *, download_name: str | None = None
) -> Response:
    """Serve a WAV or OGG/Opus audio file via streaming FileResponse / ranged chunk stream (FR-16)."""
    media_type = _media_type_for_audio(path)
    file_size = path.stat().st_size
    headers = {"Accept-Ranges": "bytes"}
    if download_name is not None:
        headers["Content-Disposition"] = f'attachment; filename="{download_name}"'

    rng = _parse_range(request.headers.get("range"), file_size)
    if rng is not None:
        start, end = rng
        if start > end or start >= file_size:
            return Response(
                status_code=status.HTTP_416_RANGE_NOT_SATISFIABLE,
                headers={"Content-Range": f"bytes */{file_size}", "Accept-Ranges": "bytes"},
            )
        length = end - start + 1
        headers.update(
            {
                "Content-Range": f"bytes {start}-{end}/{file_size}",
                "Content-Length": str(length),
            }
        )
        return StreamingResponse(
            _iter_file_range(path, start, length),
            status_code=status.HTTP_206_PARTIAL_CONTENT,
            media_type=media_type,
            headers=headers,
        )

    headers["Content-Length"] = str(file_size)
    return FileResponse(path, media_type=media_type, headers=headers)


def _parse_range(range_header: str | None, file_size: int) -> tuple[int, int] | None:
    """Parse a single ``bytes=`` Range into ``(start, end)`` inclusive, or ``None``.

    Returns ``None`` for a missing or malformed header (serve the full file). A
    returned range may still be unsatisfiable (checked by the caller).
    """
    if not range_header or not range_header.startswith("bytes="):
        return None
    spec = range_header[len("bytes="):].split(",", 1)[0].strip()
    if "-" not in spec:
        return None
    start_s, end_s = spec.split("-", 1)
    try:
        if start_s == "":
            # Suffix form: the last N bytes.
            n = int(end_s)
            if n <= 0:
                return None
            start = max(0, file_size - n)
            end = file_size - 1
        else:
            start = int(start_s)
            end = int(end_s) if end_s else file_size - 1
    except ValueError:
        return None
    return start, min(end, file_size - 1)


def _download_filename(
    original_filename: str, mode: OutputMode, suffix: str = ".wav"
) -> str:
    """A friendly ``<stem>_<mode>.<ext>`` download name derived from the upload."""
    stem = Path(original_filename or "audio").stem or "audio"
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", stem).strip("_") or "audio"
    ext = ".ogg" if suffix.lower() == ".ogg" else ".wav"
    return f"{stem}_{mode.value}{ext}"


def _file_not_found() -> HTTPException:
    """404 for both missing and not-owned files (never leak existence)."""
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND, detail="File not found."
    )


def _audio_not_found() -> HTTPException:
    """404 when the owned file has no generated audio yet."""
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail="No audio has been generated for this file yet.",
    )
