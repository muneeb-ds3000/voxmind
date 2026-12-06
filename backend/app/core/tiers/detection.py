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

import ctypes
import ctypes.wintypes
import logging
import platform
import re
from dataclasses import dataclass

logger = logging.getLogger(__name__)

_GIB = 1024**3
_MIN_DISCRETE_VRAM_BYTES = int(2.5 * _GIB)
_DXGI_ADAPTER_FLAG_SOFTWARE = 2
_DISCRETE_GPU_HINTS = ("arc", "rx ", "pro ", "rtx", "gtx", "quadro", "tesla", "radeon pro")
_INTEGRATED_GPU_RE = re.compile(
    r"(?:intel.*(?:uhd|hd|iris)|microsoft basic render|"
    r"radeon(?:\(tm\))?\s+graphics$|vega\s+\d+\s+graphics)",
    re.IGNORECASE,
)


@dataclass
class HardwareSignals:
    """Raw hardware readings — the input to ``map_to_tier`` (§6.5)."""

    ram_bytes: int = 0
    cpu_cores_physical: int | None = None
    cpu_cores_logical: int | None = None
    has_avx2: bool = False
    usable_gpu: bool = False
    gpu_name: str | None = None
    gpu_vendor: str | None = None
    vram_bytes: int | None = None
    cuda_driver_major: int | None = None
    cuda_driver_minor: int | None = None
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


def _is_integrated_gpu_name(name: str) -> bool:
    clean = (name or "").strip()
    if not clean:
        return True
    lower = clean.lower()
    if any(hint in lower for hint in _DISCRETE_GPU_HINTS):
        return False
    return bool(_INTEGRATED_GPU_RE.search(clean))


def _probe_nvidia_nvml_gpus() -> list[tuple[str, int, str, int]]:
    """Return ``[(name, vram_bytes, vendor, priority)]`` via NVML across all GPUs."""
    candidates: list[tuple[str, int, str, int]] = []
    try:
        import pynvml

        pynvml.nvmlInit()
        try:
            count = int(pynvml.nvmlDeviceGetCount())
            for idx in range(count):
                handle = pynvml.nvmlDeviceGetHandleByIndex(idx)
                name = pynvml.nvmlDeviceGetName(handle)
                if isinstance(name, bytes):
                    name = name.decode("utf-8", "replace")
                mem = pynvml.nvmlDeviceGetMemoryInfo(handle)
                vram = int(mem.total)
                if vram >= _MIN_DISCRETE_VRAM_BYTES:
                    candidates.append((str(name).strip(), vram, "nvidia", 2))
        finally:
            pynvml.nvmlShutdown()
    except Exception:  # noqa: BLE001 - no NVIDIA GPU / driver / library
        pass
    return candidates


