"""Readiness reporting + the weights-only download manager (Impl. Ref. §7.3–7.4).

Two jobs:

* **Readiness** — for a tier, report every manifest artifact as present or missing.
  Downloadable weights (Ollama/HF/URL) are checked against the local store; pip
  and system prerequisites are checked by import/``which`` and, when missing,
  reported with the exact install command (the v1 "guide the rest" scope — the app
  never installs pip packages or system binaries for itself).

* **Download** — fetch ONLY the selected tier's missing weights, tracking per-
  artifact progress in a small in-process state object the ``/setup/progress``
  endpoint reads. Ollama-hosted models are pulled via the local server; Hugging
  Face repos via ``snapshot_download``; raw URLs stream to disk with resume and a
  SHA-256 check. Each real fetch is isolated behind ``_fetch`` so the whole flow
  unit-tests offline with a fake fetcher — the same discipline as the engine layer.
"""

from __future__ import annotations

import importlib.util
import logging
import os
import shutil
import sys
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from app.core.config import settings
from app.core.tiers.tier import Tier
from app.services.models import ollama_client
from app.services.models.registry import nltk_punkt_present
from app.services.provisioning.manifest import (
    Artifact,
    ArtifactKind,
    artifacts_for,
    total_download_mb,
    weights_for,
)

logger = logging.getLogger(__name__)


# --------------------------------------------------------------------------- #
# Readiness
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class ArtifactReadiness:
    name: str
    label: str
    kind: str
    task: str
    downloadable: bool
    present: bool
    approx_size_mb: int
    action: str | None  # install command for a missing prerequisite; else None


@dataclass(frozen=True)
class TierReadiness:
    tier: str
    ready: bool
    artifacts: list[ArtifactReadiness]
    total_download_mb: int
    missing_download_mb: int


def tier_readiness(tier: Tier) -> TierReadiness:
    """Present/missing status for every artifact of a tier (§7.4)."""
    items: list[ArtifactReadiness] = []
    missing_dl = 0
    for art in artifacts_for(tier):
        present = _artifact_present(art)
        if art.downloadable and not present:
            missing_dl += art.approx_size_mb
        items.append(
            ArtifactReadiness(
                name=art.name,
                label=art.label,
                kind=art.kind.value,
                task=art.task,
                downloadable=art.downloadable,
                present=present,
                approx_size_mb=art.approx_size_mb,
                # Downloadable items are handled by the download button, so no
                # manual action; prerequisites carry their install command.
                action=None if (present or art.downloadable) else art.install_hint,
            )
        )
    return TierReadiness(
        tier=tier.value,
        ready=all(i.present for i in items),
        artifacts=items,
        total_download_mb=total_download_mb(tier),
        missing_download_mb=missing_dl,
    )


def _artifact_present(art: Artifact) -> bool:
    """Best-effort presence check; never raises (absence == not present)."""
    try:
        if art.kind is ArtifactKind.OLLAMA:
            installed = ollama_client.list_models()
            return (
                art.identifier in installed
                or ollama_client.alias_from_existing(art.identifier, installed=installed)
            )
        if art.kind in (ArtifactKind.HF, ArtifactKind.URL):
            return _weights_present(art)
        if art.kind is ArtifactKind.PIP:
            return _pip_present(art.identifier)
        if art.kind is ArtifactKind.SYSTEM:
            if shutil.which(art.identifier) is not None:
                return True
            if art.identifier == "ollama":
                explicit_bin = os.environ.get("VOXMIND_OLLAMA_BIN", "").strip()
                if explicit_bin and Path(explicit_bin).is_file():
                    return True
                return ollama_client.is_server_reachable()
            return False
    except Exception:  # noqa: BLE001 - any probe failure means "not present"
        logger.debug("Presence check failed for %s", art.name, exc_info=True)
    return False


def _pip_present(identifier: str) -> bool:
    if identifier == "nltk:punkt":       # NLTK data, not an importable module
        return nltk_punkt_present()
    if identifier in ("kokoro", "en_core_web_sm"):
        # Pure kokoro-onnx desktop builds replace PyTorch kokoro + spaCy completely (A1).
        try:
            if (
                importlib.util.find_spec("kokoro_onnx") is not None
                and importlib.util.find_spec("onnxruntime") is not None
            ):
                return True
        except (ImportError, ValueError):
            pass
    try:
        return importlib.util.find_spec(identifier) is not None
    except (ImportError, ValueError):
        return False


def _weights_dir(art: Artifact) -> Path:
    """Where a downloaded weight artifact lives (HF snapshot / URL file)."""
    return Path(settings.MODELS_DIR) / "weights" / art.name


