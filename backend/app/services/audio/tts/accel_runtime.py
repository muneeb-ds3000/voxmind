"""Optional isolated CUDA / OpenVINO speech runtime installer & worker client.

Microsoft DirectML (`onnxruntime-directml`) rejects Kokoro-82M's 1D
`ConvTranspose` node (`/encoder/F0.1/pool/ConvTranspose`, `80070057`) across
Windows GPUs. This module downloads optional, isolated execution runtimes from
PyPI into ``MODELS_DIR/tts-accel-runtime/<kind>`` so desktop/laptop hardware can
run Kokoro natively via CUDA (`onnxruntime-gpu`) or Intel OpenVINO
(`onnxruntime-openvino`) without bloating the base installer.
"""

from __future__ import annotations

import base64
import collections
import concurrent.futures
import json
import logging
import os
import platform
import shutil
import subprocess
import sys
import threading
import urllib.request
import zipfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

from app.core.config import settings
from app.services.audio.tts.base import ChunkTiming

logger = logging.getLogger(__name__)

_RUNTIME_DIRNAME = "tts-accel-runtime"
_MANIFEST_NAME = "manifest.json"
_INSTALL_LOCK = threading.Lock()
_WORKER_LOCK = threading.Lock()
_ACTIVE_WORKER: "HardwareTtsWorkerClient | None" = None
_HW_PROBE_LOCK = threading.Lock()
_HW_PROBE_CACHE: tuple[str, str, int | None] | None = None


def runtime_root() -> Path:
    return Path(settings.MODELS_DIR) / _RUNTIME_DIRNAME


def runtime_dir(kind: str) -> Path:
    norm = (kind or "").strip().lower()
    if norm not in ("cuda", "openvino"):
        raise ValueError(f"Unsupported speech accelerator runtime: {kind!r}")
    return runtime_root() / norm


def read_runtime_manifest(kind: str) -> dict[str, Any] | None:
    d = runtime_dir(kind)
    mf = d / _MANIFEST_NAME
    if not mf.is_file():
        return None
    try:
        raw = json.loads(mf.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) and raw.get("ready") else None
    except Exception:  # noqa: BLE001
        return None


def is_runtime_installed(kind: str) -> bool:
    return read_runtime_manifest(kind) is not None


def _cached_hw_gpu_info() -> tuple[str, str, int | None]:
    """Probe GPU vendor/name/CUDA major once per process (hardware is static while running)."""
    global _HW_PROBE_CACHE
    cached = _HW_PROBE_CACHE
    if cached is not None:
        return cached
    with _HW_PROBE_LOCK:
        if _HW_PROBE_CACHE is not None:
            return _HW_PROBE_CACHE
        gpu_vendor = ""
        gpu_name = ""
        cuda_major: int | None = None
        try:
            from app.core.tiers import detect_hardware

            sig = detect_hardware()
            gpu_vendor = str(getattr(sig, "gpu_vendor", "") or "").lower()
            gpu_name = str(getattr(sig, "gpu_name", "") or "").lower()
            cuda_major = getattr(sig, "cuda_driver_major", None)
        except Exception:  # noqa: BLE001
            pass
        _HW_PROBE_CACHE = (gpu_vendor, gpu_name, cuda_major)
        return _HW_PROBE_CACHE


def reset_hw_probe_cache() -> None:
    """Clear cached hardware probe (intended for unit tests)."""
    global _HW_PROBE_CACHE
    with _HW_PROBE_LOCK:
        _HW_PROBE_CACHE = None


def detect_recommended_hw_runtime() -> dict[str, Any] | None:
    """Recommend CUDA speech runtime (NVIDIA) or OpenVINO runtime (Intel), if applicable."""
    gpu_vendor, gpu_name, cuda_major = _cached_hw_gpu_info()

    if gpu_vendor == "nvidia" or "nvidia" in gpu_name or "geforce" in gpu_name or "rtx" in gpu_name:
        if cuda_major is not None and cuda_major < 12:
            return None
        use_cu12 = cuda_major is not None and cuda_major < 13
        eff_major = 12 if use_cu12 else 13
        has_shared = _shared_ollama_cuda_dir(eff_major) is not None
        approx_mb = (1080 if has_shared else 1520) if use_cu12 else (770 if has_shared else 1180)
        return {
            "kind": "cuda",
            "label": (
                "NVIDIA CUDA 12 GPU Speech Runtime"
                if use_cu12
                else "NVIDIA CUDA 13 GPU Speech Runtime"
            ),
            "approx_size_mb": approx_mb,
            "cuda_major": eff_major,
        }

    cpu_id = platform.processor().lower()
    if gpu_vendor == "intel" or "intel" in gpu_name or "intel" in cpu_id:
        return {
            "kind": "openvino",
            "label": "Intel OpenVINO Speech Runtime",
            "approx_size_mb": 96,
            "cuda_major": None,
        }

    return None


