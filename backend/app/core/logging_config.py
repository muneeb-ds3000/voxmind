"""Application logging setup for VoxMind backend.

Ensures ``app.*`` loggers emit ``INFO`` records to stderr/stdout (captured into
``backend.log`` by Electron) and to a size-rotated ``backend_app.log`` under the
AppData ``logs/`` directory when not running inside pytest.
"""

from __future__ import annotations

import logging
from logging.handlers import RotatingFileHandler
import sys

from app.core.desktop_bootstrap import resolve_desktop_data_dir

_configured = False
_LOG_FORMAT = "%(asctime)s %(levelname)-5s [%(name)s] %(message)s"


def configure_logging(level: int = logging.INFO) -> None:
    """Configure the ``app`` logger hierarchy idempotently."""
    global _configured
    if _configured:
        return
    _configured = True

    app_logger = logging.getLogger("app")
    app_logger.setLevel(level)
    app_logger.propagate = False

    formatter = logging.Formatter(_LOG_FORMAT)

    if not any(
        isinstance(h, logging.StreamHandler) and not isinstance(h, logging.FileHandler)
        for h in app_logger.handlers
    ):
        stream_handler = logging.StreamHandler(sys.stderr)
        stream_handler.setLevel(level)
        stream_handler.setFormatter(formatter)
        app_logger.addHandler(stream_handler)

    if "pytest" in sys.modules:
        return

    try:
        log_dir = resolve_desktop_data_dir() / "logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        log_file = log_dir / "backend_app.log"
        file_handler = RotatingFileHandler(
            log_file,
            maxBytes=5 * 1024 * 1024,
            backupCount=3,
            encoding="utf-8",
        )
        file_handler.setLevel(level)
        file_handler.setFormatter(formatter)
        app_logger.addHandler(file_handler)
    except OSError:
        app_logger.debug("Could not initialize RotatingFileHandler for backend_app.log", exc_info=True)