def _weights_present(art: Artifact) -> bool:
    """Whether this artifact's weights are already on disk.

    Mirrors ``_download_hf``: path-materialized artifacts are checked as a
    directory, cache-resident ones by asking the hub whether the snapshot can be
    resolved **offline** (``local_files_only``), which is exactly the question
    the engine will ask when it loads.
    """
    if art.kind is ArtifactKind.HF and not art.local_files:
        if art.name == "kokoro":
            try:
                from app.services.audio.tts import kokoro_onnx_backend

                if kokoro_onnx_backend.voices_path().is_file() and (
                    kokoro_onnx_backend.model_path_for("fp32").is_file()
                    or kokoro_onnx_backend.model_path_for("fp16").is_file()
                    or kokoro_onnx_backend.model_path_for("int8").is_file()
                ):
                    return True
            except Exception:
                pass
        if _hf_cached(art):
            return True
        if art.name == "whisper-base-en":
            return (Path(settings.MODELS_DIR) / "whisper" / "model.bin").is_file()
        return False
    d = _weights_dir(art)
    return d.is_dir() and any(d.iterdir())


def _hf_cached(art: Artifact) -> bool:
    """True when the repo already resolves from the local HF cache."""
    try:
        from huggingface_hub import snapshot_download

        kwargs: dict = {"repo_id": art.identifier, "local_files_only": True}
        patterns = _HF_ALLOW_PATTERNS.get(art.name)
        if patterns:
            kwargs["allow_patterns"] = patterns
        snapshot_download(**kwargs)
        return True
    except Exception:  # noqa: BLE001 - not cached / hub unavailable
        return False


# --------------------------------------------------------------------------- #
# Download manager + progress
# --------------------------------------------------------------------------- #
@dataclass
class ArtifactProgress:
    name: str
    label: str
    kind: str
    total_mb: int
    status: str  # pending | downloading | done | skipped | failed
    error: str | None = None
    downloaded_bytes: int = 0
    total_bytes: int = 0
    percent: float = 0.0
    bytes_per_second: float = 0.0
    eta_seconds: int | None = None
    detail: str | None = None
    _started_mono: float | None = field(default=None, repr=False)
    _last_mono: float | None = field(default=None, repr=False)
    _last_bytes: int = field(default=0, repr=False)
    _ema_bps: float = field(default=0.0, repr=False)


def _approx_bytes(total_mb: int) -> int:
    return max(0, int(total_mb)) * 1024 * 1024


@dataclass
class DownloadState:
    tier: str
    artifacts: list[ArtifactProgress]
    running: bool
    started_at: str
    finished_at: str | None = None
    cancelled: bool = False
    _by_name: dict[str, Artifact] = field(default_factory=dict, repr=False)

    @property
    def done(self) -> bool:
        return not self.running

    @property
    def failed(self) -> bool:
        return any(a.status == "failed" for a in self.artifacts)

    def _active_artifacts(self) -> list[ArtifactProgress]:
        return [a for a in self.artifacts if a.status != "skipped"]

    @property
    def downloaded_bytes(self) -> int:
        return sum(max(0, a.downloaded_bytes) for a in self._active_artifacts())

    @property
    def total_bytes(self) -> int:
        return sum(
            max(a.total_bytes, _approx_bytes(a.total_mb), a.downloaded_bytes)
            for a in self._active_artifacts()
        )

    @property
    def overall_percent(self) -> float:
        active = self._active_artifacts()
        if not active or (self.done and not self.failed and not self.cancelled):
            return 100.0
        tot = self.total_bytes
        if tot <= 0:
            return 0.0
        pct = round(min(100.0, max(0.0, (self.downloaded_bytes / tot) * 100.0)), 1)
        if self.running and pct >= 100.0:
            return 99.9
        return pct

    @property
    def bytes_per_second(self) -> float:
        for art in self.artifacts:
            if art.status == "downloading":
                return round(max(0.0, art.bytes_per_second), 1)
        return 0.0

    @property
    def eta_seconds(self) -> int | None:
        if self.failed or self.cancelled:
            return None
        if self.done:
            return 0
        bps = self.bytes_per_second
        if bps <= 0:
            return None
        remaining = max(0, self.total_bytes - self.downloaded_bytes)
        return int(round(remaining / bps))


# One machine-wide setup job at a time (setup is a rare, singular operation).
_state: DownloadState | None = None
_active_progress: ArtifactProgress | None = None
_progress_lock = threading.Lock()
_cancel_event = threading.Event()


class DownloadCancelledError(RuntimeError):
    """Raised cooperatively when the user cancels an active model/runtime download."""

    is_download_cancelled = True