def _shared_ollama_cuda_dir(cuda_major: int) -> Path | None:
    """Return existing VoxMind ``ollama-cuda`` DLL dir matching ``cuda_major`` if present."""
    local_app = os.environ.get("LOCALAPPDATA")
    if not local_app:
        return None
    sub = "cuda_v12" if cuda_major == 12 else "cuda_v13"
    cand = Path(local_app) / "VoxMind" / "ollama-cuda" / "lib" / "ollama" / sub
    try:
        if cand.is_dir() and any(cand.glob("cublas64_*.dll")):
            return cand
    except OSError:
        pass
    return None


def _packages_for_runtime(kind: str, *, cuda_major: int | None = None) -> list[tuple[str, str | None]]:
    if kind == "openvino":
        return [
            ("onnxruntime-openvino", "1.24.1"),
            ("openvino", None),
        ]
    if kind == "cuda":
        eff_major = 12 if cuda_major == 12 else 13
        shared_dir = _shared_ollama_cuda_dir(eff_major)
        has_cublas = bool(shared_dir and any(shared_dir.glob(f"cublas64_{eff_major}.dll")))
        has_cudart = bool(shared_dir and any(shared_dir.glob(f"cudart64_{eff_major}.dll")))
        has_nvrtc = bool(shared_dir and any(shared_dir.glob(f"nvrtc64_{eff_major}*.dll")))
        if eff_major == 12:
            pkgs: list[tuple[str, str | None]] = [("onnxruntime-gpu", "1.24.4")]
            if not has_cudart:
                pkgs.append(("nvidia-cuda-runtime-cu12", None))
            if not has_cublas:
                pkgs.append(("nvidia-cublas-cu12", "12.9.2.10"))
            pkgs.extend(
                [
                    ("nvidia-cufft-cu12", None),
                    ("nvidia-curand-cu12", None),
                ]
            )
            if not has_nvrtc:
                pkgs.append(("nvidia-cuda-nvrtc-cu12", None))
            pkgs.append(("nvidia-cudnn-cu12", None))
            return pkgs
        pkgs = [("onnxruntime-gpu", "1.32.0")]
        if not has_cudart:
            pkgs.append(("nvidia-cuda-runtime", None))
        if not has_cublas:
            pkgs.append(("nvidia-cublas", None))
        pkgs.extend(
            [
                ("nvidia-cufft", None),
                ("nvidia-curand", None),
            ]
        )
        if not has_nvrtc:
            pkgs.append(("nvidia-cuda-nvrtc", None))
        pkgs.append(("nvidia-cudnn-cu13", None))
        return pkgs
    raise ValueError(f"Unsupported runtime kind: {kind!r}")


