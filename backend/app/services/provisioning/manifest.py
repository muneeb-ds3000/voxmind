"""The model manifest (Impl. Ref. §7.3) — per-tier registry of what to install.

This is the "small manifest file the app ships with": for each tier, the exact
set of model artifacts, their source, approximate size, and (for direct-URL
downloads) a checksum. The download manager reads it to fetch **only the selected
tier's** weights; the setup endpoints read it to show total size up front and to
report per-artifact readiness.

Two flavors of entry:

* **Weights** (``OLLAMA`` / ``HF`` / ``URL``) — the download manager fetches these.
  Ollama and Hugging Face verify their own artifact integrity, so ``sha256`` is
  only carried for raw ``URL`` downloads (none today; the field is ready for them).
* **Prerequisites** (``PIP`` / ``SYSTEM``) — the app does NOT install these (the
  v1 scope decision); it reports them with the exact command so the user can.

Model identifiers here are kept in lock-step with the engine wrappers that load
them (``tts/piper.py``, ``tts/kokoro.py``, ``tts/chatterbox.py``, the Ollama tags
in ``config``), so there is a single source of truth per model. Sizes are
approximate download sizes for the up-front total (§7.3) and are confirmed at
build time — the same "confirm once at build" discipline used for the model tags.
"""

from __future__ import annotations

import enum
from dataclasses import dataclass

from app.core.config import settings
from app.core.tiers.tier import Tier
from app.services.models.registry import PUNKT_DOWNLOAD_COMMAND
# Chatterbox and Piper wrappers still exist, but nothing downloads them any
# more — Kokoro is the voice on every tier — so they are not imported here.
from app.services.audio.tts import kokoro as _kokoro


class ArtifactKind(str, enum.Enum):
    """How an artifact is obtained. The first three are downloadable weights the
    manager fetches; the last two are prerequisites it only reports."""

    OLLAMA = "OLLAMA"   # Gemma via the local Ollama server (`ollama pull <tag>`)
    HF = "HF"           # Hugging Face repo snapshot (self-verifying)
    URL = "URL"         # direct download (verified against `sha256`)
    PADDLE = "PADDLE"   # PaddleOCR's own det/rec/cls models (it fetches them itself)
    PIP = "PIP"         # Python package — reported, not installed (v1 scope)
    SYSTEM = "SYSTEM"   # system binary — reported, not installed (v1 scope)


_DOWNLOADABLE = frozenset(
    {ArtifactKind.OLLAMA, ArtifactKind.HF, ArtifactKind.URL, ArtifactKind.PADDLE}
)


@dataclass(frozen=True)
class Artifact:
    """One entry in a tier's install set."""

    name: str                       # short stable id, e.g. "gemma3-12b"
    label: str                      # human label for the setup UI
    task: str                       # informational role: OCR / IMAGE / TEXT / TTS
    kind: ArtifactKind
    identifier: str                 # ollama tag / HF repo / URL / import name / binary
    approx_size_mb: int             # for the up-front total (0 for prerequisites)
    install_hint: str | None = None  # PIP/SYSTEM: the exact command to run
    sha256: str | None = None       # URL kind only (integrity check)
    # HF kind only. True  -> materialize real files under MODELS_DIR/weights/<name>
    #                        (for engines that load from a FILE PATH, e.g. Piper).
    # False -> leave them in the shared HF cache, which `config` already points
    #          inside MODELS_DIR (for engines that load by REPO ID and expose no
    #          cache argument, e.g. Kokoro and Chatterbox).
    local_files: bool = False

    @property
    def downloadable(self) -> bool:
        """True if the download manager fetches this (weights), not just reports it."""
        return self.kind in _DOWNLOADABLE


# PaddleOCR's detection/recognition/angle models. Unlike the pip package above
# these are WEIGHTS: PaddleOCR downloads them itself on first use, which would
# otherwise leave a Tier A/B machine needing the network after setup reported
# success (§2.2's offline principle). Declaring them here makes the setup flow
# pre-fetch them into MODELS_DIR and count them in the up-front size total.
_PADDLE_MODELS = Artifact(
    name="paddleocr-models",
    label="PaddleOCR detection + recognition models",
    task="OCR",
    kind=ArtifactKind.PADDLE,
    identifier="paddleocr-models",   # resolved by the engine's model_dirs()
    approx_size_mb=16,
)

# Prerequisites shared by Tiers A and B (both use PaddleOCR + a local Ollama/Gemma).
_PADDLE_PIP = Artifact(
    name="paddleocr",
    label="PaddleOCR + PaddlePaddle (OCR engine)",
    task="OCR",
    kind=ArtifactKind.PIP,
    identifier="paddleocr",
    approx_size_mb=0,
    install_hint="pip install paddleocr paddlepaddle",
)
_OLLAMA_PIP = Artifact(
    name="ollama-python",
    label="Ollama Python client",
    task="TEXT",
    kind=ArtifactKind.PIP,
    identifier="ollama",
    approx_size_mb=0,
    install_hint="pip install ollama",
)
_OLLAMA_SYSTEM = Artifact(
    name="ollama-server",
    label="Ollama runtime (local LLM server)",
    task="TEXT",
    kind=ArtifactKind.SYSTEM,
    identifier="ollama",
    approx_size_mb=0,
    install_hint="Install Ollama from https://ollama.com, then run `ollama serve`",
)

