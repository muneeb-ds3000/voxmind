"""Text-to-speech engines (``AudioGenerator`` — §10.2, §8.6).

* ``base``       — the ``TTSEngine`` protocol and the ``AudioData`` value type
                   (mono 16-bit PCM + sample rate) every engine returns.
* ``piper``      — Tier C (pure-CPU ONNX, tiny).
* ``kokoro``     — Tier B, and the Tier A CPU-only fallback.
* ``chatterbox`` — Tier A + usable GPU (premium voice; needs PyTorch + CUDA).
* ``factory``    — ``get_tts_engine(tier, gpu_usable)`` implementing the locked
                   selection/fallback table (§8.6).

Each engine wrapper is the single place that its TTS package's API and voice-model
id are confirmed/adjusted at build time (the same discipline as the Ollama tags —
Audio brief Gap note 9). All package imports are lazy, so importing these modules
(and the factory) never requires the TTS packages to be installed — the whole test
suite runs model-free with a fake engine.
"""

from __future__ import annotations
