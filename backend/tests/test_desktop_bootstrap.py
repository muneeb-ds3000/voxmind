"""Tests for desktop zero-config bootstrap and enhanced provisioning readiness."""

from __future__ import annotations

import os
import shutil
import sqlite3
from pathlib import Path

from alembic import script
from alembic.config import Config as AlembicConfig
from sqlalchemy import inspect

from app.core import desktop_bootstrap
from app.core.config import settings
from app.core.tiers.tier import Tier
from app.services.models import ollama_client
from app.services.provisioning import manifest, provisioner


def test_resolve_desktop_data_dir_respects_override(monkeypatch, tmp_path):
    target = (tmp_path / "custom-voxmind").resolve()
    monkeypatch.setenv("VOXMIND_DATA_DIR", str(target))
    assert desktop_bootstrap.resolve_desktop_data_dir() == target

    monkeypatch.delenv("VOXMIND_DATA_DIR", raising=False)
    if os.name == "nt":
        monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "LocalAppData"))
        assert (
            desktop_bootstrap.resolve_desktop_data_dir()
            == (tmp_path / "LocalAppData" / "VoxMind").resolve()
        )


def test_ensure_secret_key_is_persistent(tmp_path):
    key_first = desktop_bootstrap.ensure_secret_key(tmp_path)
    key_second = desktop_bootstrap.ensure_secret_key(tmp_path)
    assert len(key_first) >= 32
    assert key_first == key_second
    assert (tmp_path / "secret.key").read_text(encoding="utf-8").strip() == key_first


def test_build_desktop_cors_origins_pairs_localhost_and_loopback():
    origins = desktop_bootstrap.build_desktop_cors_origins("http://127.0.0.1:41234/")
    assert origins == "http://127.0.0.1:41234,http://localhost:41234"
    assert (
        desktop_bootstrap.build_desktop_cors_origins(None)
        == "http://localhost:3000,http://127.0.0.1:3000"
    )


def test_configure_desktop_environment_creates_dirs_and_sets_env(monkeypatch, tmp_path):
    for key in (
        "SECRET_KEY",
        "DATABASE_URL",
        "STORAGE_DIR",
        "MODELS_DIR",
        "NLTK_DATA_DIR",
        "HF_HOME",
        "AUTH_OTP_ENABLED",
        "OTP_DELIVERY",
        "BACKEND_CORS_ORIGINS",
        "OLLAMA_HOST",
        "VOXMIND_OLLAMA_BIN",
        "VOXMIND_DESKTOP_MODE",
        "VOXMIND_DATA_DIR",
    ):
        monkeypatch.delenv(key, raising=False)

    fake_ollama = tmp_path / "ollama.exe"
    fake_ollama.write_bytes(b"mz")
    data_dir = tmp_path / "VoxMindData"

    resolved = desktop_bootstrap.configure_desktop_environment(
        data_dir,
        frontend_origin="http://127.0.0.1:45123",
        ollama_host="http://127.0.0.1:11435",
        ollama_bin=str(fake_ollama),
    )

    assert resolved == data_dir.resolve()
    assert (resolved / "storage").is_dir()
    assert (resolved / "models" / "nltk").is_dir()
    assert (resolved / "logs").is_dir()
    assert os.environ["VOXMIND_DESKTOP_MODE"] == "1"
    assert os.environ["SECRET_KEY"] == (resolved / "secret.key").read_text(encoding="utf-8").strip()
    assert os.environ["AUTH_OTP_ENABLED"] == "false"
    assert os.environ["OTP_DELIVERY"] == "console"
    assert os.environ["BACKEND_CORS_ORIGINS"] == "http://127.0.0.1:45123,http://localhost:45123"
    assert os.environ["OLLAMA_HOST"] == "http://127.0.0.1:11435"
    assert os.environ["VOXMIND_OLLAMA_BIN"] == str(fake_ollama)


