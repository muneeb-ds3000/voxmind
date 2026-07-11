"""Hardware detection (Impl. Ref. §6.1, §7.1) — the first-run/runtime profiler.

Probes the signals that decide the tier using only **lightweight** libraries so
this module never drags in a multi-GB dependency it doesn't need:

* RAM & CPU cores  -> ``psutil``
* AVX2 / SIMD flags -> ``py-cpuinfo``
* NVIDIA GPU + VRAM -> ``pynvml`` (nvidia-ml-py)
* Apple Silicon     -> ``platform`` (unified memory counts as a usable GPU)
* Free disk         -> ``shutil`` (stdlib) — readiness reporting only

There is deliberately **no ``torch``** here (a gap-note decision): §7.1 names the
signals, not the library, and pulling in torch just to read VRAM would cost gigs.

Every probe is wrapped so a missing library or an odd platform degrades to a
safe default (unknown GPU -> CPU path, unknown cores -> ``None``) instead of
raising. Detection therefore runs even on a machine that has none of the optional
libraries installed — it simply reports less.

"Usable GPU" (§6.3) = a discrete NVIDIA GPU with dedicated VRAM, or Apple
Silicon. Intel/AMD integrated graphics fall to the CPU-only path. AMD discrete
GPUs are not probed by these lightweight libraries, so they conservatively fall
to the CPU path as well (documented limitation — never over-promises a tier).
"""

from __future__ import annotations

import logging
import platform
from dataclasses import dataclass

logger = logging.getLogger(__name__)

_GIB = 1024**3


@dataclass
class HardwareSignals:
    """Raw hardware readings — the input to ``map_to_tier`` (§6.5)."""

    ram_bytes: int = 0
    cpu_cores_physical: int | None = None
    cpu_cores_logical: int | None = None
    has_avx2: bool = False
    usable_gpu: bool = False
    gpu_name: str | None = None
    vram_bytes: int | None = None
    is_apple_silicon: bool = False
    free_disk_bytes: int | None = None

    @property
    def ram_gb(self) -> float:
        """Total RAM in GiB, rounded — for logs and the /system/tier view."""
        return round(self.ram_bytes / _GIB, 2)

    @property
    def vram_gb(self) -> float | None:
        return round(self.vram_bytes / _GIB, 2) if self.vram_bytes else None

    @property
    def free_disk_gb(self) -> float | None:
        return (
            round(self.free_disk_bytes / _GIB, 2)
            if self.free_disk_bytes is not None
            else None
        )


def detect_hardware() -> HardwareSignals:
    """Probe every tier signal, tolerating missing libraries/platforms."""
    signals = HardwareSignals()
    _detect_ram(signals)
    _detect_cpu(signals)
    _detect_gpu(signals)
    _detect_disk(signals)
    logger.info(
        "Hardware detected: ram=%.2fGB cores=%s avx2=%s usable_gpu=%s gpu=%s "
        "apple_silicon=%s",
        signals.ram_gb,
        signals.cpu_cores_physical,
        signals.has_avx2,
        signals.usable_gpu,
        signals.gpu_name,
        signals.is_apple_silicon,
    )
    return signals


def _detect_ram(signals: HardwareSignals) -> None:
    try:
        import psutil

        signals.ram_bytes = int(psutil.virtual_memory().total)
    except Exception:  # noqa: BLE001 - degrade to 0 (mapped to BELOW_MIN)
        logger.warning("RAM detection failed; treating as unknown.", exc_info=True)
        signals.ram_bytes = 0


def _detect_cpu(signals: HardwareSignals) -> None:
    # Core counts (physical preferred; logical as a fallback signal).
    try:
        import psutil

        signals.cpu_cores_physical = psutil.cpu_count(logical=False)
        signals.cpu_cores_logical = psutil.cpu_count(logical=True)
    except Exception:  # noqa: BLE001
        import os

        signals.cpu_cores_logical = os.cpu_count()

    # AVX2 matters more than clock/cores for quantized inference (§6.3).
    try:
        import cpuinfo

        flags = cpuinfo.get_cpu_info().get("flags", [])
        signals.has_avx2 = "avx2" in flags
    except Exception:  # noqa: BLE001
        logger.warning("AVX2 detection failed; assuming absent.", exc_info=True)
        signals.has_avx2 = False


def _detect_gpu(signals: HardwareSignals) -> None:
    # Apple Silicon: unified memory doubles as GPU memory -> usable GPU (§6.3).
    if platform.system() == "Darwin" and platform.machine() in ("arm64", "aarch64"):
        signals.is_apple_silicon = True
        signals.usable_gpu = True
        signals.gpu_name = "Apple Silicon (unified memory)"
        return

    # NVIDIA discrete GPU via NVML. Absence/any error -> CPU-only path.
    try:
        import pynvml

        pynvml.nvmlInit()
        try:
            if pynvml.nvmlDeviceGetCount() > 0:
                handle = pynvml.nvmlDeviceGetHandleByIndex(0)
                name = pynvml.nvmlDeviceGetName(handle)
                if isinstance(name, bytes):  # older nvml returns bytes
                    name = name.decode("utf-8", "replace")
                mem = pynvml.nvmlDeviceGetMemoryInfo(handle)
                signals.usable_gpu = True
                signals.gpu_name = name
                signals.vram_bytes = int(mem.total)
        finally:
            pynvml.nvmlShutdown()
    except Exception:  # noqa: BLE001 - no NVIDIA GPU / driver / library
        logger.info("No usable NVIDIA GPU detected; using the CPU-only path.")


def _detect_disk(signals: HardwareSignals) -> None:
    try:
        import shutil
        from pathlib import Path

        from app.core.config import settings

        target = Path(settings.STORAGE_DIR).resolve()
        # Walk up to the first existing ancestor (STORAGE_DIR may not exist yet).
        while not target.exists() and target != target.parent:
            target = target.parent
        signals.free_disk_bytes = int(shutil.disk_usage(target).free)
    except Exception:  # noqa: BLE001 - readiness reporting only, never fatal
        signals.free_disk_bytes = None