def _update_artifact_progress(
    prog: ArtifactProgress,
    downloaded_bytes: int,
    total_bytes: int,
    detail: str | None = None,
    *,
    now: float | None = None,
) -> None:
    """Thread-safely update byte progress, smoothed transfer speed, and ETA."""
    with _progress_lock:
        ts = time.monotonic() if now is None else now
        if prog._started_mono is None:
            prog._started_mono = ts

        if total_bytes > 0:
            prog.total_bytes = max(total_bytes, downloaded_bytes)
        elif prog.total_bytes <= 0:
            prog.total_bytes = _approx_bytes(prog.total_mb)

        prog.downloaded_bytes = max(prog.downloaded_bytes, max(0, int(downloaded_bytes)))
        if detail is not None:
            prog.detail = detail

        elapsed = max(0.0, ts - prog._started_mono)
        if prog._last_mono is not None and ts > prog._last_mono and prog.downloaded_bytes >= prog._last_bytes:
            dt = ts - prog._last_mono
            db = prog.downloaded_bytes - prog._last_bytes
            if dt >= 0.15 and db > 0:
                inst_bps = db / dt
                prog._ema_bps = (
                    inst_bps
                    if prog._ema_bps <= 0
                    else (0.3 * inst_bps + 0.7 * prog._ema_bps)
                )

        prog._last_mono = ts
        prog._last_bytes = prog.downloaded_bytes

        if elapsed >= 0.4 and prog.downloaded_bytes > 0:
            avg_bps = prog.downloaded_bytes / elapsed
            blended = (
                (0.5 * prog._ema_bps + 0.5 * avg_bps)
                if prog._ema_bps > 0
                else avg_bps
            )
            prog.bytes_per_second = round(max(0.0, blended), 1)

        eff_total = max(prog.total_bytes, _approx_bytes(prog.total_mb), prog.downloaded_bytes)
        if eff_total > 0:
            raw_pct = round(min(99.9, max(0.0, (prog.downloaded_bytes / eff_total) * 100.0)), 1)
            prog.percent = raw_pct
            if prog.bytes_per_second > 0:
                remaining = max(0, eff_total - prog.downloaded_bytes)
                prog.eta_seconds = int(round(remaining / prog.bytes_per_second))
        else:
            prog.eta_seconds = None


def _report_active_progress(
    downloaded_bytes: int, total_bytes: int, detail: str | None = None
) -> None:
    if _cancel_event.is_set():
        raise DownloadCancelledError("Download cancelled by user.")
    prog = _active_progress
    if prog is not None:
        _update_artifact_progress(prog, downloaded_bytes, total_bytes, detail)


class DownloadInProgressError(RuntimeError):
    """Raised when a download is requested while one is already running."""


def cancel_download() -> DownloadState | None:
    """Cooperatively cancel an active download job (or return the last state)."""
    state = _state
    if state is None:
        return None
    _cancel_event.set()
    with _progress_lock:
        if state.running:
            state.cancelled = True
            for prog in state.artifacts:
                if prog.status == "downloading":
                    prog.detail = "Cancelling…"
                    prog.bytes_per_second = 0.0
                    prog.eta_seconds = None
                elif prog.status == "pending":
                    prog.status = "cancelled"
                    prog.detail = "Cancelled"
    return state


def get_download_state() -> DownloadState | None:
    """The current/last download job's progress, or ``None`` if none has run."""
    return _state


def is_running() -> bool:
    return _state is not None and _state.running


def is_running_for(names: set[str] | frozenset[str]) -> bool:
    """True when an active download includes any artifact name in ``names``."""
    st = _state
    if st is None or not st.running:
        return False
    return any(prog.name in names for prog in st.artifacts)


def begin_download(tier: Tier) -> DownloadState:
    """Synchronously stake out the job (present weights → ``skipped``, the rest
    → ``pending``) and mark it running, so a concurrent request 409s race-free.

    Raises ``DownloadInProgressError`` if a job is already active. The actual
    fetching happens in ``run_download`` (a BackgroundTask).
    """
    global _state
    if is_running():
        raise DownloadInProgressError("A model download is already in progress.")
    _cancel_event.clear()

    raw_weights = weights_for(tier)
    # In pure kokoro-onnx desktop builds (torch/kokoro stripped, A1), expand the
    # logical "kokoro" TTS artifact into kokoro-onnx voices + tier-matched ONNX model.
    use_pure_onnx = (
        importlib.util.find_spec("kokoro") is None
        and importlib.util.find_spec("kokoro_onnx") is not None
    )
    weights: list[Artifact] = []
    for art in raw_weights:
        if use_pure_onnx and art.name == "kokoro":
            weights.append(
                Artifact(
                    name="kokoro-onnx-voices",
                    label="Kokoro ONNX Voices Bundle (v1.0)",
                    task="TTS",
                    kind=ArtifactKind.URL,
                    identifier=settings.KOKORO_ONNX_VOICES_URL,
                    approx_size_mb=27,
                )
            )
            if tier is Tier.A:
                weights.append(
                    Artifact(
                        name="kokoro-onnx-fp32",
                        label="Kokoro v1.0 ONNX (FP32 Studio)",
                        task="TTS",
                        kind=ArtifactKind.URL,
                        identifier=settings.KOKORO_ONNX_FP32_URL,
                        approx_size_mb=311,
                    )
                )
            else:
                weights.append(
                    Artifact(
                        name="kokoro-onnx-int8",
                        label="Kokoro v1.0 ONNX (INT8 Fast CPU)",
                        task="TTS",
                        kind=ArtifactKind.URL,
                        identifier=settings.KOKORO_ONNX_INT8_URL,
                        approx_size_mb=88,
                    )
                )
        else:
            weights.append(art)
    progresses: list[ArtifactProgress] = []
    by_name: dict[str, Artifact] = {}
    for art in weights:
        by_name[art.name] = art
        present = _artifact_present(art)
        approx_b = _approx_bytes(art.approx_size_mb)
        progresses.append(
            ArtifactProgress(
                name=art.name,
                label=art.label,
                kind=art.kind.value,
                total_mb=art.approx_size_mb,
                status="skipped" if present else "pending",
                downloaded_bytes=approx_b if present else 0,
                total_bytes=approx_b,
                percent=100.0 if present else 0.0,
                bytes_per_second=0.0,
                eta_seconds=0 if present else None,
                detail="Already installed" if present else "Waiting…",
            )
        )
    _state = DownloadState(
        tier=tier.value,
        artifacts=progresses,
        running=True,
        started_at=datetime.now(timezone.utc).isoformat(),
        _by_name=by_name,
    )
    return _state


