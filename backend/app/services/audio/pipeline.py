"""Audio Generation orchestrator — the FastAPI BackgroundTask (§2.3, brief).

``run_audio_generation`` is scheduled after ``POST /api/files/{id}/audio`` returns
(BackgroundTasks is the locked v1 async mechanism). It drives the status
transitions this module owns:

    EXTRACTED → GENERATING_AUDIO → {COMPLETED | FAILED}

reusing existing ``ProcessingStatus`` values (no new value). Steps (brief):
1. Load the ``ProcessedContent``; bail if it vanished or has no extracted text.
2. Resolve the tier (+ ``gpu_usable``); reject Explain on Tier C (defense-in-depth).
3. Set ``GENERATING_AUDIO``.
4. ``OutputModeController.resolve_source_text`` → the text to speak (may generate +
   store the summary/explanation on demand).
5. Load the tier's TTS engine via the **sequential loader** (load → synth → free),
   segment + synthesize + concatenate, write the WAV, compute the duration.
6. Upsert the one-to-one ``GeneratedAudio`` (deleting any prior file when the path
   changes — so exactly one audio exists per file, tagged with its mode).
7. Set ``COMPLETED``. On failure: ``FAILED`` with a sanitized ``error_message``
   (FR-21); the full error is logged server-side.

Like the other pipelines it opens its OWN session bound to the same engine as the
request, so it works identically against the real DB and the in-memory test DB.
The TTS engine sits behind the mockable factory seam, so tests drive the whole
pipeline end-to-end with a fake engine — no real TTS model, GPU, or Ollama.
"""

from __future__ import annotations

import logging
import time

from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.perf import record_perf
from app.core.tiers import Tier, get_active_profile, get_active_tier, has_llm
from app.crud import audio as audio_crud
from app.crud import file as file_crud
from app.crud import user as user_crud
from app.models.enums import OutputMode, ProcessingStatus
from app.models.processed_content import ProcessedContent
from app.services import ai_queue, job_progress
from app.services.audio import audio_file, live_stream, narration_prefs, narration_prosody
from app.services.audio.tts.base import AudioData
from app.services.audio.output_mode import (
    EXPLAIN_UNAVAILABLE_MESSAGE,
    ExplainNotAvailableError,
    OutputModeController,
)
from app.services.audio.tts import factory, kokoro_onnx_backend
from app.services.models import ollama_client, registry, runtime
from app.services.models.errors import ModelUnavailableError

logger = logging.getLogger(__name__)

# Fallback message for any unexpected error (never leaks internals — FR-21).
_GENERIC_FAILURE = (
    "We couldn't generate audio for this file. The text may be unreadable, or the "
    "required text-to-speech engine may be unavailable."
)


