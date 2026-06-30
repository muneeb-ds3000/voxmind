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