def begin_fast_mode_download(tier: str = "C") -> DownloadState:
    """Start a targeted background download for optional Fast Mode weights (tier 'B' or 'C')."""
    global _state
    norm = (tier or "C").strip().upper()
    if norm not in ("B", "C"):
        raise ValueError(f"Unsupported Fast Mode tier: {tier!r}")
    if is_running():
        raise DownloadInProgressError("A model download is already in progress.")
    _cancel_event.clear()

    target_tier = Tier.B if norm == "B" else Tier.C
    target_model = (
        settings.OLLAMA_MODEL_TIER_B if norm == "B" else settings.OLLAMA_MODEL_TIER_C
    )
    fast_artifacts = [
        art
        for art in weights_for(target_tier)
        if art.kind is ArtifactKind.OLLAMA and art.identifier == target_model
    ]
    if not fast_artifacts:
        fast_artifacts = [
            Artifact(
                name="qwen3.5-4b" if norm == "B" else "qwen3.5-2b",
                label=(
                    "Qwen 3.5 4B (Q4) — balanced Fast Mode LLM"
                    if norm == "B"
                    else "Qwen 3.5 2B (Q4) — ultra-fast compact LLM"
                ),
                task="IMAGE/TEXT",
                kind=ArtifactKind.OLLAMA,
                identifier=target_model,
                approx_size_mb=3300 if norm == "B" else 1950,
            )
        ]

    progresses: list[ArtifactProgress] = []
    by_name: dict[str, Artifact] = {}
    for art in fast_artifacts:
        by_name[art.name] = art
        present = _artifact_present(art)
        approx_b = _approx_bytes(art.approx_size_mb)
        progresses.append(
            ArtifactProgress(
                name=art.name,
                label=art.label,
                kind=art.kind.value,
                total_mb=art.approx_size_mb,
                status="skipped" if present else "pending",
                downloaded_bytes=approx_b if present else 0,
                total_bytes=approx_b,
                percent=100.0 if present else 0.0,
                bytes_per_second=0.0,
                eta_seconds=0 if present else None,
                detail="Already installed" if present else "Waiting…",
            )
        )
    _state = DownloadState(
        tier=target_tier.value,
        artifacts=progresses,
        running=True,
        started_at=datetime.now(timezone.utc).isoformat(),
        _by_name=by_name,
    )
    return _state


def begin_tts_accel_download(precision: str = "fp32") -> DownloadState:
    """Start a background download of Kokoro ONNX voice & model weights (FP32, FP16, or INT8)."""
    global _state
    normalized = (precision or "fp32").strip().lower()
    if normalized not in ("fp32", "fp16", "int8"):
        raise ValueError(f"Unsupported Kokoro ONNX precision: {precision!r}")
    if is_running():
        raise DownloadInProgressError("A model download is already in progress.")
    _cancel_event.clear()

    if normalized == "int8":
        model_art = Artifact(
            name="kokoro-onnx-int8",
            label="Kokoro v1.0 ONNX (INT8 Fast CPU)",
            task="TTS",
            kind=ArtifactKind.URL,
            identifier=settings.KOKORO_ONNX_INT8_URL,
            approx_size_mb=88,
        )
    elif normalized == "fp16":
        model_art = Artifact(
            name="kokoro-onnx-fp16",
            label="Kokoro v1.0 ONNX (FP16 Compact)",
            task="TTS",
            kind=ArtifactKind.URL,
            identifier=settings.KOKORO_ONNX_FP16_URL,
            approx_size_mb=169,
        )
    else:
        model_art = Artifact(
            name="kokoro-onnx-fp32",
            label="Kokoro v1.0 ONNX (FP32 Studio)",
            task="TTS",
            kind=ArtifactKind.URL,
            identifier=settings.KOKORO_ONNX_FP32_URL,
            approx_size_mb=311,
        )
    voices_art = Artifact(
        name="kokoro-onnx-voices",
        label="Kokoro ONNX Voices Bundle (v1.0)",
        task="TTS",
        kind=ArtifactKind.URL,
        identifier=settings.KOKORO_ONNX_VOICES_URL,
        approx_size_mb=27,
    )

    progresses: list[ArtifactProgress] = []
    by_name: dict[str, Artifact] = {}
    for art in (voices_art, model_art):
        by_name[art.name] = art
        present = _artifact_present(art)
        approx_b = _approx_bytes(art.approx_size_mb)
        progresses.append(
            ArtifactProgress(
                name=art.name,
                label=art.label,
                kind=art.kind.value,
                total_mb=art.approx_size_mb,
                status="skipped" if present else "pending",
                downloaded_bytes=approx_b if present else 0,
                total_bytes=approx_b,
                percent=100.0 if present else 0.0,
                bytes_per_second=0.0,
                eta_seconds=0 if present else None,
                detail="Already installed" if present else "Waiting…",
            )
        )
    _state = DownloadState(
        tier=Tier.B.value,
        artifacts=progresses,
        running=True,
        started_at=datetime.now(timezone.utc).isoformat(),
        _by_name=by_name,
    )
    return _state