def _resolve_wheel_url(pkg: str, version: str | None = None) -> tuple[str, int, str]:
    api_url = (
        f"https://pypi.org/pypi/{pkg}/{version}/json"
        if version
        else f"https://pypi.org/pypi/{pkg}/json"
    )
    req = urllib.request.Request(api_url, headers={"User-Agent": "VoxMind/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:  # noqa: S310
        data = json.loads(resp.read().decode("utf-8"))

    resolved_ver = str(data.get("info", {}).get("version") or version or "latest")
    urls = data.get("urls") or []
    if not urls and version and version in (data.get("releases") or {}):
        urls = data["releases"][version]

    py_tag = f"cp{sys.version_info.major}{sys.version_info.minor}"
    candidates: list[dict[str, Any]] = []
    for item in urls:
        fn = str(item.get("filename") or "")
        if not fn.endswith(".whl") or "win_amd64" not in fn:
            continue
        if py_tag in fn or "py3-none" in fn or "abi3" in fn:
            candidates.append(item)

    if not candidates:
        raise RuntimeError(f"No matching Windows wheel for {pkg} ({py_tag}).")

    chosen = candidates[0]
    return str(chosen["url"]), int(chosen.get("size") or 0), resolved_ver


def _download_wheel(
    url: str,
    dest: Path,
    expected_size: int,
    *,
    progress_cb: Callable[[int], None] | None = None,
    streams: int = 8,
) -> int:
    """Download a wheel using parallel HTTP Range requests when supported, falling back to single-stream."""
    if expected_size >= 8 * 1024 * 1024 and streams > 1:
        try:
            probe_req = urllib.request.Request(
                url,
                headers={"User-Agent": "VoxMind/1.0", "Range": "bytes=0-0"},
            )
            with urllib.request.urlopen(probe_req, timeout=30) as probe_resp:  # noqa: S310
                supports_range = getattr(probe_resp, "status", 200) == 206
        except Exception:  # noqa: BLE001
            supports_range = False

        if supports_range:
            # Slice into ~4 MB parts downloaded concurrently by `streams` workers so
            # per-connection ISP throttling doesn't cap PyPI CDN throughput.
            part_size = 4 * 1024 * 1024
            ranges: list[tuple[int, int]] = []
            off = 0
            while off < expected_size:
                end = min(off + part_size - 1, expected_size - 1)
                ranges.append((off, end))
                off = end + 1

            with open(dest, "wb") as fh:
                fh.truncate(expected_size)

            progress_lock = threading.Lock()
            write_lock = threading.Lock()
            got_total = 0

            def _fetch_range(bounds: tuple[int, int]) -> int:
                nonlocal got_total
                start_b, end_b = bounds
                want = end_b - start_b + 1
                last_err: Exception | None = None
                for _attempt in range(3):
                    attempt_got = 0
                    try:
                        req = urllib.request.Request(
                            url,
                            headers={
                                "User-Agent": "VoxMind/1.0",
                                "Range": f"bytes={start_b}-{end_b}",
                            },
                        )
                        with urllib.request.urlopen(req, timeout=90) as resp:  # noqa: S310
                            buf = bytearray()
                            while len(buf) < want:
                                chunk = resp.read(min(1 << 17, want - len(buf)))
                                if not chunk:
                                    break
                                buf.extend(chunk)
                                attempt_got += len(chunk)
                                with progress_lock:
                                    got_total += len(chunk)
                                    cur = got_total
                                if progress_cb is not None:
                                    progress_cb(cur)
                            if len(buf) != want:
                                raise IOError(f"Short range read: got {len(buf)}/{want}")
                        with write_lock:
                            with open(dest, "r+b") as out_fh:
                                out_fh.seek(start_b)
                                out_fh.write(buf)
                        return want
                    except Exception as exc:  # noqa: BLE001
                        if getattr(exc, "is_download_cancelled", False):
                            raise
                        if attempt_got:
                            with progress_lock:
                                got_total = max(0, got_total - attempt_got)
                        last_err = exc
                raise last_err or IOError(f"Range download failed for {start_b}-{end_b}")

            try:
                with concurrent.futures.ThreadPoolExecutor(
                    max_workers=min(streams, len(ranges)),
                    thread_name_prefix="voxmind-whl",
                ) as pool:
                    list(pool.map(_fetch_range, ranges))
                return expected_size
            except Exception as exc:  # noqa: BLE001
                dest.unlink(missing_ok=True)
                if getattr(exc, "is_download_cancelled", False):
                    raise
                logger.warning("Parallel wheel download failed (%s); falling back to single stream.", exc)

    req = urllib.request.Request(url, headers={"User-Agent": "VoxMind/1.0"})
    with urllib.request.urlopen(req, timeout=120) as resp:  # noqa: S310
        got = 0
        with open(dest, "wb") as out_fh:
            while True:
                chunk = resp.read(1 << 17)
                if not chunk:
                    break
                out_fh.write(chunk)
                got += len(chunk)
                if progress_cb is not None:
                    progress_cb(got)
        return got


def install_runtime(
    kind: str,
    on_progress: Callable[[int, int, str | None], None] | None = None,
) -> Path:
    """Download and extract isolated CUDA or OpenVINO speech runtime wheels."""
    norm = (kind or "").strip().lower()
    if norm not in ("cuda", "openvino"):
        raise ValueError(f"Unsupported runtime kind: {kind!r}")

    if sys.platform != "win32":
        raise RuntimeError("Isolated Windows speech accelerator wheels require Windows x64.")

    rec = detect_recommended_hw_runtime()
    cuda_major = rec.get("cuda_major") if rec and rec.get("kind") == "cuda" else 13
    packages = _packages_for_runtime(norm, cuda_major=cuda_major)

    with _INSTALL_LOCK:
        target = runtime_dir(norm)
        staging = target.with_name(f".staging-{norm}-{os.getpid()}")
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)
        staging.mkdir(parents=True, exist_ok=True)
        wheels_dir = staging / "_wheels"
        wheels_dir.mkdir(parents=True, exist_ok=True)

        try:
            if on_progress is not None:
                on_progress(0, 0, "Resolving runtime packages…")

            resolved_specs: list[tuple[str, str, int, str]] = []
            for pkg, pinned in packages:
                url, size, ver = _resolve_wheel_url(pkg, pinned)
                resolved_specs.append((pkg, url, size, ver))

            total_bytes = sum(max(0, s) for _p, _u, s, _v in resolved_specs)
            downloaded_base = 0
            for pkg, url, size, ver in resolved_specs:
                whl_path = wheels_dir / f"{pkg}-{ver}.whl"

                def _report(got_bytes: int, _base: int = downloaded_base, _pkg: str = pkg) -> None:
                    if on_progress is not None:
                        on_progress(
                            min(total_bytes, _base + got_bytes) if total_bytes else _base + got_bytes,
                            total_bytes,
                            f"Downloading {_pkg}…",
                        )

                got = _download_wheel(url, whl_path, size, progress_cb=_report)
                if size == 0 and got > 0:
                    total_bytes += got
                downloaded_base += got

                if on_progress is not None:
                    on_progress(downloaded_base, total_bytes, f"Extracting {pkg}…")

                with zipfile.ZipFile(whl_path, "r") as zf:
                    root_resolved = staging.resolve()
                    for member in zf.infolist():
                        if member.is_dir():
                            continue
                        norm_name = member.filename.replace("\\", "/")
                        if norm_name.startswith("/") or ".." in Path(norm_name).parts:
                            continue
                        dest = (staging / norm_name).resolve()
                        if dest != root_resolved and root_resolved not in dest.parents:
                            continue
                        dest.parent.mkdir(parents=True, exist_ok=True)
                        with zf.open(member, "r") as src_fh, open(dest, "wb") as dst_fh:
                            shutil.copyfileobj(src_fh, dst_fh, length=262144)

                whl_path.unlink(missing_ok=True)

            shutil.rmtree(wheels_dir, ignore_errors=True)
            manifest = {
                "ready": True,
                "kind": norm,
                "cuda_major": cuda_major if norm == "cuda" else None,
                "packages": {pkg: ver for pkg, _u, _s, ver in resolved_specs},
            }
            (staging / _MANIFEST_NAME).write_text(json.dumps(manifest, indent=2), encoding="utf-8")

            stop_active_worker()
            if target.exists():
                shutil.rmtree(target, ignore_errors=True)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(staging), str(target))
            return target
        except Exception:
            shutil.rmtree(staging, ignore_errors=True)
            raise


