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
    PROJECT_NAME: str = "VoxMind — Auth & User Management"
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