def begin_tts_runtime_download(
    kind: str, label: str | None = None, approx_size_mb: int = 96
) -> DownloadState:
    """Start a background download of an isolated CUDA or OpenVINO speech runtime."""
    global _state
    from app.services.audio.tts import accel_runtime

    norm = (kind or "").strip().lower()
    if norm not in ("cuda", "openvino"):
        raise ValueError(f"Unsupported speech runtime kind: {kind!r}")
    if is_running():
        raise DownloadInProgressError("A model download is already in progress.")
    _cancel_event.clear()

    art = Artifact(
        name=f"tts-runtime-{norm}",
        label=label or f"Speech Accelerator Runtime ({norm.upper()})",
        task="TTS",
        kind=ArtifactKind.URL,
        identifier=f"tts-runtime://{norm}",
        approx_size_mb=max(1, int(approx_size_mb)),
    )
    present = accel_runtime.is_runtime_installed(norm)
    approx_b = _approx_bytes(art.approx_size_mb)
    prog = ArtifactProgress(
        name=art.name,
        label=art.label,
        kind=art.kind.value,
        total_mb=art.approx_size_mb,
        status="skipped" if present else "pending",
        downloaded_bytes=approx_b if present else 0,
        total_bytes=approx_b,
        percent=100.0 if present else 0.0,
        bytes_per_second=0.0,
        eta_seconds=0 if present else None,
        detail="Already installed" if present else "Waiting…",
    )
    _state = DownloadState(
        tier=Tier.B.value,
        artifacts=[prog],
        running=True,
        started_at=datetime.now(timezone.utc).isoformat(),
        _by_name={art.name: art},
    )
    return _state


def _begin_custom_artifacts_download(
    artifacts: list[Artifact], *, tier_label: str = "B"
) -> DownloadState:
    global _state
    if is_running():
        raise DownloadInProgressError("A model download is already in progress.")
    _cancel_event.clear()
    progresses: list[ArtifactProgress] = []
    by_name: dict[str, Artifact] = {}
    for art in artifacts:
        by_name[art.name] = art
        present = _artifact_present(art)
        approx_b = _approx_bytes(art.approx_size_mb)
        progresses.append(
            ArtifactProgress(
                name=art.name,
                label=art.label,
                kind=art.kind.value,
                total_mb=art.approx_size_mb,
                status="skipped" if present else "pending",
                downloaded_bytes=approx_b if present else 0,
                total_bytes=approx_b,
                percent=100.0 if present else 0.0,
                bytes_per_second=0.0,
                eta_seconds=0 if present else None,
                detail="Already installed" if present else "Waiting…",
            )
        )
    _state = DownloadState(
        tier=tier_label,
        artifacts=progresses,
        running=True,
        started_at=datetime.now(timezone.utc).isoformat(),
        _by_name=by_name,
    )
    return _state


def begin_piper_turbo_download() -> DownloadState:
    """Download Piper Neural Light ONNX voice + JSON config (B4)."""
    return _begin_custom_artifacts_download(
        [
            Artifact(
                name="piper-turbo-config",
                label="Piper Turbo Voice Config",
                task="TTS",
                kind=ArtifactKind.URL,
                identifier=settings.PIPER_TURBO_CONFIG_URL,
                approx_size_mb=1,
            ),
            Artifact(
                name="piper-turbo-onnx",
                label=f"Piper Turbo ONNX ({settings.PIPER_TURBO_VOICE_ID})",
                task="TTS",
                kind=ArtifactKind.URL,
                identifier=settings.PIPER_TURBO_ONNX_URL,
                approx_size_mb=62,
            ),
        ]
    )


def begin_embeddings_download() -> DownloadState:
    """Download quantized INT8 all-MiniLM-L6-v2 ONNX embedder + vocab (A8)."""
    return _begin_custom_artifacts_download(
        [
            Artifact(
                name="minilm-l6-vocab",
                label="MiniLM-L6-v2 WordPiece Vocabulary",
                task="RAG",
                kind=ArtifactKind.URL,
                identifier=settings.EMBEDDING_VOCAB_URL,
                approx_size_mb=1,
            ),
            Artifact(
                name="minilm-l6-int8",
                label="all-MiniLM-L6-v2 INT8 ONNX Embedder",
                task="RAG",
                kind=ArtifactKind.URL,
                identifier=settings.EMBEDDING_ONNX_URL,
                approx_size_mb=23,
            ),
        ]
    )