def _probe_windows_dxgi_gpus() -> list[tuple[str, int, str, int]]:
    """Probe discrete NVIDIA / AMD / Intel Arc GPUs on Windows via 64-bit DXGI."""
    if platform.system() != "Windows":
        return []

    class _LUID(ctypes.Structure):
        _fields_ = [("LowPart", ctypes.wintypes.DWORD), ("HighPart", ctypes.wintypes.LONG)]

    class _DXGI_ADAPTER_DESC1(ctypes.Structure):
        _fields_ = [
            ("Description", ctypes.wintypes.WCHAR * 128),
            ("VendorId", ctypes.wintypes.UINT),
            ("DeviceId", ctypes.wintypes.UINT),
            ("SubSysId", ctypes.wintypes.UINT),
            ("Revision", ctypes.wintypes.UINT),
            ("DedicatedVideoMemory", ctypes.c_size_t),
            ("DedicatedSystemMemory", ctypes.c_size_t),
            ("SharedSystemMemory", ctypes.c_size_t),
            ("AdapterLuid", _LUID),
            ("Flags", ctypes.wintypes.UINT),
        ]

    class _GUID(ctypes.Structure):
        _fields_ = [
            ("Data1", ctypes.wintypes.DWORD),
            ("Data2", ctypes.wintypes.WORD),
            ("Data3", ctypes.wintypes.WORD),
            ("Data4", ctypes.c_ubyte * 8),
        ]

    vendor_map = {
        0x10DE: "nvidia",
        0x1002: "amd",
        0x8086: "intel",
    }
    candidates: list[tuple[str, int, str, int]] = []
    factory = ctypes.c_void_p()
    rel_factory = None
    try:
        dxgi = ctypes.windll.dxgi  # type: ignore[attr-defined]
        iid = _GUID(
            0x770AAE78,
            0xF26F,
            0x4DBA,
            (ctypes.c_ubyte * 8)(0xA8, 0x29, 0x25, 0x3C, 0x83, 0xD1, 0xB3, 0x87),
        )
        hr = dxgi.CreateDXGIFactory1(ctypes.byref(iid), ctypes.byref(factory))
        if hr != 0 or not factory.value:
            return []

        vtbl = ctypes.cast(
            ctypes.cast(factory, ctypes.POINTER(ctypes.c_void_p))[0],
            ctypes.POINTER(ctypes.c_void_p),
        )
        enum_fn = ctypes.WINFUNCTYPE(
            ctypes.c_long,
            ctypes.c_void_p,
            ctypes.wintypes.UINT,
            ctypes.POINTER(ctypes.c_void_p),
        )(vtbl[12])
        rel_factory = ctypes.WINFUNCTYPE(ctypes.wintypes.ULONG, ctypes.c_void_p)(vtbl[2])

        idx = 0
        while True:
            adapter = ctypes.c_void_p()
            if enum_fn(factory, idx, ctypes.byref(adapter)) != 0 or not adapter.value:
                break
            idx += 1
            rel_adapter = None
            try:
                avtbl = ctypes.cast(
                    ctypes.cast(adapter, ctypes.POINTER(ctypes.c_void_p))[0],
                    ctypes.POINTER(ctypes.c_void_p),
                )
                desc_fn = ctypes.WINFUNCTYPE(
                    ctypes.c_long,
                    ctypes.c_void_p,
                    ctypes.POINTER(_DXGI_ADAPTER_DESC1),
                )(avtbl[10])
                rel_adapter = ctypes.WINFUNCTYPE(
                    ctypes.wintypes.ULONG, ctypes.c_void_p
                )(avtbl[2])
                desc = _DXGI_ADAPTER_DESC1()
                if desc_fn(adapter, ctypes.byref(desc)) != 0:
                    continue
                if desc.Flags & _DXGI_ADAPTER_FLAG_SOFTWARE:
                    continue
                vram = int(desc.DedicatedVideoMemory)
                if vram < _MIN_DISCRETE_VRAM_BYTES:
                    continue
                name = str(desc.Description).strip()
                if _is_integrated_gpu_name(name):
                    continue
                vendor = vendor_map.get(int(desc.VendorId))
                if vendor is None:
                    vendor = "unknown"
                candidates.append((name, vram, vendor, 1))
            finally:
                if rel_adapter is not None and adapter.value:
                    rel_adapter(adapter)
    except Exception:  # noqa: BLE001 - restricted VM/driver/non-Windows
        logger.debug("Windows DXGI GPU probe failed cleanly.", exc_info=True)
        return []
    finally:
        if rel_factory is not None and factory.value:
            rel_factory(factory)

    return candidates


def _probe_nvidia_cuda_driver() -> tuple[int | None, int | None]:
    """Return ``(major, minor)`` CUDA driver version supported by NVIDIA driver, or ``(None, None)``."""
    try:
        import pynvml

        pynvml.nvmlInit()
        try:
            ver = int(pynvml.nvmlSystemGetCudaDriverVersion_v2())
            if ver > 0:
                return ver // 1000, (ver % 1000) // 10
        finally:
            pynvml.nvmlShutdown()
    except Exception:  # noqa: BLE001 - no NVIDIA driver / older NVML
        pass
    return None, None
def _detect_gpu(signals: HardwareSignals) -> None:
    # Apple Silicon: unified memory doubles as GPU memory -> usable GPU (§6.3).
    if platform.system() == "Darwin" and platform.machine() in ("arm64", "aarch64"):
        signals.is_apple_silicon = True
        signals.usable_gpu = True
        signals.gpu_vendor = "apple"
        signals.gpu_name = "Apple Silicon (unified memory)"
        return

    candidates = _probe_nvidia_nvml_gpus() + _probe_windows_dxgi_gpus()
    if not candidates:
        logger.info("No usable discrete GPU detected; using the CPU-only path.")
        return

    # Prefer NVML over DXGI for the same physical GPU (NVML reports full VRAM
    # without the OS display reserve), otherwise pick the largest VRAM adapter.
    best_name, best_vram, best_vendor, _ = max(
        candidates,
        key=lambda item: (round(item[1] / (256 * 1024 * 1024)), item[3], item[1]),
    )
    signals.usable_gpu = True
    signals.gpu_name = best_name
    signals.gpu_vendor = best_vendor
    signals.vram_bytes = best_vram
    if best_vendor == "nvidia":
        signals.cuda_driver_major, signals.cuda_driver_minor = _probe_nvidia_cuda_driver()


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
