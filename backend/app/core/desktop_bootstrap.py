"""Zero-configuration desktop runtime bootstrapper for packaged/consumer launches.

Ensures that end-users can launch VoxMind without manually creating `.env` files,
generating `SECRET_KEY`, running `alembic upgrade head`, or setting directory paths.
Must execute BEFORE importing `app.core.config` / `app.main` so Pydantic Settings
reads the resolved environment variables on first initialization.
"""

from __future__ import annotations

import os
import secrets
import shutil
import sys
from pathlib import Path
from urllib.parse import urlparse

from alembic import command as alembic_command
from alembic.config import Config as AlembicConfig


def resolve_desktop_data_dir() -> Path:
    """Return the writable per-user AppData directory for database, files, and models."""
    explicit = os.environ.get("VOXMIND_DATA_DIR", "").strip()
    if explicit:
        return Path(explicit).expanduser().resolve()

    if sys.platform == "win32":
        local_app_data = os.environ.get("LOCALAPPDATA", "").strip()
        base = (
            Path(local_app_data)
            if local_app_data
            else (Path.home() / "AppData" / "Local")
        )
        return (base / "VoxMind").resolve()

    if sys.platform == "darwin":
        return (Path.home() / "Library" / "Application Support" / "VoxMind").resolve()

    xdg_data = os.environ.get("XDG_DATA_HOME", "").strip()
    base = Path(xdg_data).expanduser() if xdg_data else (Path.home() / ".local" / "share")
    return (base / "voxmind").resolve()


def ensure_secret_key(data_dir: Path) -> str:
    """Return a persistent per-install JWT signing key stored inside ``data_dir``."""
    data_dir.mkdir(parents=True, exist_ok=True)
    key_file = data_dir / "secret.key"
    if key_file.is_file():
        existing = key_file.read_text(encoding="utf-8").strip()
        if existing:
            return existing

    generated = secrets.token_urlsafe(48)
    key_file.write_text(generated, encoding="utf-8")
    if sys.platform != "win32":
        try:
            key_file.chmod(0o600)
        except OSError:
            pass
    return generated


def build_desktop_cors_origins(frontend_origin: str | None) -> str:
    """Build comma-separated CORS origins allowing localhost and 127.0.0.1 variants."""
    candidates: list[str] = []
    if frontend_origin and frontend_origin.strip():
        clean = frontend_origin.strip().rstrip("/")
        candidates.append(clean)
        parsed = urlparse(clean)
        host = parsed.hostname
        if host in ("localhost", "127.0.0.1") and parsed.scheme:
            alt_host = "127.0.0.1" if host == "localhost" else "localhost"
            port_part = f":{parsed.port}" if parsed.port else ""
            candidates.append(f"{parsed.scheme}://{alt_host}{port_part}")

    if not candidates:
        candidates = ["http://localhost:3000", "http://127.0.0.1:3000"]

    return ",".join(dict.fromkeys(candidates))


def configure_desktop_environment(
    data_dir: Path | None = None,
    *,
    frontend_origin: str | None = None,
    ollama_host: str | None = None,
    ollama_bin: str | None = None,
    overwrite_existing: bool = True,
) -> Path:
    """Create desktop storage directories and populate environment variables."""
    resolved = (data_dir.expanduser().resolve() if data_dir else resolve_desktop_data_dir())
    storage_dir = (resolved / "storage").resolve()
    models_dir = (resolved / "models").resolve()
    nltk_dir = (models_dir / "nltk").resolve()
    logs_dir = (resolved / "logs").resolve()
    db_file = (resolved / "voxmind.db").resolve()

    for folder in (resolved, storage_dir, models_dir, nltk_dir, logs_dir):
        folder.mkdir(parents=True, exist_ok=True)

    def _assign(key: str, value: str, *, force: bool = overwrite_existing) -> None:
        if force or not os.environ.get(key, "").strip():
            os.environ[key] = value

    _assign("VOXMIND_DESKTOP_MODE", "1")
    _assign("VOXMIND_DATA_DIR", str(resolved))
    if not os.environ.get("SECRET_KEY", "").strip():
        os.environ["SECRET_KEY"] = ensure_secret_key(resolved)

    _assign("DATABASE_URL", f"sqlite:///{db_file.as_posix()}")
    _assign("STORAGE_DIR", str(storage_dir))
    _assign("MODELS_DIR", str(models_dir))
    _assign("NLTK_DATA_DIR", str(nltk_dir))
    _assign("HF_HOME", str((models_dir / "hf").resolve()))
    _assign("AUTH_OTP_ENABLED", "false")
    _assign("OTP_DELIVERY", "console")
    # Desktop sessions align with the 7-day persistent cookie and Settings'
    # Auto Sign-Out options ("Never" / 1h / 8h / 24h / 7d).
    _assign("ACCESS_TOKEN_EXPIRE_MINUTES", "10080")

    if frontend_origin is not None or not os.environ.get("BACKEND_CORS_ORIGINS", "").strip():
        os.environ["BACKEND_CORS_ORIGINS"] = build_desktop_cors_origins(frontend_origin)

    if ollama_host:
        os.environ["OLLAMA_HOST"] = ollama_host.strip()
    if ollama_bin:
        os.environ["VOXMIND_OLLAMA_BIN"] = ollama_bin.strip()

    return resolved


def seed_bundled_nltk_data(backend_root: Path, nltk_dir: Path) -> bool:
    """Copy pre-staged NLTK tokenizer data into the user's AppData NLTK directory."""
    bundled_dir = backend_root / "bundled_nltk"
    if not bundled_dir.is_dir():
        return False

    if (nltk_dir / "tokenizers" / "punkt_tab").exists() and (
        nltk_dir / "tokenizers" / "punkt"
    ).exists():
        return False

    nltk_dir.mkdir(parents=True, exist_ok=True)
    shutil.copytree(bundled_dir, nltk_dir, dirs_exist_ok=True)
    return True


def run_database_migrations(
    backend_root: Path,
    database_url: str | None = None,
) -> None:
    """Apply pending Alembic migrations cleanly before serving requests."""
    root = backend_root.resolve()
    ini_path = root / "alembic.ini"
    alembic_dir = root / "alembic"
    cfg = AlembicConfig(str(ini_path))
    cfg.set_main_option("script_location", str(alembic_dir))

    target_url = (database_url or os.environ.get("DATABASE_URL", "")).strip()
    if target_url:
        cfg.set_main_option("sqlalchemy.url", target_url)
        cfg.attributes["sqlalchemy_url"] = target_url

    alembic_command.upgrade(cfg, "head")