def begin_moonshine_stt_download() -> DownloadState:
    """Download Moonshine Tiny quantized ONNX encoder + decoder + tokenizer (B2)."""
    return _begin_custom_artifacts_download(
        [
            Artifact(
                name="moonshine-tiny-tokenizer",
                label="Moonshine Tiny Tokenizer",
                task="STT",
                kind=ArtifactKind.URL,
                identifier=settings.MOONSHINE_TOKENIZER_URL,
                approx_size_mb=1,
            ),
            Artifact(
                name="moonshine-tiny-encoder",
                label="Moonshine Tiny INT8 Encoder",
                task="STT",
                kind=ArtifactKind.URL,
                identifier=settings.MOONSHINE_ENCODER_URL,
                approx_size_mb=12,
            ),
            Artifact(
                name="moonshine-tiny-decoder",
                label="Moonshine Tiny INT8 Decoder",
                task="STT",
                kind=ArtifactKind.URL,
                identifier=settings.MOONSHINE_DECODER_URL,
                approx_size_mb=18,
            ),
        ]
    )


def begin_cpu_vision_download() -> DownloadState:
    """Pull the lightweight CPU Vision model (e.g. moondream) via Ollama (B3)."""
    tag = (settings.VISION_CPU_MODEL or "moondream:latest").strip()
    return _begin_custom_artifacts_download(
        [
            Artifact(
                name="vision-cpu-vlm",
                label=f"Fast CPU Vision Model ({tag})",
                task="IMAGE",
                kind=ArtifactKind.OLLAMA,
                identifier=tag,
                approx_size_mb=1700,
            )
        ]
    )


def run_download() -> None:
    """Fetch every ``pending`` artifact of the active job (BackgroundTask body).

    Failures are captured per-artifact (status ``failed`` + a sanitized message) so
    one bad download never aborts the rest or crashes the worker. Marks the job
    finished at the end regardless.
    """
    global _active_progress
    state = _state
    if state is None:  # pragma: no cover - guarded by the route
        return
    try:
        for prog in state.artifacts:
            if _cancel_event.is_set():
                with _progress_lock:
                    state.cancelled = True
                    for rem in state.artifacts:
                        if rem.status == "pending":
                            rem.status = "cancelled"
                            rem.detail = "Cancelled"
                break
            if prog.status != "pending":
                continue
            art = state._by_name.get(prog.name)
            if art is None:  # pragma: no cover - names come from the same manifest
                continue
            with _progress_lock:
                prog.status = "downloading"
                prog._started_mono = time.monotonic()
                prog._last_mono = prog._started_mono
                prog._last_bytes = 0
                prog._ema_bps = 0.0
                prog.detail = "Connecting…"
            _active_progress = prog
            try:
                _fetch(art)
                with _progress_lock:
                    final_total = max(
                        prog.total_bytes,
                        prog.downloaded_bytes,
                        _approx_bytes(prog.total_mb),
                    )
                    prog.status = "done"
                    prog.total_bytes = final_total
                    prog.downloaded_bytes = final_total
                    prog.percent = 100.0
                    prog.bytes_per_second = 0.0
                    prog.eta_seconds = 0
                    prog.detail = "Ready"
            except DownloadCancelledError:
                with _progress_lock:
                    prog.status = "cancelled"
                    prog.error = None
                    prog.bytes_per_second = 0.0
                    prog.eta_seconds = None
                    prog.detail = "Cancelled"
                    state.cancelled = True
                    for rem in state.artifacts:
                        if rem.status == "pending":
                            rem.status = "cancelled"
                            rem.detail = "Cancelled"
                logger.info("Download cancelled by user during %s", art.name)
                break
            except Exception as exc:  # noqa: BLE001 - report, don't crash the job
                with _progress_lock:
                    prog.status = "failed"
                    prog.error = _sanitize(exc)
                    prog.bytes_per_second = 0.0
                    prog.eta_seconds = None
                    prog.detail = "Failed"
                logger.warning("Download failed for %s", art.name, exc_info=True)
            finally:
                _active_progress = None
        if (
            not state.cancelled
            and not _cancel_event.is_set()
            and state.tier == Tier.D.value
            and not nltk_punkt_present()
            and "pytest" not in sys.modules
        ):
            try:
                download_nltk_punkt()
            except Exception:  # noqa: BLE001 - extractive fallback still surfaces hint if offline
                logger.warning("Optional NLTK punkt download failed", exc_info=True)
    finally:
        state.running = False
        state.finished_at = datetime.now(timezone.utc).isoformat()


