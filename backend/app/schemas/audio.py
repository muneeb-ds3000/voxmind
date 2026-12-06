"""Pydantic schemas for the Audio Generation module.

Kept in their own module (no prior-module schema file is modified). ``OutputMode``
serializes as its lowercase value ("full_text", ...), matching the model column
and the documented API body.

``AudioInfo`` is the additive equivalent of the brief's "audio block on
FileDetail" — served by ``GET /api/files/{id}/audio/info`` so the result page can
learn whether audio exists and its metadata without probing the stream endpoint,
and without altering the finalized ``FileDetail`` schema.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict

from app.models.enums import OutputMode, ProcessingStatus


class AudioGenerateRequest(BaseModel):
    """Body of ``POST /api/files/{id}/audio``."""

    mode: OutputMode


class AudioJobResponse(BaseModel):
    """Response of ``POST /api/files/{id}/audio`` — the scheduled job's state.

    Poll ``GET /api/files/{id}/status`` for completion (GENERATING_AUDIO ->
    COMPLETED | FAILED) and ``GET /api/files/{id}/audio/info`` for the result.
    """

    status: ProcessingStatus
    mode: OutputMode
    error_message: str | None = None


class AudioInfo(BaseModel):
    """Availability + metadata of the current generated audio for a file."""

    model_config = ConfigDict(from_attributes=True)

    available: bool
    mode: OutputMode | None = None
    duration_seconds: float | None = None
    format: str | None = None
    engine: str | None = None
    # Every mode that has audio, keyed by mode value ("full_text", ...).
    #
    # The result page needs all three at once: it has to mark "Listen" done for
    # the mode on screen and NOT for the others, and offer play instead of
    # regenerate only where a recording actually exists. Fetching this per mode
    # would be three requests to render one page.
    by_mode: dict[str, "AudioInfo"] = {}

    @classmethod
    def unavailable(cls) -> "AudioInfo":
        """No audio generated yet."""
        return cls(available=False)

    @classmethod
    def from_orm_audio(cls, audio) -> "AudioInfo":
        """Build from a ``GeneratedAudio`` row."""
        return cls(
            available=True,
            mode=audio.output_mode,
            duration_seconds=audio.duration_seconds,
            format=audio.audio_format,
            engine=audio.engine,
        )


class MutedLinesRequest(BaseModel):
    """Body of ``PUT /api/files/{id}/narration/muted``.

    The complete set, not a delta. The client knows every passage it is showing
    as muted, so replacing the set makes the call idempotent — a retry after a
    dropped connection cannot double-apply, and the two can never drift.
    """

    lines: list[str] = []
    phrases: list[str] = []


class MutedLinesResponse(BaseModel):
    """What is muted for this document after the change."""

    lines: list[str] = []
    phrases: list[str] = []


class LiveAudioChunkInfo(BaseModel):
    """Metadata for one playable progressive audio chunk."""

    index: int
    duration_seconds: float
    start_offset: float


class AudioLiveStatus(BaseModel):
    """Live state & playable chunk list during background audio generation."""

    active: bool
    job_id: str | None = None
    mode: OutputMode
    total_segments: int = 0
    completed_segments: int = 0
    ready_duration_seconds: float = 0.0
    chunks: list[LiveAudioChunkInfo] = []
    timings: list[dict[str, object]] = []
    done: bool = False
    final_available: bool = False
