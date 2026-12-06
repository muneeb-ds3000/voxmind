"""Standalone backend runner invoked by the Electron desktop shell.

Configures zero-config AppData storage, auto-generates `SECRET_KEY` if absent,
applies pending Alembic migrations, and launches uvicorn cleanly without `--reload`.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.core.desktop_bootstrap import (  # noqa: E402
    configure_desktop_environment,
    run_database_migrations,
    seed_bundled_nltk_data,
)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run VoxMind Desktop Backend")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="Bind port (default: 8000)")
    parser.add_argument(
        "--frontend-origin",
        default=None,
        help="Allowed Electron Next.js origin for CORS (e.g. http://127.0.0.1:3000)",
    )
    parser.add_argument(
        "--data-dir",
        default=None,
        help="Override writable AppData directory",
    )
    parser.add_argument(
        "--ollama-host",
        default=None,
        help="Local Ollama server URL (e.g. http://127.0.0.1:11434)",
    )
    parser.add_argument(
        "--ollama-bin",
        default=None,
        help="Path to bundled or detected Ollama executable",
    )
    parser.add_argument(
        "--tier",
        choices=["A", "B", "C", "D"],
        default=None,
        help="Optional hardware tier override",
    )
    parser.add_argument(
        "--cpu",
        action="store_true",
        help="Force CPU-only fallback (sets GPU_OVERRIDE=off)",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    data_dir = Path(args.data_dir) if args.data_dir else None
    configure_desktop_environment(
        data_dir,
        frontend_origin=args.frontend_origin,
        ollama_host=args.ollama_host,
        ollama_bin=args.ollama_bin,
    )
    if args.tier:
        os.environ["TIER_OVERRIDE"] = args.tier
    if args.cpu:
        os.environ["GPU_OVERRIDE"] = "off"

    seed_bundled_nltk_data(BACKEND_ROOT, Path(os.environ["NLTK_DATA_DIR"]))
    run_database_migrations(BACKEND_ROOT)

    from app.core.logging_config import configure_logging  # noqa: E402

    configure_logging()

    import uvicorn  # noqa: E402
    from app.main import app  # noqa: E402

    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        log_level="info",
        access_log=False,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