def test_run_database_migrations_bootstraps_fresh_sqlite(tmp_path):
    backend_root = Path(__file__).resolve().parents[1]
    fresh_db = (tmp_path / "fresh_desktop.db").resolve()
    db_url = f"sqlite:///{fresh_db.as_posix()}"

    desktop_bootstrap.run_database_migrations(backend_root, database_url=db_url)

    assert fresh_db.is_file()
    con = sqlite3.connect(fresh_db)
    try:
        tables = {
            row[0]
            for row in con.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
        assert {"users", "uploaded_files", "collections", "alembic_version"} <= tables

        user_cols = {row[1] for row in con.execute("PRAGMA table_info(users)").fetchall()}
        assert "tts_custom_lexicon" in user_cols

        cfg = AlembicConfig(str(backend_root / "alembic.ini"))
        cfg.set_main_option("script_location", str(backend_root / "alembic"))
        heads = set(script.ScriptDirectory.from_config(cfg).get_heads())
        current = {row[0] for row in con.execute("SELECT version_num FROM alembic_version").fetchall()}
        assert current == heads
    finally:
        con.close()


def test_whisper_model_in_all_tiers_and_respects_local_or_hf_cache(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "MODELS_DIR", str(tmp_path / "models"))

    for tier in (Tier.A, Tier.B, Tier.C):
        art = next((a for a in manifest.weights_for(tier) if a.name == "whisper-base-en"), None)
        assert art is not None

    whisper_art = next(a for a in manifest.weights_for(Tier.B) if a.name == "whisper-base-en")

    # stray weights/<name> must NOT fake readiness when not local_files
    monkeypatch.setattr(provisioner, "_hf_cached", lambda a: False)
    stray = provisioner._weights_dir(whisper_art)
    stray.mkdir(parents=True)
    (stray / "model.bin").write_bytes(b"x")
    assert provisioner._weights_present(whisper_art) is False

    # Staged local whisper directory DOES count as ready
    staged = tmp_path / "models" / "whisper"
    staged.mkdir(parents=True)
    (staged / "model.bin").write_bytes(b"weights")
    assert provisioner._weights_present(whisper_art) is True

    # HF cache hit also counts cleanly
    (staged / "model.bin").unlink()
    monkeypatch.setattr(provisioner, "_hf_cached", lambda a: True)
    assert provisioner._weights_present(whisper_art) is True


def test_ollama_system_presence_accepts_bundled_bin_or_running_server(monkeypatch, tmp_path):
    ollama_sys = next(
        a for a in manifest.artifacts_for(Tier.B) if a.name == "ollama-server"
    )
    monkeypatch.setattr(shutil, "which", lambda name: None)
    monkeypatch.delenv("VOXMIND_OLLAMA_BIN", raising=False)
    monkeypatch.setattr(ollama_client, "is_server_reachable", lambda host=None: False)

    assert provisioner._artifact_present(ollama_sys) is False

    # Bundled sidecar executable triggers ready
    sidecar = tmp_path / "ollama.exe"
    sidecar.write_bytes(b"exe")
    monkeypatch.setenv("VOXMIND_OLLAMA_BIN", str(sidecar))
    assert provisioner._artifact_present(ollama_sys) is True

    # Or reachable local Ollama server triggers ready
    monkeypatch.delenv("VOXMIND_OLLAMA_BIN", raising=False)
    monkeypatch.setattr(ollama_client, "is_server_reachable", lambda host=None: True)
    assert provisioner._artifact_present(ollama_sys) is True


def test_download_nltk_punkt_populates_configured_nltk_dir(monkeypatch, tmp_path):
    nltk_dir = (tmp_path / "models" / "nltk").resolve()
    monkeypatch.setattr(settings, "NLTK_DATA_DIR", str(nltk_dir))

    downloaded: list[tuple[str, str]] = []
    import nltk

    monkeypatch.setattr(
        nltk,
        "download",
        lambda pkg, download_dir=None, quiet=True: downloaded.append((pkg, str(download_dir))) or True,
    )

    provisioner.download_nltk_punkt()

    assert downloaded == [
        ("punkt", str(nltk_dir)),
        ("punkt_tab", str(nltk_dir)),
    ]
    assert nltk_dir.is_dir()
    # Keep SQLAlchemy inspect imported cleanly without unused lint noise
    assert inspect is not None


def test_seed_bundled_nltk_data_copies_and_skips_when_present(tmp_path):
    backend_root = tmp_path / "backend"
    for rel in ("tokenizers/punkt/PY3/english.pickle", "tokenizers/punkt_tab/english/collocations.tab"):
        target = backend_root / "bundled_nltk" / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("seeded", encoding="utf-8")

    nltk_dir = tmp_path / "appdata" / "models" / "nltk"
    assert desktop_bootstrap.seed_bundled_nltk_data(backend_root, nltk_dir) is True
    assert (nltk_dir / "tokenizers" / "punkt" / "PY3" / "english.pickle").is_file()
    assert (nltk_dir / "tokenizers" / "punkt_tab" / "english" / "collocations.tab").is_file()

    # Subsequent calls skip overwriting when both directories are present
    (nltk_dir / "tokenizers" / "punkt_tab" / "english" / "collocations.tab").write_text(
        "user-kept", encoding="utf-8"
    )
    assert desktop_bootstrap.seed_bundled_nltk_data(backend_root, nltk_dir) is False
    assert (
        nltk_dir / "tokenizers" / "punkt_tab" / "english" / "collocations.tab"
    ).read_text(encoding="utf-8") == "user-kept"

    # Missing bundled_nltk returns False gracefully
    assert desktop_bootstrap.seed_bundled_nltk_data(tmp_path / "no-bundle", nltk_dir) is False


def test_kokoro_resolve_effective_device_falls_back_on_cpu_torch(monkeypatch):
    import sys
    import types
    from app.services.audio.tts.kokoro import _resolve_effective_device

    fake_torch = types.SimpleNamespace(cuda=types.SimpleNamespace(is_available=lambda: False))
    monkeypatch.setitem(sys.modules, "torch", fake_torch)
    assert _resolve_effective_device("cuda") == "cpu"
    assert _resolve_effective_device("cpu") == "cpu"
    assert _resolve_effective_device(None) is None

    fake_cuda_torch = types.SimpleNamespace(cuda=types.SimpleNamespace(is_available=lambda: True))
    monkeypatch.setitem(sys.modules, "torch", fake_cuda_torch)
    assert _resolve_effective_device("cuda") == "cuda"