def remove_runtime(kind: str | None = None) -> None:
    stop_active_worker()
    if kind is None:
        root = runtime_root()
        if root.is_dir():
            shutil.rmtree(root, ignore_errors=True)
        return
    d = runtime_dir(kind)
    if d.is_dir():
        shutil.rmtree(d, ignore_errors=True)


class HardwareTtsWorkerClient:
    """Thread-safe persistent worker client for isolated CUDA/OpenVINO ONNX synthesis."""

    def __init__(self, backend: str, rt_dir: Path) -> None:
        self.backend = backend
        self.runtime_dir = rt_dir
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[str] | None = None
        self._stderr_tail: collections.deque[str] = collections.deque(maxlen=40)
        self.active_provider: str | None = None

    @staticmethod
    def _drain_stderr(pipe: Any, tail: collections.deque[str]) -> None:
        try:
            for raw in iter(pipe.readline, ""):
                line = raw.strip()
                if line:
                    tail.append(line)
        except Exception:  # noqa: BLE001
            pass
        finally:
            try:
                pipe.close()
            except Exception:  # noqa: BLE001
                pass

    def _ensure_started(self) -> subprocess.Popen[str]:
        if self._proc is not None and self._proc.poll() is None:
            return self._proc
        self._stderr_tail.clear()
        backend_root = Path(__file__).resolve().parents[4]
        env = os.environ.copy()
        env["PYTHONUNBUFFERED"] = "1"
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
        worker_script = Path(__file__).resolve().with_name("accel_worker.py")
        self._proc = subprocess.Popen(  # noqa: S603
            [
                sys.executable,
                str(worker_script),
                "--backend",
                self.backend,
                "--runtime-dir",
                str(self.runtime_dir),
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            cwd=str(backend_root),
            env=env,
            creationflags=creationflags,
        )
        if self._proc.stderr is not None:
            threading.Thread(
                target=self._drain_stderr,
                args=(self._proc.stderr, self._stderr_tail),
                name=f"voxmind-tts-{self.backend}-stderr",
                daemon=True,
            ).start()
        return self._proc

    def synthesize(
        self,
        *,
        model_file: Path,
        voices_file: Path,
        text: str,
        voice: str,
        lang: str,
        units: list[dict[str, object]] | None = None,
    ) -> tuple[bytes, tuple[ChunkTiming, ...], str]:
        with self._lock:
            proc = self._ensure_started()
            assert proc.stdin is not None and proc.stdout is not None
            payload: dict[str, object] = {
                "cmd": "synth",
                "model_file": str(model_file),
                "voices_file": str(voices_file),
                "text": text,
                "voice": voice,
                "lang": lang,
            }
            if units:
                payload["units"] = units
            proc.stdin.write(json.dumps(payload) + "\n")
            proc.stdin.flush()
            resp_line = ""
            while True:
                raw_line = proc.stdout.readline()
                if not raw_line:
                    break
                stripped = raw_line.strip()
                if stripped.startswith("{"):
                    resp_line = stripped
                    break
                if stripped:
                    logger.debug("Speech worker stdout (%s): %s", self.backend, stripped[:200])
            if not resp_line:
                err_tail = " | ".join(list(self._stderr_tail)[-5:])[:250]
                self._terminate_locked()
                raise RuntimeError(
                    f"Speech worker ({self.backend}) exited unexpectedly"
                    + (f": {err_tail}" if err_tail else ".")
                )
            data = json.loads(resp_line)
            if not data.get("ok"):
                raise RuntimeError(str(data.get("error") or "Speech worker synthesis failed."))

            pcm = base64.b64decode(data.get("pcm_b64") or "")
            timings = tuple(
                ChunkTiming(
                    text=str(t["text"]),
                    start_time=float(t["start_time"]),
                    end_time=float(t["end_time"]),
                )
                for t in (data.get("timings") or [])
            )
            self.active_provider = str(data.get("provider") or self.backend)
            return pcm, timings, self.active_provider

    def _terminate_locked(self) -> None:
        proc = self._proc
        self._proc = None
        if proc is None:
            return
        try:
            if proc.poll() is None and proc.stdin is not None:
                proc.stdin.write(json.dumps({"cmd": "quit"}) + "\n")
                proc.stdin.flush()
                proc.wait(timeout=2.0)
        except Exception:
            pass
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=2.0)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    def close(self) -> None:
        with self._lock:
            self._terminate_locked()


