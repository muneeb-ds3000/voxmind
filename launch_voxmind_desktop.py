"""Portable Standalone Desktop Window Launcher for VoxMind (FYP-F25-04).

Resolves workspace paths dynamically relative to this script so it works from any
clone directory on any Windows/macOS/Linux machine. Checks local Ollama, FastAPI,
and Next.js services, silently spawns any missing process in the background, waits
until backend and frontend respond, and opens VoxMind in a chromeless desktop
window.

Usage:
    python launch_voxmind_desktop.py               # Auto-detect tier, Edge/Chrome app window
    python launch_voxmind_desktop.py --tier B      # Force Tier B (fast on 16 GB laptops)
    python launch_voxmind_desktop.py --tier B --cpu
    python launch_voxmind_desktop.py --webview     # Native WebView2 window via pywebview
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
BACKEND_DIR = ROOT_DIR / "backend"
FRONTEND_DIR = ROOT_DIR / "frontend"
BACKEND_PYTHON = (
    BACKEND_DIR / ".venv" / "Scripts" / "python.exe"
    if sys.platform == "win32"
    else BACKEND_DIR / ".venv" / "bin" / "python"
)

APP_URL = "http://localhost:3000"
BACKEND_HEALTH_URL = "http://127.0.0.1:8000/health"
OLLAMA_TAGS_URL = "http://127.0.0.1:11434/api/tags"


def is_reachable(url: str, timeout: float = 1.2) -> bool:
    """Return True if an HTTP endpoint answers without connection error."""
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return 200 <= resp.status < 500
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


def _detached_kwargs() -> dict:
    if sys.platform == "win32":
        creationflags = (
            getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
            | getattr(subprocess, "DETACHED_PROCESS", 0x00000008)
        )
        return {"creationflags": creationflags, "close_fds": True}
    return {"start_new_session": True, "close_fds": True}


def _find_ollama_exe() -> str | None:
    found = shutil.which("ollama")
    if found:
        return found
    if sys.platform == "win32":
        candidates = [
            os.path.expandvars(r"%LOCALAPPDATA%\Programs\Ollama\ollama.exe"),
            r"C:\Program Files\Ollama\ollama.exe",
        ]
        for path in candidates:
            if path and Path(path).exists():
                return path
    return None


def _show_error(title: str, message: str) -> None:
    if sys.stderr is not None:
        print(f"{title}: {message}", file=sys.stderr)
    is_pythonw = sys.stderr is None or Path(sys.executable).stem.lower() == "pythonw"
    if sys.platform == "win32" and is_pythonw:
        import ctypes

        ctypes.windll.user32.MessageBoxW(0, message, title, 0x10)


def ensure_services_running(*, tier: str | None = None, cpu: bool = False) -> None:
    """Start Ollama, FastAPI, and Next.js silently if they are not already up."""
    spawn_kwargs = _detached_kwargs()

    if not is_reachable(OLLAMA_TAGS_URL):
        ollama_bin = _find_ollama_exe()
        if ollama_bin:
            subprocess.Popen(
                [ollama_bin, "serve"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                **spawn_kwargs,
            )

    if not is_reachable(BACKEND_HEALTH_URL):
        backend_env = os.environ.copy()
        if tier:
            backend_env["TIER_OVERRIDE"] = tier
        if cpu:
            backend_env["GPU_OVERRIDE"] = "off"

        py_exec = str(BACKEND_PYTHON) if BACKEND_PYTHON.exists() else sys.executable
        subprocess.Popen(
            [
                py_exec,
                "-m",
                "uvicorn",
                "app.main:app",
                "--host",
                "127.0.0.1",
                "--port",
                "8000",
                "--reload",
            ],
            cwd=str(BACKEND_DIR),
            env=backend_env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            **spawn_kwargs,
        )

    if not is_reachable(APP_URL):
        npm_cmd = shutil.which("npm.cmd") or shutil.which("npm") or "npm.cmd"
        subprocess.Popen(
            [npm_cmd, "run", "dev"],
            cwd=str(FRONTEND_DIR),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            **spawn_kwargs,
        )


def wait_for_ready(timeout_seconds: float = 45.0) -> bool:
    """Poll backend health and frontend root until both respond or timeout expires."""
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        if is_reachable(BACKEND_HEALTH_URL, timeout=1.0) and is_reachable(
            APP_URL, timeout=1.0
        ):
            return True
        time.sleep(0.5)
    return False


def _find_chromium_app_browser() -> str | None:
    candidates = [
        shutil.which("msedge"),
        shutil.which("chrome"),
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"),
    ]
    for path in candidates:
        if path and Path(path).exists():
            return path
    return None


def launch_window(use_webview: bool = False) -> int:
    """Open VoxMind in a standalone native-style window."""
    if use_webview:
        try:
            import webview  # type: ignore[import-not-found]

            webview.create_window(
                "VoxMind",
                APP_URL,
                width=1280,
                height=760,
                min_size=(960, 620),
                maximized=True,
            )
            webview.start()
            return 0
        except ImportError:
            pass

    browser_exe = _find_chromium_app_browser()
    if browser_exe:
        subprocess.Popen(
            [
                browser_exe,
                f"--app={APP_URL}",
                "--start-maximized",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return 0

    webbrowser.open(APP_URL)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Launch VoxMind Desktop Workspace")
    parser.add_argument(
        "--tier",
        choices=["A", "B", "C"],
        default=None,
        help="Override detected hardware tier (A, B, or C) for the backend",
    )
    parser.add_argument(
        "--cpu",
        action="store_true",
        help="Force CPU-only fallback (sets GPU_OVERRIDE=off)",
    )
    parser.add_argument(
        "--webview",
        action="store_true",
        help="Use pywebview native WebView2 window when available",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=45.0,
        help="Seconds to wait for backend and frontend startup (default: 45)",
    )
    args = parser.parse_args()

    backend_env_file = BACKEND_DIR / ".env"
    if not backend_env_file.exists():
        _show_error(
            "VoxMind Setup Required",
            "Missing backend/.env configuration file.\n\n"
            "Copy backend/.env.example to backend/.env and set SECRET_KEY before launching VoxMind.",
        )
        return 1

    ensure_services_running(tier=args.tier, cpu=args.cpu)
    wait_for_ready(timeout_seconds=args.timeout)
    return launch_window(use_webview=args.webview)


if __name__ == "__main__":
    raise SystemExit(main())
