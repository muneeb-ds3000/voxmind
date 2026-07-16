"""Audio Generation module (Impl. Ref. §2.3 / §8.6, FR-14–FR-17).

Takes the user-selected output-mode text (Full Text / Summarize / Explain),
converts it to speech with a tier-appropriate TTS engine, persists a WAV file,
and records the one-to-one ``GeneratedAudio`` — the last remaining core ERD
entity. Playback and download endpoints serve the persisted audio.

Pieces (built in the reference's order):
* ``tts/``        — the ``TTSEngine`` protocol + per-tier engine wrappers and the
                    ``factory`` implementing the §8.6 selection/fallback table.
* ``audio_file``  — segment long text, synthesize per segment, concatenate, write
                    the WAV (stdlib ``wave`` — no encoder needed), compute duration,
                    and manage the per-user audio storage paths.
* ``output_mode`` — the ``OutputModeController``: picks the source text for the
                    chosen mode, generating (and storing) the summary/explanation
                    on demand via the Text Understanding pure functions.
* ``pipeline``    — the ``run_audio_generation`` BackgroundTask + status
                    transitions + one-to-one upsert + honest failure handling.

Reuses the shared model runtime (``app.services.models`` + ``app.core.tiers``)
and the Text Understanding pure functions unchanged; runtime makes zero network
calls (TTS synthesis is entirely local — the offline principle holds).
"""

from __future__ import annotations
