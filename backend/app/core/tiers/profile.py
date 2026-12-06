"""Hardware-adaptive runtime profile engine.

Computes one fixed, device-tailored ``RuntimeProfile`` for ``(signals, tier)``
so the exact same model (e.g. ``gemma4:12b`` on 12 GB vs. 16 GB VRAM, or
``qwen3.5:4b`` on a 4-core CPU-only laptop vs. an 8 GB dGPU) runs with optimal
context window, chunk sizes, thread count, thinking setting, and memory eviction
policy without oscillating ``num_ctx`` and triggering Ollama model reloads.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, replace

from app.core.config import settings
from app.core.tiers.detection import HardwareSignals
from app.core.tiers.mapping import (
    RAM_12G_MIN,
    RAM_16G_MIN,
    RAM_24G_MIN,
    RAM_32G_MIN,
    VRAM_4G_MIN,
    VRAM_6G_MIN,
    VRAM_8G_MIN,
    VRAM_12G_MIN,
    VRAM_16G_MIN,
)
from app.core.tiers.tier import Tier, get_active_tier


@dataclass(frozen=True)
class RuntimeProfile:
    """Per-device execution parameters for the active tier."""

    tier: Tier
    model: str | None
    mode_label: str
    num_ctx: int
    kv_cache_quantized: bool
    chunk_chars: int
    anchor_chars: int
    study_pack_chars: int
    collection_chat_chars: int
    diagram_chars: int
    podcast_chars: int
    code_study_chars: int
    allow_thinking: bool
    keep_alive: str
    num_thread: int | None
    strict_sequential: bool
    gpu_offload: str  # "full" | "partial" | "none"

    @property
    def summarize_chunk_chars(self) -> int:
        """Larger chunk window for Summarize on 16K-ctx Tier B hosts without enlarging Explain."""
        if self.tier is Tier.B and self.num_ctx >= 16384 and self.chunk_chars < 26000:
            return 26000
        return self.chunk_chars


def is_kv_cache_quantized() -> bool:
    """True when Ollama is configured with Flash Attention + quantized KV cache."""
    if settings.OLLAMA_KV_CACHE_QUANTIZED is not None:
        return bool(settings.OLLAMA_KV_CACHE_QUANTIZED)
    managed = os.environ.get("VOXMIND_OLLAMA_KV_QUANTIZED", "").strip().lower()
    if managed in {"1", "true", "yes", "on"}:
        return True
    if managed in {"0", "false", "no", "off"}:
        return False
    kv_type = os.environ.get("OLLAMA_KV_CACHE_TYPE", "").strip().lower()
    return kv_type.startswith("q")


def _model_for_tier(tier: Tier) -> str | None:
    if tier is Tier.A:
        return settings.OLLAMA_MODEL_TIER_A
    if tier is Tier.B:
        return settings.OLLAMA_MODEL_TIER_B
    if tier is Tier.C:
        return settings.OLLAMA_MODEL_TIER_C
    return None


def compute_runtime_profile(
    signals: HardwareSignals,
    tier: Tier,
    *,
    usable_gpu: bool | None = None,
    kv_quantized: bool | None = None,
) -> RuntimeProfile:
    """Compute an optimal, fixed runtime profile for ``(signals, tier)``."""
    gpu_ok = signals.usable_gpu if usable_gpu is None else usable_gpu
    ram = int(signals.ram_bytes or 0)
    vram = int(signals.vram_bytes or 0) if (gpu_ok and not signals.is_apple_silicon) else 0
    apple = bool(gpu_ok and signals.is_apple_silicon)
    phys_cores = (
        max(1, int(signals.cpu_cores_physical))
        if signals.cpu_cores_physical and signals.cpu_cores_physical > 0
        else None
    )
    eff_cores = int(signals.cpu_cores_physical or signals.cpu_cores_logical or 0)
    kv_q = is_kv_cache_quantized() if kv_quantized is None else kv_quantized
    model = _model_for_tier(tier)

    if tier is Tier.A:
        if (gpu_ok and not apple and vram >= VRAM_16G_MIN) or (apple and ram >= RAM_32G_MIN):
            profile = RuntimeProfile(
                tier=tier,
                model=model,
                mode_label="GPU full",
                num_ctx=32768,
                kv_cache_quantized=kv_q,
                chunk_chars=48000,
                anchor_chars=36000,
                study_pack_chars=32000,
                collection_chat_chars=28000,
                diagram_chars=24000,
                podcast_chars=28000,
                code_study_chars=4500,
                allow_thinking=True,
                keep_alive=settings.OLLAMA_KEEP_ALIVE,
                num_thread=None,
                strict_sequential=False,
                gpu_offload="full",
            )
        elif (gpu_ok and not apple and vram >= VRAM_12G_MIN) or (apple and ram >= RAM_24G_MIN):
            if kv_q or apple:
                profile = RuntimeProfile(
                    tier=tier,
                    model=model,
                    mode_label="GPU tuned (12 GB · Q8 KV)" if not apple else "Apple 24 GB tuned",
                    num_ctx=16384,
                    kv_cache_quantized=kv_q,
                    chunk_chars=28000,
                    anchor_chars=20000,
                    study_pack_chars=18000,
                    collection_chat_chars=18000,
                    diagram_chars=16000,
                    podcast_chars=18000,
                    code_study_chars=4500,
                    allow_thinking=False,
                    keep_alive=settings.OLLAMA_KEEP_ALIVE,
                    num_thread=None,
                    strict_sequential=True,
                    gpu_offload="full",
                )
            else:
                # Safer fallback when connecting to an external/host Ollama server
                # whose KV cache quantization is unknown or FP16.
                profile = RuntimeProfile(
                    tier=tier,
                    model=model,
                    mode_label="GPU tuned (12 GB · safe fallback)",
                    num_ctx=12288,
                    kv_cache_quantized=False,
                    chunk_chars=22000,
                    anchor_chars=16000,
                    study_pack_chars=14000,
                    collection_chat_chars=14000,
                    diagram_chars=12000,
                    podcast_chars=14000,
                    code_study_chars=4500,
                    allow_thinking=False,
                    keep_alive="6m",
                    num_thread=None,
                    strict_sequential=True,
                    gpu_offload="full",
                )
        elif (gpu_ok and not apple and vram >= VRAM_8G_MIN) or (apple and ram >= RAM_16G_MIN) or (not gpu_ok and ram >= RAM_24G_MIN):
            profile = RuntimeProfile(
                tier=tier,
                model=model,
                mode_label="GPU partial offload" if gpu_ok else "CPU-paced (24 GB+)",
                num_ctx=8192,
                kv_cache_quantized=kv_q,
                chunk_chars=14000,
                anchor_chars=11000,
                study_pack_chars=10000,
                collection_chat_chars=10000,
                diagram_chars=10000,
                podcast_chars=10000,
                code_study_chars=4500,
                allow_thinking=False,
                keep_alive="4m",
                num_thread=phys_cores,
                strict_sequential=True,
                gpu_offload="partial" if gpu_ok else "none",
            )
        else:
            profile = RuntimeProfile(
                tier=tier,
                model=model,
                mode_label="CPU tight (override)",
                num_ctx=4096,
                kv_cache_quantized=kv_q,
                chunk_chars=7500,
                anchor_chars=6000,
                study_pack_chars=6000,
                collection_chat_chars=6000,
                diagram_chars=5500,
                podcast_chars=6000,
                code_study_chars=3000,
                allow_thinking=False,
                keep_alive="0",
                num_thread=phys_cores,
                strict_sequential=True,
                gpu_offload="partial" if gpu_ok else "none",
            )
    elif tier is Tier.B:
        if (gpu_ok and not apple and vram >= VRAM_8G_MIN) or (apple and ram >= RAM_16G_MIN):
            profile = RuntimeProfile(
                tier=tier,
                model=model,
                mode_label="GPU fast",
                num_ctx=16384,
                kv_cache_quantized=kv_q,
                chunk_chars=30000,
                anchor_chars=20000,
                study_pack_chars=16000,
                collection_chat_chars=14000,
                diagram_chars=14000,
                podcast_chars=20000,
                code_study_chars=4500,
                allow_thinking=False,
                keep_alive=settings.OLLAMA_KEEP_ALIVE,
                num_thread=None,
                strict_sequential=(ram < RAM_12G_MIN),
                gpu_offload="full",
            )
        elif gpu_ok and not apple and vram >= VRAM_6G_MIN:
            profile = RuntimeProfile(
                tier=tier,
                model=model,
                mode_label="GPU tuned (6 GB)",
                num_ctx=8192,
                kv_cache_quantized=kv_q,
                chunk_chars=16000,
                anchor_chars=12000,
                study_pack_chars=12000,
                collection_chat_chars=11000,
                diagram_chars=10000,
                podcast_chars=12000,
                code_study_chars=4500,
                allow_thinking=False,
                keep_alive="5m",
                num_thread=None,
                strict_sequential=(ram < RAM_12G_MIN),
                gpu_offload="full",
            )
        elif (
            (gpu_ok and not apple and vram >= VRAM_4G_MIN and ram >= RAM_12G_MIN)
            or (not gpu_ok and ram >= RAM_12G_MIN and eff_cores >= 6)
        ):
            profile = RuntimeProfile(
                tier=tier,
                model=model,
                mode_label="GPU partial offload" if gpu_ok else "CPU-paced",
                num_ctx=16384 if ram >= RAM_16G_MIN else 8192,
                kv_cache_quantized=kv_q,
                chunk_chars=16000,
                anchor_chars=12000,
                study_pack_chars=12000,
                collection_chat_chars=11000,
                diagram_chars=10000,
                podcast_chars=12000,
                code_study_chars=4500,
                allow_thinking=False,
                keep_alive="6m" if ram >= RAM_16G_MIN else "4m",
                num_thread=phys_cores,
                strict_sequential=True,
                gpu_offload="partial" if gpu_ok else "none",
            )
        elif ram >= RAM_12G_MIN and eff_cores >= 4 and signals.has_avx2:
            profile = RuntimeProfile(
                tier=tier,
                model=model,
                mode_label="CPU-paced",
                num_ctx=16384 if ram >= RAM_16G_MIN else 8192,
                kv_cache_quantized=kv_q,
                chunk_chars=12000,
                anchor_chars=10000,
                study_pack_chars=10000,
                collection_chat_chars=10000,
                diagram_chars=9000,
                podcast_chars=10000,
                code_study_chars=4000,
                allow_thinking=False,
                keep_alive="6m" if ram >= RAM_16G_MIN else "4m",
                num_thread=phys_cores,
                strict_sequential=True,
                gpu_offload="none",
            )
        else:
            profile = RuntimeProfile(
                tier=tier,
                model=model,
                mode_label="CPU tight",
                num_ctx=4096,
                kv_cache_quantized=kv_q,
                chunk_chars=7500,
                anchor_chars=6000,
                study_pack_chars=6000,
                collection_chat_chars=6000,
                diagram_chars=5500,
                podcast_chars=6000,
                code_study_chars=3000,
                allow_thinking=False,
                keep_alive="0",
                num_thread=phys_cores,
                strict_sequential=True,
                gpu_offload="none",
            )
    elif tier is Tier.C:
        if (gpu_ok and not apple and vram >= VRAM_4G_MIN) or (apple and ram >= RAM_16G_MIN):
            profile = RuntimeProfile(
                tier=tier,
                model=model,
                mode_label="GPU compact",
                num_ctx=8192,
                kv_cache_quantized=kv_q,
                chunk_chars=15000,
                anchor_chars=12000,
                study_pack_chars=11000,
                collection_chat_chars=10000,
                diagram_chars=10000,
                podcast_chars=12000,
                code_study_chars=4500,
                allow_thinking=False,
                keep_alive="5m",
                num_thread=None,
                strict_sequential=(ram < RAM_12G_MIN),
                gpu_offload="full",
            )
        elif ram >= RAM_12G_MIN:
            profile = RuntimeProfile(
                tier=tier,
                model=model,
                mode_label="CPU-paced",
                num_ctx=8192,
                kv_cache_quantized=kv_q,
                chunk_chars=14000,
                anchor_chars=12000,
                study_pack_chars=10000,
                collection_chat_chars=10000,
                diagram_chars=10000,
                podcast_chars=12000,
                code_study_chars=4000,
                allow_thinking=False,
                keep_alive="4m",
                num_thread=phys_cores,
                strict_sequential=True,
                gpu_offload="none",
            )
        else:
            profile = RuntimeProfile(
                tier=tier,
                model=model,
                mode_label="CPU tight",
                num_ctx=4096,
                kv_cache_quantized=kv_q,
                chunk_chars=7500,
                anchor_chars=6000,
                study_pack_chars=6000,
                collection_chat_chars=6000,
                diagram_chars=5500,
                podcast_chars=6000,
                code_study_chars=3000,
                allow_thinking=False,
                keep_alive="0",
                num_thread=phys_cores,
                strict_sequential=True,
                gpu_offload="none",
            )
    else:
        profile = RuntimeProfile(
            tier=tier,
            model=None,
            mode_label="Extractive (no LLM)" if tier is Tier.D else "Below minimum",
            num_ctx=0,
            kv_cache_quantized=False,
            chunk_chars=0,
            anchor_chars=0,
            study_pack_chars=0,
            collection_chat_chars=0,
            diagram_chars=0,
            podcast_chars=0,
            code_study_chars=0,
            allow_thinking=False,
            keep_alive="0",
            num_thread=None,
            strict_sequential=True,
            gpu_offload="none",
        )

    if profile.num_ctx > 0 and settings.OLLAMA_NUM_CTX_OVERRIDE and settings.OLLAMA_NUM_CTX_OVERRIDE > 0:
        profile = replace(profile, num_ctx=max(2048, int(settings.OLLAMA_NUM_CTX_OVERRIDE)))
    if settings.OLLAMA_KEEP_ALIVE_OVERRIDE and settings.OLLAMA_KEEP_ALIVE_OVERRIDE.strip():
        profile = replace(profile, keep_alive=settings.OLLAMA_KEEP_ALIVE_OVERRIDE.strip())
    return profile


def get_active_profile(tier: Tier | None = None) -> RuntimeProfile:
    """Return the active device's ``RuntimeProfile`` (for ``tier`` or active tier)."""
    decision = get_active_tier()
    target_tier = tier or decision.tier
    return compute_runtime_profile(
        decision.signals,
        target_tier,
        usable_gpu=decision.usable_gpu,
    )