# Kokoro is shared by Tiers A and B — §8.6's "one role, two levels": Tier B's
# primary voice, and Tier A's fallback whenever that machine has no usable GPU
# (16 GB laptops with integrated graphics are common, §6.3). Tier A therefore
# ships BOTH voices: without Kokoro a CPU-only Tier A machine would download
# Chatterbox it cannot run and have no working voice at all.
_KOKORO_MODEL = Artifact(
    name="kokoro",
    label="Kokoro-82M — neural voice",
    task="TTS",
    kind=ArtifactKind.HF,
    identifier=_kokoro.MODEL_REPO,
    approx_size_mb=350,
)
_KOKORO_PIP = Artifact(
    name="kokoro-pip",
    label="Kokoro TTS package",
    task="TTS",
    kind=ArtifactKind.PIP,
    identifier="kokoro",
    approx_size_mb=0,
    install_hint="pip install kokoro soundfile",
)
# Kokoro's grapheme-to-phoneme stage (misaki) loads this spaCy model and will
# pip-install it AT RUNTIME on first use if absent — a hidden network fetch that
# would break the offline promise (§2.2) and the "the app never runs pip" scope
# decision (§12.6). Surfaced here so setup installs it deliberately instead.
_KOKORO_SPACY = Artifact(
    name="kokoro-spacy-model",
    label="spaCy en_core_web_sm (Kokoro text processing)",
    task="TTS",
    kind=ArtifactKind.PIP,
    identifier="en_core_web_sm",
    approx_size_mb=0,
    install_hint="python -m spacy download en_core_web_sm",
)


# The manifest. Each tier lists its downloadable weights first, then the pip/system
# prerequisites the app reports but does not install.
TIER_MANIFEST: dict[Tier, list[Artifact]] = {
    Tier.A: [
        Artifact(
            name="gemma3-12b",
            label="Gemma 3 12B — vision+text LLM (OCR-fallback, image, summarize, explain)",
            task="IMAGE/TEXT",
            kind=ArtifactKind.OLLAMA,
            identifier=settings.OLLAMA_MODEL_TIER_A,
            approx_size_mb=8100,
        ),
        # Kokoro is now the voice on every tier, so Chatterbox (3050 MB) is no
        # longer downloaded at all: its library caps generation at 1000 tokens
        # (~40s of audio) with no way to raise it, which silently truncated
        # anything longer. See registry._TTS_PRIMARY for the measurements.
        _KOKORO_MODEL,
        _PADDLE_MODELS,
        _PADDLE_PIP,
        _OLLAMA_PIP,
        _OLLAMA_SYSTEM,
        _KOKORO_PIP,
        _KOKORO_SPACY,
    ],
    Tier.B: [
        Artifact(
            name="gemma3-4b",
            label="Gemma 3 4B — multimodal LLM (image, summarize, explain)",
            task="IMAGE/TEXT",
            kind=ArtifactKind.OLLAMA,
            identifier=settings.OLLAMA_MODEL_TIER_B,
            approx_size_mb=3300,
        ),
        _KOKORO_MODEL,
        _PADDLE_MODELS,
        _PADDLE_PIP,
        _OLLAMA_PIP,
        _OLLAMA_SYSTEM,
        _KOKORO_PIP,
        _KOKORO_SPACY,
    ],
    Tier.C: [
        # Kokoro rather than Piper: one voice on every tier means the product
        # sounds the same everywhere, and the tier decides how fast it is, not
        # who reads to you. Kokoro stays faster than real-time on CPU (~0.59
        # measured), so it is viable without a GPU — which is the whole reason
        # a single engine is possible.
        _KOKORO_MODEL,
        Artifact(
            name="pytesseract-pip",
            label="pytesseract (Tesseract Python binding)",
            task="OCR",
            kind=ArtifactKind.PIP,
            identifier="pytesseract",
            approx_size_mb=0,
            install_hint="pip install pytesseract",
        ),
        Artifact(
            name="tesseract-system",
            label="Tesseract 5 OCR engine",
            task="OCR",
            kind=ArtifactKind.SYSTEM,
            identifier="tesseract",
            approx_size_mb=0,
            install_hint=(
                "Install Tesseract 5 (Windows: the UB-Mannheim installer; "
                "Linux/macOS: your package manager)"
            ),
        ),
        _KOKORO_PIP,
        _KOKORO_SPACY,
        Artifact(
            name="sumy-pip",
            label="sumy extractive summarizer (+ NLTK)",
            task="TEXT",
            kind=ArtifactKind.PIP,
            identifier="sumy",
            approx_size_mb=0,
            install_hint="pip install sumy nltk",
        ),
        Artifact(
            name="nltk-punkt",
            label="NLTK 'punkt' sentence tokenizer data (for sumy)",
            task="TEXT",
            kind=ArtifactKind.PIP,
            identifier="nltk:punkt",   # special-cased in the readiness check
            approx_size_mb=0,
            # Shared with the runtime error in `registry` so the two can't drift.
            install_hint=PUNKT_DOWNLOAD_COMMAND,
        ),
    ],
    # Below the 4 GB floor (§6.7): nothing is guaranteed to run, so no install set.
    Tier.BELOW_MIN: [],
}


def artifacts_for(tier: Tier) -> list[Artifact]:
    """Every manifest entry for a tier (weights + prerequisites)."""
    return TIER_MANIFEST.get(tier, [])


def weights_for(tier: Tier) -> list[Artifact]:
    """Only the downloadable weights for a tier (what the manager fetches)."""
    return [a for a in artifacts_for(tier) if a.downloadable]


def total_download_mb(tier: Tier) -> int:
    """Sum of the approximate download sizes for a tier's weights (§7.3)."""
    return sum(a.approx_size_mb for a in weights_for(tier))