def download_nltk_punkt() -> None:
    """Download ``punkt`` and ``punkt_tab`` into ``NLTK_DATA_DIR`` for Tier C ``sumy``."""
    import nltk

    dest = Path(settings.NLTK_DATA_DIR).resolve()
    dest.mkdir(parents=True, exist_ok=True)
    dest_str = str(dest)
    if dest_str not in nltk.data.path:
        nltk.data.path.insert(0, dest_str)
    for pkg in ("punkt", "punkt_tab"):
        nltk.download(pkg, download_dir=dest_str, quiet=True)


def _sanitize(exc: Exception) -> str:
    """A short, user-facing message — never a raw traceback."""
    msg = str(exc).strip() or exc.__class__.__name__
    return msg[:300]


# --------------------------------------------------------------------------- #
# The real fetchers — the single mock point for offline tests.
# --------------------------------------------------------------------------- #
def _fetch(art: Artifact) -> None:
    """Download one weight artifact by kind. Prerequisites never reach here."""
    if art.kind is ArtifactKind.OLLAMA:
        ollama_client.ensure_ready(
            art.identifier, on_progress=_report_active_progress
        )   # pulls if missing
    elif art.kind is ArtifactKind.HF:
        _download_hf(art, on_progress=_report_active_progress)
    elif art.kind is ArtifactKind.URL:
        if art.identifier.startswith("tts-runtime://"):
            from app.services.audio.tts import accel_runtime

            kind = art.identifier[len("tts-runtime://"):]
            accel_runtime.install_runtime(kind, on_progress=_report_active_progress)
        else:
            _download_url(art, on_progress=_report_active_progress)
    else:  # pragma: no cover - only weights are queued for download
        raise ValueError(f"{art.kind} artifacts are not downloadable: {art.name}")


# Restrict multi-voice/model repos to just what a tier needs when needed.
_HF_ALLOW_PATTERNS: dict[str, list[str]] = {}


def _make_hf_tqdm_class(
    expected_total_bytes: int,
    on_progress: Callable[[int, int, str | None], None] | None,
) -> type:
    """Build a thread-safe ``tqdm`` subclass aggregating parallel HF downloads."""
    from huggingface_hub.utils import tqdm as hf_tqdm

    lock = threading.Lock()
    bars: dict[int, tuple[int, int]] = {}

    class _TrackedHfTqdm(hf_tqdm):
        def __init__(self, *args, **kwargs):
            unit = str(kwargs.get("unit") or "")
            unit_scale = bool(kwargs.get("unit_scale"))
            total_arg = int(kwargs.get("total") or 0)
            self._track_bytes = unit == "B" or unit_scale or total_arg >= 4096
            self._tracked_n = int(kwargs.get("initial") or 0)
            self._tracked_total = total_arg
            self._bar_key = id(self)
            kwargs["disable"] = True
            super().__init__(*args, **kwargs)
            if self._track_bytes and on_progress is not None:
                with lock:
                    bars[self._bar_key] = (
                        self._tracked_n,
                        max(int(getattr(self, "total", 0) or 0), self._tracked_total),
                    )
                    self._emit()

        def update(self, n: int | float = 1):
            res = super().update(n)
            if self._track_bytes and on_progress is not None:
                if n:
                    self._tracked_n += int(n)
                with lock:
                    prev_n, prev_t = bars.get(self._bar_key, (0, 0))
                    cur_t = max(
                        prev_t,
                        self._tracked_total,
                        int(getattr(self, "total", 0) or 0),
                    )
                    bars[self._bar_key] = (max(prev_n, self._tracked_n), cur_t)
                    self._emit()
            return res

        def close(self):
            try:
                return super().close()
            finally:
                if self._track_bytes and on_progress is not None:
                    with lock:
                        prev_n, prev_t = bars.get(self._bar_key, (0, 0))
                        cur_n = max(prev_n, self._tracked_n, int(getattr(self, "n", 0) or 0))
                        cur_t = max(prev_t, self._tracked_total, int(getattr(self, "total", 0) or 0))
                        bars[self._bar_key] = (cur_n, cur_t)
                        self._emit()

        def _emit(self) -> None:
            sum_completed = sum(c for c, _ in bars.values())
            sum_total = max(expected_total_bytes, sum(t for _, t in bars.values()))
            on_progress(sum_completed, sum_total, "Downloading model files…")  # type: ignore[misc]

    return _TrackedHfTqdm