def run_audio_generation(
    engine: Engine, processed_content_id: int, mode: OutputMode
) -> None:
    """BackgroundTask: generate audio for one file in ``mode`` and record the outcome."""
    with Session(bind=engine, expire_on_commit=False) as db:
        pc = file_crud.get_processed_content(db, processed_content_id)
        if pc is None or not _has_extracted_text(pc):  # pragma: no cover - endpoint guards
            return
        uf = pc.uploaded_file
        had_audio = bool(audio_crud.list_for_processed_content(db, pc.id))
        fast_mode = registry.fast_mode_for_user(getattr(uf, "user", None))

        decision = get_active_tier()
        tier = decision.tier

        # Defense-in-depth: Explain on Tier D / BELOW_MIN is rejected at the
        # endpoint (400) and never scheduled; guard again if tier flips.
        if mode is OutputMode.EXPLAIN and not has_llm(tier):
            file_crud.mark_failed(db, pc, EXPLAIN_UNAVAILABLE_MESSAGE)
            return

        prof = get_active_profile(tier)
        engine_mode = getattr(uf.user, "tts_engine_mode", "kokoro") or "kokoro"
        onnx_active = (
            kokoro_onnx_backend.status_dict().get("active_backend")
            if engine_mode != "piper_turbo"
            else "piper-onnx-cpu"
        )
        tts_lane: ai_queue.LaneName = (
            "llm"
            if prof.strict_sequential or onnx_active == "kokoro-onnx-cuda"
            else "tts"
        )

        file_crud.update_status(db, pc, ProcessingStatus.GENERATING_AUDIO)
        job_progress.set_owner(pc.id, uf.user_id, file_id=uf.id)
        job_progress.ensure_started(pc.id, "Generating audio")

        try:
            with (
                job_progress.job_scope(pc.id),
                registry.fast_mode_scope(fast_mode),
                ai_queue.slot(
                    tts_lane,
                    priority=1,
                    label="Generating audio",
                    progress_id=pc.id,
                ),
            ):

                # Both narration preferences are read from the owner here rather
                # than passed in, so every entry point — the endpoint, a regenerate,
                # job recovery after a restart — honours them identically.
                text = OutputModeController.resolve_source_text(
                    db,
                    pc,
                    mode,
                    tier,
                    skip_redundant_headings=uf.user.tts_skip_redundant_headings,
                    custom_lexicon=user_crud.get_custom_lexicon(uf.user),
                    code_narration_mode=(
                        getattr(uf.user, "tts_code_narration_mode", "ai") or "ai"
                    ),
                )

                # Release resident Ollama/llama-server LLM on strict-sequential profiles
                # OR on <=12 GB VRAM GPUs before starting CUDA Kokoro to prevent VRAM OOM.
                prof = get_active_profile(tier)
                vram_gb = getattr(getattr(decision, "signals", None), "vram_gb", None)
                tight_gpu_for_cuda_tts = (
                    onnx_active == "kokoro-onnx-cuda"
                    and vram_gb is not None
                    and float(vram_gb) <= 13.0
                )
                if (prof.strict_sequential or tight_gpu_for_cuda_tts) and has_llm(tier):
                    ollama_client.unload_model(prof.model)

                new_relpath = audio_file.audio_relpath(uf.user_id, pc.id, mode)
                out_path = audio_file.absolute_audio_path(new_relpath)

                raw_mode_markdown = (
                    pc.extracted_text
                    if mode is OutputMode.FULL_TEXT
                    else pc.summary
                    if mode is OutputMode.SUMMARIZE
                    else pc.explanation
                )
                narration_style = (
                    getattr(uf.user, "tts_narration_style", "auto") or "auto"
                )
                voice = uf.user.tts_voice
                effective_narration_mode = "standard"
                planned_segments: list = []
                live_active = False
                pending_pcm: list[bytes] = []
                pending_timings: list[dict[str, object]] = []
                pending_dur = 0.0
                audio_meta: dict[str, int] = {}

                def _flush_live(completed_segments: int) -> None:
                    nonlocal pending_dur
                    if not pending_pcm or not audio_meta:
                        return
                    pcm_bytes = b"".join(pending_pcm)
                    pending_pcm.clear()
                    timings_batch = list(pending_timings)
                    pending_timings.clear()
                    dur_batch = pending_dur
                    pending_dur = 0.0
                    live_stream.publish_chunk(
                        pc.id,
                        mode,
                        pcm=pcm_bytes,
                        sample_rate=audio_meta["sample_rate"],
                        sample_width=audio_meta["sample_width"],
                        channels=audio_meta["channels"],
                        duration_seconds=dur_batch,
                        chunk_timings=timings_batch,
                        completed_segments=completed_segments,
                    )

                def _on_segment(
                    block: AudioData,
                    added_timings: list[dict[str, object]],
                    idx: int,
                    total_segs: int,
                ) -> None:
                    nonlocal pending_dur
                    if not live_active or job_progress.is_cancelled(pc.id):
                        return
                    audio_meta.setdefault("sample_rate", block.sample_rate)
                    audio_meta.setdefault("sample_width", block.sample_width)
                    audio_meta.setdefault("channels", block.channels)
                    if block.pcm:
                        pending_pcm.append(block.pcm)
                    pending_timings.extend(added_timings)
                    pending_dur += block.duration_seconds
                    # Publish chunk 0 immediately after segment 1 (~1-3s time-to-first-audio),
                    # then batch every 3 segments cleanly through the tail.
                    if idx == 1 or idx == total_segs or (idx - 1) % 3 == 0:
                        _flush_live(idx)

                # Sequential loader (§6.4): load the voice → synthesize → free it.
                # The narration voice is the owner's saved preference, read here
                # rather than passed in by the caller so every entry point into
                # audio generation honours it without having to remember to.
                t_tts = time.perf_counter()
                engine_mode = getattr(uf.user, "tts_engine_mode", "kokoro") or "kokoro"
                spec = registry.resolve_tts(tier, decision.usable_gpu)

                def _load_tts_engine():
                    try:
                        return factory.get_tts_engine(
                            tier,
                            decision.usable_gpu,
                            voice=voice,
                            engine_mode=engine_mode,
                        )
                    except TypeError:
                        return factory.get_tts_engine(
                            tier,
                            decision.usable_gpu,
                            voice=voice,
                        )

                def _on_priority_segment(seg_idx: int, blk: AudioData) -> None:
                    if not live_active or not blk.pcm or job_progress.is_cancelled(pc.id):
                        return
                    live_stream.publish_priority_segment(
                        pc.id,
                        mode,
                        seg_idx,
                        pcm=blk.pcm,
                        sample_rate=blk.sample_rate,
                        sample_width=blk.sample_width,
                        channels=blk.channels,
                        duration_seconds=blk.duration_seconds,
                    )

                with runtime.load_model(spec, loader=_load_tts_engine) as tts_engine:
                    if hasattr(tts_engine, "set_voice"):
                        tts_engine.set_voice(voice)
                    planned_prosody = None
                    if callable(getattr(tts_engine, "synthesize_units", None)):
                        effective_narration_mode, planned_prosody = (
                            narration_prosody.build_prosody_segments(
                                text,
                                raw_markdown=raw_mode_markdown,
                                style=narration_style,
                                base_voice=voice,
                            )
                        )
                        planned_segments = (
                            planned_prosody
                            if planned_prosody
                            else audio_file.segment_text(text)
                        )
                    else:
                        planned_segments = audio_file.segment_text(text)
                    live_active = len(planned_segments) >= 1
                    if live_active:
                        live_stream.begin_session(
                            uf.user_id, pc.id, mode, len(planned_segments)
                        )
                    engine_name, duration, timings = audio_file.render_with_timings(
                        tts_engine,
                        text,
                        out_path,
                        progress_id=pc.id,
                        on_segment=_on_segment if live_active else None,
                        pop_priority_index=(
                            (lambda: live_stream.pop_seek_priority(pc.id, mode))
                            if live_active
                            else None
                        ),
                        on_priority_segment=_on_priority_segment if live_active else None,
                        prosody_segments=planned_prosody or None,
                    )

                # Optional OGG/Opus compression (~8x smaller storage for long audiobooks, A2)
                if (
                    getattr(settings, "AUDIO_COMPRESS_OPUS", False)
                    and out_path.suffix.lower() == ".wav"
                    and duration >= float(getattr(settings, "AUDIO_OPUS_MIN_DURATION_SECONDS", 120.0))
                ):
                    ogg_path = out_path.with_suffix(".ogg")
                    if audio_file.compress_wav_to_opus(out_path, ogg_path) is not None:
                        out_path.unlink(missing_ok=True)
                        new_relpath = new_relpath[:-4] + ".ogg"
                        out_path = ogg_path
                if live_active and pending_pcm:
                    _flush_live(len(planned_segments))
                record_perf(
                    "tts",
                    file_id=uf.id,
                    mode=mode.value,
                    narration_mode=effective_narration_mode,
                    tier=tier.value,
                    engine=engine_name,
                    segments=len(timings),
                    chars=len(text),
                    duration_s=round(duration, 2),
                    wall_ms=round((time.perf_counter() - t_tts) * 1000.0, 1),
                )

                if job_progress.is_cancelled(pc.id) or db.get(ProcessedContent, pc.id) is None:
                    out_path.unlink(missing_ok=True)
                    raise job_progress.JobCancelledError("Audio target deleted or cancelled.")

                # Per-mode upsert. Only THIS mode's previous file is replaced — the
                # other modes' recordings are left alone, which is the whole point
                # of keying audio on (document, mode). Regenerating full text used
                # to delete a summary reading that was already there.
                existing = audio_crud.get_by_processed_content(db, pc.id, mode)
                if existing is not None and existing.file_path != new_relpath:
                    audio_file.delete_audio_relpath(existing.file_path)
                audio_crud.upsert(
                    db,
                    pc.id,
                    output_mode=mode,
                    file_path=new_relpath,
                    duration_seconds=duration,
                    engine=engine_name,
                )
                narration_prefs.record_audio_source_hash(pc, mode)
                narration_prefs.set_audio_timings(pc, mode.value, timings)
                db.add(pc)
                db.commit()

                if live_active:
                    live_stream.mark_done(pc.id, mode)
                file_crud.update_status(db, pc, ProcessingStatus.COMPLETED)
                job_progress.finish(pc.id)

        except job_progress.JobCancelledError:
            live_stream.abort_session(pc.id, mode, cancelled=True)
            logger.info("Audio generation cancelled for pc_id=%s (mode=%s)", pc.id, mode)
            if db.get(ProcessedContent, pc.id) is None:
                live_stream.cleanup_for_file(uf.user_id, pc.id)
                audio_file.delete_audio_dir(uf.user_id, pc.id)
                return
            pc.status = (
                ProcessingStatus.COMPLETED if had_audio else ProcessingStatus.EXTRACTED
            )
            pc.error_message = None
            db.add(pc)
            db.commit()
        except ExplainNotAvailableError as exc:
            live_stream.abort_session(pc.id, mode, cancelled=False)
            # A tier flip between the endpoint check and here — sanitized message.
            logger.info("Explain not available generating audio for pc_id=%s: %s", pc.id, exc)
            file_crud.mark_failed(db, pc, str(exc))
        except ModelUnavailableError as exc:
            live_stream.abort_session(pc.id, mode, cancelled=False)
            logger.exception("TTS engine unavailable for pc_id=%s", pc.id)
            file_crud.mark_failed(db, pc, str(exc))  # already short + actionable
        except Exception:  # noqa: BLE001 - sanitize everything else, never re-raise
            live_stream.abort_session(pc.id, mode, cancelled=False)
            logger.exception("Audio generation failed for pc_id=%s (mode=%s)", pc.id, mode)
            file_crud.mark_failed(db, pc, _GENERIC_FAILURE)
        finally:
            # A job that failed must not leave a bar frozen part-way; one that
            # succeeded keeps its duration so the UI can report how long it
            # took instead of discarding the number the moment it matters.
            job_progress.discard_if_unfinished(pc.id)


def _has_extracted_text(pc: ProcessedContent) -> bool:
    """True when the record has text to speak / derive summary or explanation from."""
    return bool(pc.extracted_text and pc.extracted_text.strip())
