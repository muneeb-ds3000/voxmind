"""Application configuration.

Loaded from the environment (and a local ``.env`` file) via pydantic-settings.

Security rule (brief / Impl. Reference §5.8): there is **no insecure default**
for ``SECRET_KEY``. If it is missing or blank the app raises on startup rather
than silently signing tokens with a guessable key.
"""

from __future__ import annotations

from functools import lru_cache

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=True,
        extra="ignore",
    )

    # --- Identity -----------------------------------------------------------
    PROJECT_NAME: str = "VoxMind — Multimodal Content Understanding & Audio Generation"
    API_PREFIX: str = "/api"

    # --- Security (REQUIRED, no default) ------------------------------------
    # The app refuses to start if this is unset. Generate locally with:
    #   python -c "import secrets; print(secrets.token_urlsafe(32))"
    SECRET_KEY: str

    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60

    # --- Database -----------------------------------------------------------
    # SQLite for local-first v1; schema kept Postgres-portable. Switch to
    # Postgres by changing ONLY this URL.
    DATABASE_URL: str = "sqlite:///./voxmind.db"

    # --- CORS ---------------------------------------------------------------
    # Stored as a raw string to avoid pydantic-settings' JSON decoding of
    # complex types; parsed to a list via ``cors_origins`` below.
    BACKEND_CORS_ORIGINS: str = "http://localhost:3000"

    # --- File storage (Document Input module) -------------------------------
    # Private, per-user storage root. Files live on disk under this directory
    # and are NEVER served as public/static assets (SRS 2.4.6 / 2.4.7) — raw
    # bytes are only ever reachable through authenticated endpoints. Gitignored
    # alongside the .db file so uploads are never committed.
    STORAGE_DIR: str = "./storage"

    # Reject uploads larger than this (SRS 2.3.2 file validation). The SRS says
    # "within acceptable limits"; 50 MB is the chosen default, configurable.
    MAX_UPLOAD_SIZE_MB: int = 50

    # A PDF whose average extractable characters-per-page falls below this is
    # treated as a scanned/image PDF and routed to OCR (PENDING_OCR) instead of
    # being extracted here. The Impl. Reference routes scanned PDFs to OCR but
    # gives no cutoff; 10 is the chosen default, configurable.
    SCANNED_PDF_MIN_CHARS_PER_PAGE: int = 10

    # --- Profile pictures (§5.12) -------------------------------------------
    # Uploads are re-encoded to a square PNG under STORAGE_DIR/avatars/{user_id}/
    # and served only through an authenticated endpoint. Small by design: an
    # avatar is fetched on nearly every render, and the initials fallback means a
    # picture is never required. No remote lookup (e.g. Gravatar) is performed —
    # hashing a user's email to a third party on every page load would be a second
    # network exception beyond the documented OTP one (§5.9), and a recurring one.
    AVATAR_MAX_UPLOAD_KB: int = 5120          # reject the raw upload above this
    AVATAR_MAX_PX: int = 256                  # stored square edge length
    AVATAR_MAX_DECODED_PIXELS: int = 40_000_000   # decompression-bomb ceiling

    # --- Tier system (Image Understanding module — Impl. Ref. §6/§7) --------
    # Force a hardware tier instead of auto-detecting. Accepts "A" / "B" / "C" /
    # "D" (or "BELOW_MIN"); leave unset for auto-detection (§7.2 manual override).
    TIER_OVERRIDE: str | None = None

    # Dev/test escape hatch to force the "usable GPU" modifier (§6.3) instead of
    # probing it — the counterpart to TIER_OVERRIDE for the one signal that is a
    # hardware modifier, not a tier gate. Accepts "on"/"off" (also true/false,
    # 1/0, yes/no); leave unset for auto-detection. Its only effect is on the
    # GPU-gated fallback choices (e.g. Tier A TTS: Chatterbox on GPU vs Kokoro on
    # the CPU-only path), so a GPU machine can exercise the CPU fallback path.
    GPU_OVERRIDE: str | None = None

    # --- Model provisioning / first-run setup (Impl. Ref. §7.1–7.4) ---------
    # Root for locally-downloaded model WEIGHTS (Hugging Face snapshots, Piper
    # voices) and the small provisioning state file that records the selected
    # install tier. Gitignored (``/models``) alongside NLTK_DATA_DIR below, so
    # nothing here is ever committed. The download manager fetches ONLY the
    # selected tier's weights into this directory (§7.3); Ollama-hosted models
    # (Gemma) live in Ollama's own store, not here.
    MODELS_DIR: str = "./models"

    # --- Ollama / Gemma (model runtime — Impl. Ref. §7, §8.1) ----------------
    # The ONLY network endpoint the app ever talks to is this LOCAL Ollama
    # server (localhost). No cloud APIs — the offline principle is preserved.
    OLLAMA_HOST: str = "http://localhost:11434"
    # Multimodal local VLMs via Ollama: Gemma 4 12B on Tier A (text + image
    # description + OCR fallback), Qwen 3.5 4B on Tier B, and Qwen 3.5 2B
    # (Q4_K_M) on Tier C. Tier D has no VLM.
    OLLAMA_MODEL_TIER_A: str = "gemma4:12b-it-q4_K_M"
    OLLAMA_MODEL_TIER_B: str = "qwen3.5:4b-q4_K_M"
    OLLAMA_MODEL_TIER_C: str = "qwen3.5:2b-q4_K_M"

    # Context window per request. Leaving ``num_ctx`` unset lets Ollama allocate
    # massive default KV caches (e.g. 131K–256K), pushing weights onto CPU.
    # Pinning per-device fixed num_ctx via RuntimeProfile avoids reload thrashing
    # while fitting each machine cleanly.
    OLLAMA_NUM_CTX: int = 16384
    OLLAMA_NUM_CTX_TIER_A: int = 32768
    OLLAMA_NUM_CTX_TIER_C: int = 8192
    OLLAMA_NUM_CTX_OVERRIDE: int | None = None
    OLLAMA_KEEP_ALIVE_OVERRIDE: str | None = None
    OLLAMA_KV_CACHE_QUANTIZED: bool | None = None
    OLLAMA_DYNAMIC_NUM_CTX: bool = False
    VISION_MAX_IMAGE_EDGE: int = 1280
    OLLAMA_MODELS_CACHE_TTL_SECONDS: float = 10.0
    MEDIA_TOKEN_EXPIRE_SECONDS: int = 300

    # --- Direct llama-server.exe Engine (B1) & Quantization Profile (B5) ----
    # "ollama" (default) or "llama_server" (direct llama.cpp server using
    # Ollama's already-pulled GGUF blobs with KV prompt-prefix reuse & optional
    # speculative decoding).
    LLM_ENGINE: str = "ollama"
    LLAMA_SERVER_HOST: str = "http://127.0.0.1:11435"
    LLAMA_SERVER_BIN: str | None = None
    OLLAMA_MODELS_DIR: str | None = None
    LLAMA_SERVER_SPECULATIVE_DRAFT_MODEL: str | None = None
    # Quantization profile for CPU-bandwidth-bound Tier B/C laptops:
    # "standard" (Q4_K_M) | "compact" (Q4_K_S / IQ4_XS when available)
    OLLAMA_QUANT_PROFILE: str = "standard"

    # --- Dedicated CPU Vision Engine (B3) & Triage (A5) ---------------------
    VISION_CPU_MODEL: str = "moondream:latest"
    VISION_CPU_FAST_ENABLED: bool = True
    VISION_TEXT_TRIAGE_ENABLED: bool = True

    # --- Audio Opus Storage Compression (A2) & Piper Turbo (B4) -------------
    # When True, finished long audiobooks (> 120s) are stored as OGG/Opus
    # (~8x smaller than WAV) while keeping short clips / test mocks WAV-safe.
    AUDIO_COMPRESS_OPUS: bool = False
    AUDIO_OPUS_MIN_DURATION_SECONDS: float = 120.0
    PIPER_TURBO_VOICE_ID: str = "en_US-lessac-medium"
    PIPER_TURBO_ONNX_URL: str = (
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/"
        "en/en_US/lessac/medium/en_US-lessac-medium.onnx"
    )
    PIPER_TURBO_CONFIG_URL: str = (
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/"
        "en/en_US/lessac/medium/en_US-lessac-medium.onnx.json"
    )

    # --- Local MiniLM INT8 ONNX Embeddings (A8) -----------------------------
    EMBEDDING_MODEL_ID: str = "all-MiniLM-L6-v2-int8"
    EMBEDDING_ONNX_URL: str = (
        "https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main/"
        "onnx/model_quantized.onnx"
    )
    EMBEDDING_VOCAB_URL: str = (
        "https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main/vocab.txt"
    )

    # --- Fast Local Moonshine ONNX STT (B2) ---------------------------------
    STT_PREFERRED_ENGINE: str = "auto"  # "auto" | "moonshine" | "faster_whisper" | "windows"
    MOONSHINE_ENCODER_URL: str = (
        "https://huggingface.co/onnx-community/moonshine-tiny-ONNX/resolve/main/"
        "onnx/encoder_model_quantized.onnx"
    )
    MOONSHINE_DECODER_URL: str = (
        "https://huggingface.co/onnx-community/moonshine-tiny-ONNX/resolve/main/"
        "onnx/decoder_model_merged_quantized.onnx"
    )
    MOONSHINE_TOKENIZER_URL: str = (
        "https://huggingface.co/onnx-community/moonshine-tiny-ONNX/resolve/main/"
        "tokenizer.json"
    )

    # How long Ollama keeps the model resident after a call. A cold load costs
    # 15-26 s, which was being paid again on every operation; holding the model
    # makes Summarize -> Explain -> Refine feel immediate.
    #
    # This is in tension with sequential model loading (Impl. Ref. §6.4), so it
    # is deliberately short rather than indefinite: the weights (8.1 GB at Tier
    # A) coexist with Chatterbox (~3.1 GB) inside 16 GB, but a machine that is
    # tighter than its tier assumes can set this to "0" to restore strict
    # one-model-at-a-time behavior.
    OLLAMA_KEEP_ALIVE: str = "25m"

    # Kokoro TTS execution device ("auto", "cpu", or "cuda").
    # "auto" selects CUDA when a usable GPU is present and automatically evicts
    # CUDA TTS pipelines before Tier-A 12B VRAM-heavy Ollama calls.
    KOKORO_DEVICE: str = "auto"

    # Kokoro ONNX GPU/CPU accelerator (optional hardware runtime + parallel CPU).
    KOKORO_BACKEND: str = "auto"  # "auto" | "onnx" | "pytorch"
    KOKORO_ONNX_PRECISION: str = "fp32"  # "fp32" | "fp16" | "int8"
    KOKORO_ONNX_FP32_URL: str = (
        "https://github.com/thewh1teagle/kokoro-onnx/releases/download/"
        "model-files-v1.0/kokoro-v1.0.onnx"
    )
    KOKORO_ONNX_FP16_URL: str = (
        "https://github.com/thewh1teagle/kokoro-onnx/releases/download/"
        "model-files-v1.0/kokoro-v1.0.fp16.onnx"
    )
    KOKORO_ONNX_INT8_URL: str = (
        "https://github.com/thewh1teagle/kokoro-onnx/releases/download/"
        "model-files-v1.0/kokoro-v1.0.int8.onnx"
    )
    KOKORO_ONNX_VOICES_URL: str = (
        "https://github.com/thewh1teagle/kokoro-onnx/releases/download/"
        "model-files-v1.0/voices-v1.0.bin"
    )

    # --- OCR language scope (§12.7 — v1 is English-only, by design) ---------
    # VoxMind v1 is English end-to-end: OCR reads English, the Summarize/Explain
    # prompts are English, and every tier's TTS voice is an English voice. This
    # setting exists so the OCR stage is not *hardcoded* to English — pointing it
    # at another language is a config change, not a code change — but shipping a
    # non-English value alone does NOT make the pipeline multilingual: the audio
    # would still be read by an English voice. Extra Tesseract language packs are
    # deliberately not installed (see §12.7).
    #
    # Value is engine-specific: Tesseract uses ISO 639-2 codes ("eng", "fra", and
    # "eng+fra" for multiple), PaddleOCR uses its own short codes ("en", "fr").
    # The Paddle equivalent is derived from this where a mapping is known.
    OCR_LANG: str = "eng"

    # --- OCR quality check (FR-08, §2.3.8/§3.2) -----------------------------
    # "Meaningful text" heuristic (the docs require it but give no metric — this
    # concrete, configurable heuristic is an implementation decision). OCR text
    # is useful iff it clears ALL of these gates.
    OCR_MIN_CHARS: int = 15                  # minimum non-whitespace-trimmed length
    OCR_MIN_WORDS: int = 3                    # minimum whitespace-separated tokens
    OCR_MIN_ALNUM_RATIO: float = 0.5         # alphanumeric / non-whitespace chars
    OCR_MIN_CONFIDENCE: float = 60.0         # only when the engine reports it (0–100)

    # --- Mathematical notation detect-and-warn (§12.7) ----------------------
    # Equation OCR is OUT OF SCOPE (§12.7): neither Tesseract nor PaddleOCR nor
    # the Gemma VLM reliably transcribes 2-D math, and even perfect LaTeX would
    # still be read aloud symbol-by-symbol without a math-to-speech layer. Rather
    # than fail silently, content that looks equation-dense is FLAGGED so the UI
    # can warn — the same "declare what we can't do" posture as the Tier C image
    # sentinel and the Explain-unavailable rejection.
    #
    # A "strong" symbol (∫ ∑ √ ≤ ± ², a LaTeX command, …) is rare in prose, so a
    # small count is enough on its own; the density gate catches equation-heavy
    # text built only from ASCII operators. The docs give no metric — these are
    # the chosen, configurable defaults.
    MATH_MIN_STRONG_SYMBOLS: int = 2      # strong indicators before flagging
    MATH_MIN_DENSITY: float = 0.06        # math chars / non-whitespace chars
    MATH_MIN_CHARS: int = 30              # ignore very short text (noise)

    # --- Scanned PDF -------------------------------------------------------
    # DPI to rasterize scanned/image-PDF pages before OCR (PyMuPDF). Higher =
    # sharper glyphs but slower/larger; 200 is a good default, configurable.
    SCANNED_PDF_DPI: int = 200

    # --- Text Understanding module (Impl. Ref. §8.3/§8.4/§12.3) -------------
    # Chunking for the LLM (Gemma) Summarize/Explain path. Gemma's large context
    # window means most documents are a single chunk (§8.7); text longer than
    # TEXT_MAX_CHUNK_CHARS is split on sentence/paragraph boundaries with a small
    # overlap so context is preserved across chunks. The reference mandates
    # chunking but gives no numbers (§8.7) — these are the chosen defaults.
    TEXT_MAX_CHUNK_CHARS: int = 12000        # split text longer than this before the LLM
    TEXT_CHUNK_OVERLAP_CHARS: int = 200      # small overlap to preserve cross-chunk context

    # Tier C extractive summarizer (sumy) — no AI model, pure sentence ranking
    # (§8.3). The reference locks `sumy` for Tier C but not the algorithm or the
    # target length; these are the chosen, configurable defaults.
    SUMY_ALGORITHM: str = "lexrank"          # "lexrank" | "textrank"
    SUMY_SENTENCE_RATIO: float = 0.3         # keep ~30% of the sentences
    SUMY_MIN_SENTENCES: int = 3
    SUMY_MAX_SENTENCES: int = 40
    # Project-local NLTK data dir for sumy's `punkt` tokenizer, pulled once at
    # setup (runtime stays offline). Gitignored alongside ./models.
    NLTK_DATA_DIR: str = "./models/nltk"

    # --- Refinement conversation (§12.9) ------------------------------------
    # Keeping the prompt bounded as a thread grows. Earlier turn RESULTS are never
    # replayed (each was superseded by the next, and the current version is passed
    # in full), so only the instructions accumulate — a few dozen characters each
    # rather than a whole document. These caps bound even that.
    #
    # The original source is re-sent every turn to stop the model drifting off its
    # own previous output; on a very long document it is truncated to this budget,
    # which is a partial anchor but still far better than none.
    REFINE_SOURCE_ANCHOR_CHARS: int = 12000   # of the original text, per turn
    REFINE_MAX_HISTORY_TURNS: int = 12        # most recent instructions replayed
    REFINE_MAX_INSTRUCTION_CHARS: int = 500   # per instruction, request-validated

    # --- Audio Generation module (Impl. Ref. §2.3/§8.6, brief) --------------
    # Generated audio lives, per user, under STORAGE_DIR/{AUDIO_STORAGE_SUBDIR}/
    # {user_id}/{processed_content_id}/{mode}.wav — private, gitignored like the
    # rest of STORAGE_DIR, and never served as a public/static asset.
    AUDIO_STORAGE_SUBDIR: str = "audio"      # under STORAGE_DIR
    # WAV is the v1 format: universal, dependency-free, needs no encoder (FR-17).
    AUDIO_FORMAT: str = "wav"
    # TTS engines have practical per-call length limits, so long source text is
    # split into segments no larger than this (on sentence boundaries), each
    # synthesized separately and concatenated into one continuous file.
    # 600 chars (~3-5 sentences) ensures fast, responsive progress reporting and
    # optimal token context across all hardware tiers (Tier A GPU, Tier B/C CPU).
    TTS_MAX_CHARS_PER_SEGMENT: int = 600

    # --- History Management module (Impl. Ref. §2.3/§10.1, brief) -----------
    # The history page is a reverse-chronological, paginated list. The docs
    # specify the list but no page size (FR-20); these are the chosen defaults.
    # A request may ask for more than the max — the endpoint CAPS ``limit`` at
    # HISTORY_MAX_PAGE_SIZE rather than rejecting it.
    HISTORY_DEFAULT_PAGE_SIZE: int = 20
    HISTORY_MAX_PAGE_SIZE: int = 100

    # --- OTP email verification (frontend brief §7, §12.1) ------------------
    # The ONE documented exception to the offline principle (Impl. Ref. §5.9):
    # supervisor-mandated email verification, scoped to exactly three flows —
    # signup verification, forgot password, and change password. It moves one
    # email address and one six-digit code; no document content ever leaves the
    # device. Every AI stage remains local.
    #
    # Demo safety net (brief §7.2): with AUTH_OTP_ENABLED=false, signup marks the
    # account verified immediately and the OTP screens are skipped entirely, so a
    # room with no working network can still create accounts live.
    AUTH_OTP_ENABLED: bool = True
    # "smtp" sends real mail; "console" writes the code to the log and to
    # OTP_CONSOLE_FILE, so the real screens are fully demonstrable offline.
    OTP_DELIVERY: str = "smtp"
    OTP_CONSOLE_FILE: str = "./storage/otp_codes.log"

    OTP_LENGTH: int = 6
    OTP_TTL_MINUTES: int = 10
    OTP_MAX_ATTEMPTS: int = 5
    OTP_RESEND_COOLDOWN_SECONDS: int = 60
    OTP_LOCKOUT_MINUTES: int = 15

    # --- SMTP (only used when OTP_DELIVERY="smtp") --------------------------
    SMTP_HOST: str = "localhost"
    SMTP_PORT: int = 587
    SMTP_USER: str = ""
    SMTP_PASSWORD: str = ""
    SMTP_FROM: str = "VoxMind <no-reply@voxmind.local>"
    SMTP_STARTTLS: bool = True
    SMTP_TIMEOUT_SECONDS: int = 15

    # --- Rate limiting (in-process; no Redis — local-first) -----------------
    # Guards the public/unauthenticated surface: OTP issuance and the contact
    # form. Windows are per-identity (email or client IP).
    OTP_RATE_LIMIT_PER_HOUR: int = 10
    CONTACT_RATE_LIMIT_PER_HOUR: int = 5

    # --- Contact form (frontend brief §5.4, §12.2) --------------------------
    CONTACT_MESSAGE_MAX_LENGTH: int = 2000

    @field_validator("OTP_DELIVERY")
    @classmethod
    def _known_delivery_mode(cls, v: str) -> str:
        mode = v.strip().lower()
        if mode not in ("smtp", "console"):
            raise ValueError('OTP_DELIVERY must be "smtp" or "console".')
        return mode

    @field_validator("SECRET_KEY")
    @classmethod
    def _secret_key_must_be_set(cls, v: str) -> str:
        if not v or not v.strip():
            raise ValueError(
                "SECRET_KEY is required and must not be blank. "
                'Generate one with: python -c "import secrets; '
                "print(secrets.token_urlsafe(32))\" and put it in backend/.env"
            )
        return v

    @property
    def cors_origins(self) -> list[str]:
        """Allowed frontend origins as a clean list."""
        return [o.strip() for o in self.BACKEND_CORS_ORIGINS.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    """Cached settings accessor (instantiated once per process)."""
    return Settings()


# Module-level singleton. Importing this module fails fast if SECRET_KEY is
# missing — which is exactly what we want on startup.
settings = get_settings()


def _point_hf_cache_at_models_dir() -> None:
    """Keep Hugging Face downloads inside ``MODELS_DIR`` (Impl. Ref. §7.3/§7.4).

    The Kokoro and Chatterbox loaders fetch their own weights through
    ``huggingface_hub`` and expose **no** ``cache_dir`` argument, so the only way
    to control where those land is the ``HF_HOME`` environment variable. Without
    this the setup flow would download to ``MODELS_DIR`` while the engines read
    from ``~/.cache/huggingface`` — two copies, and "download once at setup"
    silently wouldn't hold.

    ``huggingface_hub`` reads this at import time, so it is set here: ``config``
    is the earliest module every other one depends on. ``setdefault`` means an
    explicitly-exported ``HF_HOME`` still wins (developer override).
    """
    import os
    from pathlib import Path

    os.environ.setdefault(
        "HF_HOME", str((Path(settings.MODELS_DIR) / "hf").resolve())
    )
    # Prevent slow network telemetry/probing on unauthenticated requests
    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
    os.environ.setdefault("HF_HUB_ENABLE_HF_TRANSFER", "0")


_point_hf_cache_at_models_dir()