def _download_hf(
    art: Artifact,
    on_progress: Callable[[int, int, str | None], None] | None = None,
) -> None:
    """Fetch a Hugging Face repo for this artifact.

    Two destinations, chosen by ``art.local_files`` (see the manifest):

    * **True**  — materialize real files under ``MODELS_DIR/weights/<name>``, for
      engines that load from a file path (Piper).
    * **False** — leave them in the shared HF cache, which ``config`` already
      points inside ``MODELS_DIR``. Kokoro and Chatterbox resolve their weights
      by repo id through ``huggingface_hub`` and accept no cache argument, so
      downloading here populates exactly the cache they will read from.
    """
    from huggingface_hub import snapshot_download

    kwargs: dict = {"repo_id": art.identifier}
    patterns = _HF_ALLOW_PATTERNS.get(art.name)
    if patterns:
        kwargs["allow_patterns"] = patterns
    if art.local_files:
        dest = _weights_dir(art)
        dest.mkdir(parents=True, exist_ok=True)
        kwargs["local_dir"] = str(dest)

    if on_progress is not None:
        expected_total_bytes = _approx_bytes(art.approx_size_mb)
        try:
            dry_info = snapshot_download(**kwargs, dry_run=True)
            dry_sum = sum(
                int(getattr(item, "file_size", 0) or 0)
                for item in dry_info
                if getattr(item, "will_download", True)
            )
            if dry_sum > 0:
                expected_total_bytes = dry_sum
        except Exception:  # noqa: BLE001 - fall back to manifest approx size
            pass
        on_progress(0, expected_total_bytes, "Resolving model files…")
        kwargs["tqdm_class"] = _make_hf_tqdm_class(expected_total_bytes, on_progress)

    snapshot_download(**kwargs)


def _download_url(
    art: Artifact,
    chunk_size: int = 1 << 20,
    on_progress: Callable[[int, int, str | None], None] | None = None,
) -> None:
    """Stream a direct-URL artifact to disk with resume + SHA-256 verification.

    Dormant today (no URL artifacts in the manifest) but wired per §7.3's
    "resume on failure, verify checksums before activating". Resumes a partial
    ``.part`` file via an HTTP Range request, then atomically renames on success.
    """
    import hashlib
    import urllib.request

    dest_dir = _weights_dir(art)
    dest_dir.mkdir(parents=True, exist_ok=True)
    final = dest_dir / Path(art.identifier).name
    part = final.with_suffix(final.suffix + ".part")

    resume_from = part.stat().st_size if part.exists() else 0
    req = urllib.request.Request(
        art.identifier,
        headers={"User-Agent": "VoxMind/1.0"},
    )
    if resume_from:
        req.add_header("Range", f"bytes={resume_from}-")

    if _cancel_event.is_set():
        raise DownloadCancelledError("Download cancelled by user.")

    try:
        with urllib.request.urlopen(req, timeout=60) as resp:  # noqa: S310
            resp_status = getattr(resp, "status", None)
            if resume_from and resp_status == 200:
                # Origin ignored Range and returned the full body from offset 0.
                resume_from = 0
            mode = "ab" if resume_from else "wb"
            downloaded = resume_from
            content_len = resp.headers.get("Content-Length")
            total = (
                (resume_from + int(content_len))
                if content_len and content_len.isdigit()
                else 0
            )
            with open(part, mode) as fh:
                if on_progress is not None:
                    on_progress(downloaded, total, "Downloading…")
                while True:
                    if _cancel_event.is_set():
                        raise DownloadCancelledError("Download cancelled by user.")
                    block = resp.read(chunk_size)
                    if not block:
                        break
                    fh.write(block)
                    downloaded += len(block)
                    if on_progress is not None:
                        on_progress(downloaded, total, "Downloading…")
    except DownloadCancelledError:
        part.unlink(missing_ok=True)
        raise

    if art.sha256:
        hasher = hashlib.sha256()
        with open(part, "rb") as fh:
            while True:
                buf = fh.read(chunk_size)
                if not buf:
                    break
                hasher.update(buf)
        digest = hasher.hexdigest()
        if digest.lower() != art.sha256.lower():
            part.unlink(missing_ok=True)
            raise ValueError(f"Checksum mismatch for {art.name} (expected {art.sha256}).")

    part.replace(final)


# --------------------------------------------------------------------------- #
# Cleanup (§7.4 — free disk when switching tiers)
# --------------------------------------------------------------------------- #
def cleanup_other_tiers(keep: Tier) -> list[str]:
    """Remove downloaded weights that belong to tiers other than ``keep``.

    Deletes HF/URL weight directories and best-effort removes other tiers' Ollama
    models. Never touches ``keep``'s artifacts. Returns the names removed.
    """
    keep_names = {a.name for a in artifacts_for(keep)}
    removed: list[str] = []
    for tier in (Tier.A, Tier.B, Tier.C, Tier.D):
        if tier is keep:
            continue
        for art in weights_for(tier):
            if art.name in keep_names:
                continue  # shared with the kept tier — leave it
            if art.kind is ArtifactKind.OLLAMA:
                if _remove_ollama(art.identifier):
                    removed.append(art.name)
            else:
                d = _weights_dir(art)
                if d.is_dir():
                    shutil.rmtree(d, ignore_errors=True)
                    removed.append(art.name)
    return removed


def _remove_ollama(tag: str) -> bool:
    """Best-effort ``ollama rm <tag>``; returns True if a removal was attempted."""
    try:
        ollama_client._fetch_client(settings.OLLAMA_HOST, short_timeout=True).delete(tag)
        ollama_client.invalidate_models_cache(settings.OLLAMA_HOST)
        return True
    except Exception:  # noqa: BLE001 - server down / model absent / old client
        logger.debug("Could not remove Ollama model %s", tag, exc_info=True)
        return False