def get_worker_client(kind: str) -> HardwareTtsWorkerClient:
    global _ACTIVE_WORKER
    rt_dir = runtime_dir(kind)
    with _WORKER_LOCK:
        if (
            _ACTIVE_WORKER is not None
            and _ACTIVE_WORKER.backend == kind
            and _ACTIVE_WORKER.runtime_dir == rt_dir
        ):
            return _ACTIVE_WORKER
        if _ACTIVE_WORKER is not None:
            _ACTIVE_WORKER.close()
        _ACTIVE_WORKER = HardwareTtsWorkerClient(kind, rt_dir)
        return _ACTIVE_WORKER


def active_worker_summary() -> list[str]:
    with _WORKER_LOCK:
        if _ACTIVE_WORKER is None or _ACTIVE_WORKER._proc is None:
            return []
        if _ACTIVE_WORKER._proc.poll() is not None:
            return []
        return [f"worker:{_ACTIVE_WORKER.backend}({ _ACTIVE_WORKER.active_provider or 'starting' })"]


def stop_active_worker(*, gpu_only: bool = False) -> int:
    global _ACTIVE_WORKER
    with _WORKER_LOCK:
        if _ACTIVE_WORKER is None:
            return 0
        if gpu_only and _ACTIVE_WORKER.backend != "cuda":
            return 0
        worker = _ACTIVE_WORKER
        _ACTIVE_WORKER = None
    worker.close()
    return 1
