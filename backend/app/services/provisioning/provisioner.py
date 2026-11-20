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
            return art.identifier in ollama_client.list_models()
        if art.kind in (ArtifactKind.HF, ArtifactKind.URL):
            return _weights_present(art)
        if art.kind is ArtifactKind.PADDLE:
            from app.services.ocr.engines.paddle import models_present

            return models_present()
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


@dataclass
class DownloadState:
    tier: str
    artifacts: list[ArtifactProgress]
    running: bool
    started_at: str
    finished_at: str | None = None
    _by_name: dict[str, Artifact] = field(default_factory=dict, repr=False)

    @property
    def done(self) -> bool:
        return not self.running

    @property
    def failed(self) -> bool:
        return any(a.status == "failed" for a in self.artifacts)


# One machine-wide setup job at a time (setup is a rare, singular operation).
_state: DownloadState | None = None


class DownloadInProgressError(RuntimeError):
    """Raised when a download is requested while one is already running."""


def get_download_state() -> DownloadState | None:
    """The current/last download job's progress, or ``None`` if none has run."""
    return _state


def is_running() -> bool:
    return _state is not None and _state.running


def begin_download(tier: Tier) -> DownloadState:
    """Synchronously stake out the job (present weights → ``skipped``, the rest
    → ``pending``) and mark it running, so a concurrent request 409s race-free.

    Raises ``DownloadInProgressError`` if a job is already active. The actual
    fetching happens in ``run_download`` (a BackgroundTask).
    """
    global _state
    if is_running():
        raise DownloadInProgressError("A model download is already in progress.")

    weights = weights_for(tier)
    progresses: list[ArtifactProgress] = []
    by_name: dict[str, Artifact] = {}
    for art in weights:
        by_name[art.name] = art
        present = _artifact_present(art)
        progresses.append(
            ArtifactProgress(
                name=art.name,
                label=art.label,
                kind=art.kind.value,
                total_mb=art.approx_size_mb,
                status="skipped" if present else "pending",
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


def run_download() -> None:
    """Fetch every ``pending`` artifact of the active job (BackgroundTask body).

    Failures are captured per-artifact (status ``failed`` + a sanitized message) so
    one bad download never aborts the rest or crashes the worker. Marks the job
    finished at the end regardless.
    """
    state = _state
    if state is None:  # pragma: no cover - guarded by the route
        return
    try:
        for prog in state.artifacts:
            if prog.status != "pending":
                continue
            art = state._by_name.get(prog.name)
            if art is None:  # pragma: no cover - names come from the same manifest
                continue
            prog.status = "downloading"
            try:
                _fetch(art)
                prog.status = "done"
            except Exception as exc:  # noqa: BLE001 - report, don't crash the job
                prog.status = "failed"
                prog.error = _sanitize(exc)
                logger.warning("Download failed for %s", art.name, exc_info=True)
        if (
            state.tier == Tier.C.value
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
        ollama_client.ensure_ready(art.identifier)   # pulls if missing
    elif art.kind is ArtifactKind.HF:
        _download_hf(art)
    elif art.kind is ArtifactKind.URL:
        _download_url(art)
    elif art.kind is ArtifactKind.PADDLE:
        _download_paddle_models()
    else:  # pragma: no cover - only weights are queued for download
        raise ValueError(f"{art.kind} artifacts are not downloadable: {art.name}")


# Restrict huge multi-voice/model repos to just what a tier needs (confirmed at
# build time, like the model tags). Empty ⇒ full snapshot.
#
# These are not an optimization — without them the snapshots are enormous:
# `rhasspy/piper-voices` carries every voice in every language, and
# `ResembleAI/chatterbox` is 12.9 GB because it ships three multilingual variants
# plus duplicate .pt/.safetensors copies of each model. The English engine loads
# exactly the five files listed in `ChatterboxTTS.from_pretrained` (~3 GB), so
# the rest would be downloaded and never opened.
_HF_ALLOW_PATTERNS: dict[str, list[str]] = {
    "piper-voice": ["en/en_US/lessac/medium/*"],
    "chatterbox": [
        "ve.safetensors",
        "t3_cfg.safetensors",
        "s3gen.safetensors",
        "tokenizer.json",
        "conds.pt",
    ],
}


def _download_hf(art: Artifact) -> None:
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
    snapshot_download(**kwargs)


def _download_paddle_models() -> None:
    """Pre-fetch PaddleOCR's det/rec/cls models into ``MODELS_DIR`` (§7.3).

    PaddleOCR has no public download API — it fetches its models as a side effect
    of constructing the engine. So the "download" here is simply building the
    engine once with the local model dirs configured; PaddleOCR then populates
    them. Doing it at setup is what keeps first OCR offline (§2.2) instead of
    silently reaching for the network on the user's first document.
    """
    from app.services.ocr.engines.paddle import PaddleEngine

    engine = PaddleEngine()
    engine.close()


def _download_url(art: Artifact, chunk_size: int = 1 << 20) -> None:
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
    req = urllib.request.Request(art.identifier)
    if resume_from:
        req.add_header("Range", f"bytes={resume_from}-")

    mode = "ab" if resume_from else "wb"
    with urllib.request.urlopen(req) as resp, open(part, mode) as fh:  # noqa: S310
        while True:
            block = resp.read(chunk_size)
            if not block:
                break
            fh.write(block)

    if art.sha256:
        digest = hashlib.sha256(part.read_bytes()).hexdigest()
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
    for tier in (Tier.A, Tier.B, Tier.C):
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
        import ollama

        ollama.Client(host=settings.OLLAMA_HOST).delete(tag)
        return True
    except Exception:  # noqa: BLE001 - server down / model absent / old client
        logger.debug("Could not remove Ollama model %s", tag, exc_info=True)
        return False
