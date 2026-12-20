'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  Cpu,
  Download,
  Gauge,
  Info,
  Search,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Segmented } from '@/components/ui/Segmented';
import { ProgressBar } from '@/components/ui/States';
import { Toggle } from '@/components/ui/Toggle';
import { ApiError } from '@/lib/api/client';
import { systemApi, userApi } from '@/lib/api/endpoints';
import { queryKeys, useDownloadProgress, useTier } from '@/lib/hooks/queries';
import { useAuthStore } from '@/lib/stores/auth';
import type {
  CudaDownloadState,
  OllamaAccelState,
  VoxMindDesktopBridge,
} from '@/lib/utils/apiBaseUrl';
import { cn } from '@/lib/utils/cn';
import {
  formatEta,
  formatTransferSize,
  formatTransferSpeed,
} from '@/lib/utils/downloadProgress';
import { formatBytes } from '@/lib/utils/format';

export type BoosterId =
  | 'nvidia_ai'
  | 'gpu_voice'
  | 'intel_voice'
  | 'express_voice'
  | 'semantic_search'
  | 'cpu_vision';

export interface RecommendationInputs {
  tier: string;
  isNvidiaGpu: boolean;
  cudaDriverSupported: boolean;
  usableGpu: boolean;
  cudaAiReady: boolean;
  cudaAiManaged: boolean;
  hwVoiceKind: string | null;
  hwVoiceReady: boolean;
  piperInstalled: boolean;
  embeddingsInstalled: boolean;
  cpuVisionRecommended: boolean;
  cpuVisionInstalled: boolean;
}

/**
 * Pick up to 2 highest-impact uninstalled boosters for the current device so
 * the Performance tab stays focused rather than marking every row "Recommended".
 */
export function computeRecommendedBoosters(
  input: RecommendationInputs,
): Set<BoosterId> {
  const picks: BoosterId[] = [];
  const hasLlm = input.tier === 'A' || input.tier === 'B' || input.tier === 'C';

  if (input.isNvidiaGpu && input.cudaDriverSupported) {
    if (hasLlm && input.cudaAiManaged && !input.cudaAiReady) {
      picks.push('nvidia_ai');
    }
    if (input.hwVoiceKind === 'cuda' && !input.hwVoiceReady) {
      picks.push('gpu_voice');
    }
    if (picks.length < 2 && !input.embeddingsInstalled) {
      picks.push('semantic_search');
    }
    return new Set(picks.slice(0, 2));
  }

  // Non-NVIDIA / CPU laptops & Tier D machines benefit most from Express Voice
  // + Meaning-Based Search (and Fast Image Reader on CPU Tier B/C).
  if (!input.piperInstalled) {
    picks.push('express_voice');
  }
  if (input.tier === 'D' || input.tier === 'BELOW_MIN') {
    if (!input.embeddingsInstalled) {
      picks.push('semantic_search');
    }
  } else if (!input.usableGpu) {
    if (input.cpuVisionRecommended && !input.cpuVisionInstalled && picks.length < 2) {
      picks.push('cpu_vision');
    }
    if (!input.embeddingsInstalled && picks.length < 2) {
      picks.push('semantic_search');
    }
    if (input.hwVoiceKind === 'openvino' && !input.hwVoiceReady && picks.length < 2) {
      picks.push('intel_voice');
    }
  } else {
    if (!input.embeddingsInstalled && picks.length < 2) {
      picks.push('semantic_search');
    }
  }

  return new Set(picks.slice(0, 2));
}

export interface SettingInfoSpec {
  title: string;
  whatItDoes: string;
  speedImpact: string;
  sizeAndTradeoff: string;
  technical: string;
}

export function SettingInfoPopover({ info }: { info: SettingInfoSpec }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const updatePosition = () => {
      if (!buttonRef.current) return;
      const rect = buttonRef.current.getBoundingClientRect();
      const panelWidth = Math.min(340, window.innerWidth - 24);
      const panelHeight = panelRef.current?.offsetHeight ?? 230;
      const tbOffset =
        parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue('--desktop-tb-h'),
        ) || 0;

      let left = rect.left;
      if (left + panelWidth > window.innerWidth - 12) {
        left = Math.max(12, window.innerWidth - panelWidth - 12);
      }

      let top = rect.bottom + 8;
      if (top + panelHeight > window.innerHeight - 12) {
        top = Math.max(tbOffset + 12, rect.top - panelHeight - 8);
      }

      setCoords({ top, left });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        (panelRef.current?.contains(target) || buttonRef.current?.contains(target))
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <span className="inline-flex items-center">
      <button
        ref={buttonRef}
        type="button"
        aria-label={`Details about ${info.title}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
        className={cn(
          'inline-flex size-5 items-center justify-center rounded-full border transition-colors',
          open
            ? 'border-blue bg-blue-wash text-blue-ink'
            : 'border-line bg-paper-alt/80 text-muted hover:border-blue/50 hover:text-ink',
        )}
      >
        <Info className="size-3" aria-hidden="true" />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={info.title}
            style={{
              top: coords ? `${coords.top}px` : '-9999px',
              left: coords ? `${coords.left}px` : '-9999px',
              width: 'min(340px, calc(100vw - 24px))',
            }}
            className="fixed z-[110] rounded-xl border border-line bg-card p-4 shadow-xl"
          >
            <div className="flex items-start justify-between gap-2">
              <p className="font-display text-caption font-bold text-ink">
                {info.title}
              </p>
              <button
                type="button"
                aria-label="Close details"
                onClick={() => setOpen(false)}
                className="rounded-md p-0.5 text-muted transition-colors hover:bg-paper-alt hover:text-ink"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-2.5 space-y-2 text-caption">
              <p className="text-ink/90">{info.whatItDoes}</p>
              <div className="rounded-lg border border-mint/30 bg-mint-wash/50 px-2.5 py-1.5 text-[11px] text-mint-ink">
                <span className="font-semibold">Speed impact:</span> {info.speedImpact}
              </div>
              <p className="text-[11px] text-muted">
                <span className="font-semibold text-ink/80">Size &amp; notes:</span>{' '}
                {info.sizeAndTradeoff}
              </p>
              <p className="border-t border-line/70 pt-2 font-mono text-[10px] text-muted">
                Tech: {info.technical}
              </p>
            </div>
          </div>,
          document.body,
        )}
    </span>
  );
}

function RecommendedBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-blue/35 bg-blue-wash px-2 py-0.5 text-[10px] font-semibold text-blue-ink">
      <Sparkles className="size-2.5" aria-hidden="true" />
      Recommended for your PC
    </span>
  );
}

function SettingHeader({
  title,
  subtitle,
  info,
  recommended,
  badge,
}: {
  title: string;
  subtitle: string;
  info: SettingInfoSpec;
  recommended?: boolean;
  badge?: ReactNode;
}) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-body font-medium text-ink">{title}</p>
        <SettingInfoPopover info={info} />
        {recommended && <RecommendedBadge />}
        {badge}
      </div>
      <p className="mt-0.5 text-caption text-muted">{subtitle}</p>
    </div>
  );
}

function ActiveDownloadBox({
  label,
  percent,
  downloadedBytes,
  totalBytes,
  bytesPerSecond,
  etaSeconds,
  onCancel,
}: {
  label: string;
  percent: number;
  downloadedBytes?: number;
  totalBytes?: number;
  bytesPerSecond?: number;
  etaSeconds?: number | null;
  onCancel?: () => void;
}) {
  const meta = [
    totalBytes ? `${formatTransferSize(downloadedBytes ?? 0)} / ${formatTransferSize(totalBytes)}` : null,
    bytesPerSecond && bytesPerSecond > 0 ? formatTransferSpeed(bytesPerSecond) : null,
    formatEta(etaSeconds ?? null),
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="space-y-2 rounded-lg border border-line bg-paper-alt/60 p-3.5">
      <div className="flex items-center justify-between gap-2 text-caption font-medium text-ink">
        <span className="truncate">{label}</span>
        <span className="shrink-0 font-mono tabular">{Math.round(percent)}%</span>
      </div>
      <ProgressBar value={Math.round(percent)} />
      {(meta || onCancel) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] text-muted">{meta}</p>
          {onCancel && (
            <Button type="button" size="sm" variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/* ----------------------------------------------------------- Performance Tab */
export function PerformanceSettingsTab() {
  const queryClient = useQueryClient();
  const { data: tierData } = useTier();
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);

  const [accelState, setAccelState] = useState<OllamaAccelState | null>(null);
  const [cudaDownload, setCudaDownload] = useState<CudaDownloadState | null>(null);
  const [togglingIgpu, setTogglingIgpu] = useState(false);
  const [cudaBusy, setCudaBusy] = useState(false);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [activeBackendDl, setActiveBackendDl] = useState<
    | null
    | 'fast_mode'
    | 'tts_weights'
    | 'tts_runtime'
    | 'piper'
    | 'embeddings'
    | 'stt'
    | 'cpu_vision'
  >(null);
  const [pickedFastTier, setPickedFastTier] = useState<'B' | 'C' | null>(null);
  const [precisionChoice, setPrecisionChoice] = useState<'fp32' | 'fp16' | 'int8' | null>(null);
  const handledOutcomeRef = useRef<string | null>(null);

  const llmQuery = useQuery({
    queryKey: ['system', 'llm-engine'],
    queryFn: systemApi.llmEngineStatus,
  });
  const fastQuery = useQuery({
    queryKey: ['system', 'fast-mode'],
    queryFn: systemApi.fastModeStatus,
  });
  const cpuVisionQuery = useQuery({
    queryKey: ['system', 'vision-cpu'],
    queryFn: systemApi.cpuVisionStatus,
  });
  const ttsQuery = useQuery({
    queryKey: ['system', 'tts-accel'],
    queryFn: systemApi.ttsAccelStatus,
  });
  const piperQuery = useQuery({
    queryKey: ['system', 'piper-turbo'],
    queryFn: systemApi.piperStatus,
  });
  const embedQuery = useQuery({
    queryKey: ['system', 'embeddings'],
    queryFn: systemApi.embeddingsStatus,
  });
  const sttQuery = useQuery({
    queryKey: ['system', 'stt'],
    queryFn: systemApi.sttStatus,
  });

  useEffect(() => {
    const bridge = (window as Window & { voxmindDesktop?: VoxMindDesktopBridge })
      .voxmindDesktop;
    if (!bridge?.isDesktop) return;

    let active = true;
    void bridge.getOllamaAccelState?.().then((state) => {
      if (!active || !state) return;
      setAccelState(state);
      if (state.cudaDownload) setCudaDownload(state.cudaDownload);
    });
    const unsubCuda = bridge.onCudaRunnerProgress?.((dlState) => {
      if (!active) return;
      setCudaDownload(dlState);
      if (
        dlState.status === 'installed' ||
        dlState.status === 'error' ||
        dlState.status === 'cancelled'
      ) {
        void bridge.getOllamaAccelState?.().then((state) => {
          if (active && state) setAccelState(state);
        });
        if (dlState.status === 'installed') {
          void queryClient.invalidateQueries({ queryKey: ['system', 'tts-accel'] });
        }
      }
    });
    return () => {
      active = false;
      unsubCuda?.();
    };
  }, [queryClient]);

  const bridge =
    typeof window !== 'undefined'
      ? (window as Window & { voxmindDesktop?: VoxMindDesktopBridge }).voxmindDesktop
      : undefined;

  const fastStatus = fastQuery.data;
  const ttsStatus = ttsQuery.data;
  const piperStatus = piperQuery.data;
  const llm = llmQuery.data;
  const emb = embedQuery.data;
  const stt = sttQuery.data;
  const cpuVis = cpuVisionQuery.data;

  const anyBackendDownloading = Boolean(
    activeBackendDl ||
      fastStatus?.downloading ||
      ttsStatus?.downloading ||
      ttsStatus?.hw_runtime_downloading ||
      piperStatus?.downloading ||
      emb?.downloading ||
      stt?.moonshine_downloading ||
      cpuVis?.downloading,
  );
  const progress = useDownloadProgress(anyBackendDownloading);

  useEffect(() => {
    if (!anyBackendDownloading || !progress.data) return;
    const outcomeKey = `${progress.data.started_at ?? 'active'}:${progress.data.cancelled ? 'cancelled' : progress.data.finished ? 'done' : progress.data.failed ? 'failed' : ''}`;
    if (progress.data.finished || progress.data.failed) {
      if (handledOutcomeRef.current === outcomeKey) return;
      handledOutcomeRef.current = outcomeKey;
      const finished = Boolean(progress.data.finished);
      const cancelled = Boolean(progress.data.cancelled);
      const failed = Boolean(progress.data.failed);
      const finishedKind = activeBackendDl;
      const timer = window.setTimeout(() => {
        setActiveBackendDl(null);
        void queryClient.invalidateQueries({ queryKey: ['system', 'fast-mode'] });
        void queryClient.invalidateQueries({ queryKey: ['system', 'tts-accel'] });
        void queryClient.invalidateQueries({ queryKey: ['system', 'piper-turbo'] });
        void queryClient.invalidateQueries({ queryKey: ['system', 'embeddings'] });
        void queryClient.invalidateQueries({ queryKey: ['system', 'stt'] });
        void queryClient.invalidateQueries({ queryKey: ['system', 'vision-cpu'] });
        if (cancelled) {
          toast('Download cancelled.');
        } else if (finished && !failed) {
          const msgByKind: Record<string, string> = {
            fast_mode: 'Quick-Reply AI model is ready.',
            tts_weights: 'Studio voice weights are ready.',
            tts_runtime: 'Hardware voice acceleration is ready.',
            piper: 'Express Audiobook Voice is ready.',
            embeddings: 'Meaning-Based Search is installed and ready.',
            stt: 'Instant Microphone Dictation is ready.',
            cpu_vision: 'Fast Image & Diagram Reader is ready.',
          };
          toast.success(
            (finishedKind && msgByKind[finishedKind]) ||
              'Performance booster installed and ready.',
          );
        } else {
          toast.error('Download failed. Check your connection and try again.');
        }
      }, 0);
      return () => window.clearTimeout(timer);
    }
  }, [activeBackendDl, anyBackendDownloading, progress.data, queryClient]);

  const tier = (tierData?.tier ?? 'A').toUpperCase();
  const hasLlmTier = tier === 'A' || tier === 'B' || tier === 'C';
  const signals = tierData?.signals;
  const isNvidiaGpu = signals?.gpu_vendor?.toLowerCase() === 'nvidia';
  const usableGpu = Boolean(signals?.usable_gpu);
  const cudaDriverMajor = signals?.cuda_driver_major ?? null;
  const cudaDriverSupported = cudaDriverMajor === null || cudaDriverMajor >= 12;
  const recommendedCudaBackend: 'cuda_v13' | 'cuda_v12' =
    cudaDriverMajor !== null && cudaDriverMajor < 13 ? 'cuda_v12' : 'cuda_v13';
  const cudaDownloadLabel =
    recommendedCudaBackend === 'cuda_v13' ? '~610 MB' : '~894 MB';

  const activeCudaDl = cudaDownload ?? accelState?.cudaDownload ?? null;
  const isCudaDownloading =
    activeCudaDl?.status === 'downloading' || activeCudaDl?.status === 'extracting';
  const cudaAiReady = Boolean(
    accelState?.cudaInstalled &&
      accelState?.cudaVersionMatches !== false &&
      accelState?.cudaEnabled,
  );
  const hwVoiceReady = Boolean(
    ttsStatus?.hw_runtime_installed && ttsStatus?.use_gpu,
  );

  // Hide CPU-only compact quantization toggle on full-GPU Tier A desktops.
  const showCompactQuantOption = hasLlmTier && !(tier === 'A' && usableGpu);
  const showNvidiaAiOption = Boolean(
    hasLlmTier &&
      accelState?.managed &&
      (isNvidiaGpu || accelState.cudaInstalled) &&
      bridge?.downloadCudaRunner,
  );
  const showIgpuOption = Boolean(
    hasLlmTier &&
      accelState?.managed &&
      !isNvidiaGpu &&
      !(usableGpu && signals?.gpu_vendor?.toLowerCase() !== 'intel') &&
      accelState.vulkanEnabled &&
      accelState.activeBackend !== 'cuda' &&
      bridge?.setIgpuAcceleration,
  );

  const recommended = computeRecommendedBoosters({
    tier,
    isNvidiaGpu,
    cudaDriverSupported,
    usableGpu,
    cudaAiReady,
    cudaAiManaged: showNvidiaAiOption,
    hwVoiceKind: ttsStatus?.hw_runtime_kind ?? null,
    hwVoiceReady,
    piperInstalled: Boolean(piperStatus?.installed),
    embeddingsInstalled: Boolean(emb?.installed),
    cpuVisionRecommended: Boolean(cpuVis?.recommended),
    cpuVisionInstalled: Boolean(cpuVis?.installed),
  });

  // Summary strip labels
  const hardwareLabel = signals?.gpu_name
    ? `${signals.gpu_name}${signals.ram_gb ? ` · ${signals.ram_gb.toFixed(0)} GB RAM` : ''}`
    : signals?.ram_gb
      ? `${signals.cpu_cores_physical ?? ''}${signals.cpu_cores_physical ? '-core CPU · ' : ''}${signals.ram_gb.toFixed(0)} GB RAM`
      : 'Local Device';

  const aiChipLabel = !hasLlmTier
    ? 'Fast Extractive (Tier D)'
    : llm?.engine === 'llama_server'
      ? `Instant Follow-Up (${accelState?.activeBackend === 'cuda' ? 'NVIDIA CUDA' : 'GPU'})`
      : accelState?.activeBackend === 'cuda'
        ? 'NVIDIA GPU Boost'
        : accelState?.activeBackend === 'vulkan'
          ? 'Vulkan GPU'
          : 'Standard CPU';

  const isPiperActive = (user?.tts_engine_mode ?? 'kokoro') === 'piper_turbo';
  const voiceChipLabel = isPiperActive
    ? 'Express Voice (Piper)'
    : ttsStatus?.active_backend === 'kokoro-onnx-cuda'
      ? 'Studio GPU (CUDA)'
      : ttsStatus?.active_backend === 'kokoro-onnx-openvino'
        ? 'Studio Intel Boost'
        : ttsStatus?.active_backend === 'kokoro-onnx-cpu'
          ? `Studio CPU${(ttsStatus.cpu_workers ?? 1) > 1 ? ` (${ttsStatus.cpu_workers}×)` : ''}`
          : 'Studio Voice';

  // Fast Mode helpers
  const fastOptions =
    fastStatus?.options && fastStatus.options.length > 0
      ? fastStatus.options
      : fastStatus
        ? [
            {
              tier: 'C' as const,
              label: 'Fastest (2B)',
              description: 'Lightweight model (~1.95 GB)',
              model: fastStatus.model,
              approx_size_mb: fastStatus.approx_size_mb,
              available: fastStatus.available,
              downloading: fastStatus.downloading,
            },
          ]
        : [];
  const fastEnabled = Boolean(user?.ai_fast_mode ?? fastStatus?.enabled);
  const serverFastTier = (user?.ai_fast_mode_tier ?? fastStatus?.selected_tier) as
    | 'B'
    | 'C'
    | null
    | undefined;
  const selectedFastTier = pickedFastTier ?? serverFastTier ?? fastOptions[0]?.tier ?? 'C';
  const activeFastOption =
    fastOptions.find((o) => o.tier === selectedFastTier) ?? fastOptions[0];

  const handleSelectFastOption = async (nextTier: 'B' | 'C') => {
    setPickedFastTier(nextTier);
    const chosen = fastOptions.find((o) => o.tier === nextTier);
    if (!user || busyKey || !fastEnabled || !chosen?.available) return;
    setBusyKey('fast_mode');
    const prev = { enabled: user.ai_fast_mode, tier: user.ai_fast_mode_tier };
    setUser({ ...user, ai_fast_mode: true, ai_fast_mode_tier: nextTier });
    try {
      const updated = await userApi.updateFastMode(user.name, true, nextTier);
      setUser(updated);
      void queryClient.invalidateQueries({ queryKey: ['system', 'fast-mode'] });
      toast.success(
        `Quick-Reply AI switched to ${nextTier === 'B' ? 'Balanced (4B)' : 'Fastest (2B)'}.`,
      );
    } catch (err) {
      setUser({ ...user, ai_fast_mode: prev.enabled, ai_fast_mode_tier: prev.tier });
      toast.error(err instanceof ApiError ? err.message : 'Could not update Quick-Reply AI.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleFastMode = async (nextEnabled: boolean) => {
    if (!user || busyKey || !activeFastOption) return;
    setBusyKey('fast_mode');
    const prev = { enabled: user.ai_fast_mode, tier: user.ai_fast_mode_tier };
    setUser({
      ...user,
      ai_fast_mode: nextEnabled,
      ...(nextEnabled ? { ai_fast_mode_tier: activeFastOption.tier } : {}),
    });
    try {
      const updated = await userApi.updateFastMode(
        user.name,
        nextEnabled,
        nextEnabled ? activeFastOption.tier : undefined,
      );
      setUser(updated);
      void queryClient.invalidateQueries({ queryKey: ['system', 'fast-mode'] });
      toast.success(
        nextEnabled
          ? 'Quick-Reply AI enabled for faster summaries, chat, and diagrams.'
          : 'Quick-Reply AI turned off. Using your full tier model.',
      );
    } catch (err) {
      setUser({ ...user, ai_fast_mode: prev.enabled, ai_fast_mode_tier: prev.tier });
      toast.error(err instanceof ApiError ? err.message : 'Could not update Quick-Reply AI.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDownloadFastMode = async () => {
    if (!activeFastOption || anyBackendDownloading) return;
    setBusyKey('fast_mode_dl');
    try {
      const initial = await systemApi.downloadFastMode(activeFastOption.tier);
      queryClient.setQueryData(queryKeys.setupProgress, initial);
      handledOutcomeRef.current = null;
      setActiveBackendDl('fast_mode');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        handledOutcomeRef.current = null;
        setActiveBackendDl('fast_mode');
      } else {
        toast.error(err instanceof ApiError ? err.message : 'Download failed to start.');
      }
    } finally {
      setBusyKey(null);
    }
  };

  const updateLlmEngine = async (payload: {
    engine?: 'ollama' | 'llama_server';
    quant_profile?: 'standard' | 'compact';
  }) => {
    setBusyKey('llm');
    try {
      const updated = await systemApi.configureLlmEngine(payload);
      queryClient.setQueryData(['system', 'llm-engine'], updated);
      toast.success('Updated AI speed setting.');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not update AI setting.');
    } finally {
      setBusyKey(null);
    }
  };

  // Kokoro Studio Voice Quality helpers
  const selectedPrecision: 'fp32' | 'fp16' | 'int8' =
    precisionChoice ?? ttsStatus?.precision ?? 'fp32';
  const isPrecisionInstalled = (prec: 'fp32' | 'fp16' | 'int8') => {
    if (!ttsStatus?.voices_installed) return false;
    if (prec === 'int8') return Boolean(ttsStatus.int8_installed);
    if (prec === 'fp16') return Boolean(ttsStatus.fp16_installed);
    return Boolean(ttsStatus.fp32_installed);
  };
  const selectedPrecisionInstalled = isPrecisionInstalled(selectedPrecision);
  const anyStudioWeightsInstalled = Boolean(
    ttsStatus?.voices_installed &&
      (ttsStatus.fp32_installed || ttsStatus.fp16_installed || ttsStatus.int8_installed),
  );
  const selectedPrecisionMb =
    selectedPrecision === 'int8'
      ? (ttsStatus?.int8_size_mb ?? 115)
      : selectedPrecision === 'fp16'
        ? (ttsStatus?.fp16_size_mb ?? 196)
        : (ttsStatus?.fp32_size_mb ?? 338);

  const handlePrecisionChange = async (next: 'fp32' | 'fp16' | 'int8') => {
    setPrecisionChoice(next);
    if (!isPrecisionInstalled(next) || busyKey) return;
    setBusyKey('tts_prec');
    try {
      const updated = await systemApi.configureTtsAccel({ precision: next });
      queryClient.setQueryData(['system', 'tts-accel'], updated);
      const label = next === 'fp32' ? 'Studio' : next === 'fp16' ? 'Compact' : 'Fast CPU';
      toast.success(`Switched Studio voice weights to ${label}.`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not switch voice quality.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfigureTts = async (
    payload: { enabled?: boolean; use_gpu?: boolean },
    msg: string,
  ) => {
    if (busyKey) return;
    setBusyKey('tts_cfg');
    try {
      const updated = await systemApi.configureTtsAccel(payload);
      queryClient.setQueryData(['system', 'tts-accel'], updated);
      toast.success(msg);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not update voice setting.');
    } finally {
      setBusyKey(null);
    }
  };

  const startBackendDownload = async (
    kind: 'tts_weights' | 'tts_runtime' | 'piper' | 'embeddings' | 'stt' | 'cpu_vision',
    fn: () => Promise<unknown>,
  ) => {
    if (anyBackendDownloading) return;
    setBusyKey(`dl_${kind}`);
    try {
      const res = await fn();
      if (res && typeof res === 'object' && 'overall_percent' in res) {
        queryClient.setQueryData(queryKeys.setupProgress, res);
      }
      handledOutcomeRef.current = null;
      setActiveBackendDl(kind);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        handledOutcomeRef.current = null;
        setActiveBackendDl(kind);
      } else {
        toast.error(err instanceof ApiError ? err.message : 'Download failed to start.');
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleCancelBackendDownload = async () => {
    try {
      const res = await systemApi.cancelDownload();
      queryClient.setQueryData(queryKeys.setupProgress, res);
    } catch {
      toast.error('Could not cancel download.');
    }
  };

  const pct = progress.data?.overall_percent ?? 0;

  return (
    <div className="max-w-4xl space-y-6">
      {/* Compact Device & Active Speed Status Strip */}
      <Card className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-blue/30 bg-blue-wash text-blue-ink">
              <Gauge className="size-5" aria-hidden="true" />
            </span>
            <div>
              <h3 className="font-display text-h3 font-bold text-ink">
                Speed &amp; Hardware Boosters
              </h3>
              <p className="text-caption text-muted">
                Tier {tier} · {hardwareLabel} · Click{' '}
                <span className="font-semibold text-ink">ⓘ</span> beside any option for speed impact &amp; details.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-full border border-blue/30 bg-blue-wash px-2.5 py-1 text-[11px] font-semibold text-blue-ink">
              AI: {aiChipLabel}
            </span>
            <span className="rounded-full border border-line bg-paper-alt px-2.5 py-1 text-[11px] font-semibold text-ink">
              Voice: {voiceChipLabel}
            </span>
            <span className="rounded-full border border-line bg-paper-alt px-2.5 py-1 text-[11px] font-semibold text-ink">
              Search: {emb?.installed ? 'Meaning + Keyword' : 'Keyword'}
            </span>
            <span className="rounded-full border border-line bg-paper-alt px-2.5 py-1 text-[11px] font-semibold text-ink">
              Mic: {stt?.moonshine_installed ? 'Instant' : 'Standard'}
            </span>
          </div>
        </div>
      </Card>

      {/* Card 1: AI & Thinking Speed (hidden on Tier D / BELOW_MIN) */}
      {hasLlmTier && (
        <Card className="space-y-5 p-6">
          <div className="flex items-center gap-2.5">
            <Cpu className="size-4 text-blue-ink" aria-hidden="true" />
            <div>
              <h3 className="font-display text-h3 font-bold text-ink">
                AI &amp; Thinking Speed
              </h3>
              <p className="text-caption text-muted">
                Controls how fast Summaries, Explanations, Chat, Diagrams, and Study Packs generate on your PC.
              </p>
            </div>
          </div>

          {/* 1A. NVIDIA GPU Boost (AI) */}
          {showNvidiaAiOption && accelState && (
            <div
              className={cn(
                'space-y-3 border-t border-line/70 pt-4',
                cudaBusy && 'pointer-events-none opacity-60',
              )}
            >
              <SettingHeader
                title="NVIDIA GPU Boost (AI)"
                subtitle="Runs local AI directly on your NVIDIA graphics card for maximum speed."
                recommended={recommended.has('nvidia_ai')}
                info={{
                  title: 'NVIDIA GPU Boost (AI)',
                  whatItDoes:
                    'Installs native NVIDIA CUDA acceleration libraries into your local VoxMind data folder so Summaries, Explanations, Chat, Diagrams, and Vision run natively on your RTX/GTX GPU.',
                  speedImpact:
                    '+79% faster reply speed, 2.5× faster model loading, and ~1.5× faster Summaries & Diagrams vs. the built-in Vulkan runtime.',
                  sizeAndTradeoff: `${cudaDownloadLabel} one-time download. Also saves ~435 MB if you install GPU Voice Acceleration afterward.`,
                  technical: `Ollama ${recommendedCudaBackend} native runner · auto Vulkan fallback`,
                }}
              />

              {isCudaDownloading && activeCudaDl ? (
                <ActiveDownloadBox
                  label={activeCudaDl.currentFile ?? 'Downloading NVIDIA GPU Boost…'}
                  percent={activeCudaDl.percent}
                  downloadedBytes={activeCudaDl.downloadedBytes}
                  totalBytes={activeCudaDl.totalBytes}
                  bytesPerSecond={activeCudaDl.bytesPerSecond}
                  etaSeconds={activeCudaDl.etaSeconds}
                  onCancel={
                    bridge?.cancelCudaRunnerDownload
                      ? () => void bridge.cancelCudaRunnerDownload?.()
                      : undefined
                  }
                />
              ) : accelState.cudaInstalled && accelState.cudaVersionMatches !== false ? (
                <div className="space-y-2.5">
                  <Toggle
                    label="Use NVIDIA GPU Boost for AI"
                    description={
                      cudaBusy
                        ? 'Restarting local AI runtime…'
                        : 'Automatically falls back to built-in Vulkan if an error occurs.'
                    }
                    checked={Boolean(accelState.cudaEnabled)}
                    onChange={(next) => {
                      if (cudaBusy) return;
                      setCudaBusy(true);
                      void bridge
                        ?.setCudaRunnerEnabled?.(next)
                        .then((updated) => {
                          if (updated) setAccelState(updated);
                          toast.success(
                            updated?.cudaEnabled
                              ? 'NVIDIA GPU Boost enabled.'
                              : 'Switched local AI back to built-in Vulkan.',
                          );
                        })
                        .catch(() => toast.error('Could not update NVIDIA GPU Boost setting.'))
                        .finally(() => setCudaBusy(false));
                    }}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                    <span>
                      {[
                        accelState.cudaBackend === 'cuda_v12' ? 'CUDA 12' : 'CUDA 13',
                        accelState.cudaSizeBytes ? formatBytes(accelState.cudaSizeBytes) : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    {bridge?.removeCudaRunner && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        leadingIcon={<Trash2 className="size-3.5" aria-hidden="true" />}
                        onClick={() => {
                          if (cudaBusy) return;
                          setCudaBusy(true);
                          void bridge
                            .removeCudaRunner?.()
                            .then((updated) => {
                              if (updated) {
                                setAccelState(updated);
                                if (updated.cudaDownload) setCudaDownload(updated.cudaDownload);
                              }
                              toast.success('Removed NVIDIA GPU Boost files.');
                            })
                            .catch(() => toast.error('Could not remove NVIDIA GPU Boost.'))
                            .finally(() => setCudaBusy(false));
                        }}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  {accelState.cudaInstalled && accelState.cudaVersionMatches === false && (
                    <p className="rounded-md border border-sunny/45 bg-sunny-wash px-3 py-2 text-caption text-amber-ink">
                      Installed GPU Boost needs an update to match this VoxMind version.
                    </p>
                  )}
                  {!cudaDriverSupported ? (
                    <p className="rounded-md border border-line bg-paper-alt/70 px-3 py-2 text-caption text-muted">
                      Update your NVIDIA driver (CUDA 12+ required) to unlock NVIDIA GPU Boost.
                    </p>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        leadingIcon={<Download className="size-3.5" aria-hidden="true" />}
                        onClick={() => {
                          if (cudaBusy) return;
                          setCudaBusy(true);
                          void bridge
                            ?.downloadCudaRunner?.({ backend: recommendedCudaBackend })
                            .then((res) => {
                              if (res?.state) setCudaDownload(res.state);
                              if (res?.accel) setAccelState(res.accel);
                              toast.success('NVIDIA GPU Boost installed.');
                            })
                            .catch(() => toast.error('NVIDIA GPU Boost download failed.'))
                            .finally(() => setCudaBusy(false));
                        }}
                      >
                        {accelState.cudaInstalled && accelState.cudaVersionMatches === false
                          ? `Update GPU Boost (${cudaDownloadLabel})`
                          : `Enable NVIDIA GPU Boost (${cudaDownloadLabel})`}
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {activeCudaDl?.status === 'error' && activeCudaDl.error && (
                <p className="rounded-md border border-coral/30 bg-coral-wash/60 px-3 py-2 text-caption text-coral-ink">
                  {activeCudaDl.error}
                </p>
              )}
              {accelState.cudaFallbackActive && (
                <p className="rounded-md border border-sunny/45 bg-sunny-wash px-3 py-2 text-caption text-amber-ink">
                  Switched back to Vulkan automatically after a GPU error
                  {accelState.cudaFallbackReason ? ` (${accelState.cudaFallbackReason})` : ''}.
                </p>
              )}
            </div>
          )}

          {/* 1B. Integrated Graphics Boost (non-NVIDIA laptops) */}
          {showIgpuOption && accelState && (
            <div
              className={cn(
                'space-y-2 border-t border-line/70 pt-4',
                togglingIgpu && 'pointer-events-none opacity-60',
              )}
            >
              <SettingHeader
                title="Integrated Graphics Boost"
                subtitle="Uses your laptop's built-in Intel or AMD graphics to speed up AI replies."
                info={{
                  title: 'Integrated Graphics Boost',
                  whatItDoes:
                    'Offloads local AI computation onto your laptop’s integrated GPU (such as Intel Iris Xe or AMD Radeon iGPU) instead of running purely on CPU cores.',
                  speedImpact:
                    'Faster prompt reading and smoother replies on modern laptops; switches back to CPU automatically if your graphics driver runs into trouble.',
                  sizeAndTradeoff: '0 MB (built-in, enabled by default).',
                  technical: 'Ollama Vulkan iGPU (OLLAMA_VULKAN=1, OLLAMA_IGPU_ENABLE=1)',
                }}
              />
              <Toggle
                label="Use integrated graphics for AI"
                description={
                  togglingIgpu
                    ? 'Restarting local AI runtime…'
                    : 'Turn off only if you notice graphics glitches or outdated laptop drivers.'
                }
                checked={accelState.igpuAcceleration}
                onChange={(next) => {
                  if (togglingIgpu) return;
                  setTogglingIgpu(true);
                  void bridge
                    ?.setIgpuAcceleration?.(next)
                    .then((updated) => {
                      if (updated) setAccelState(updated);
                      toast.success(
                        updated?.igpuAcceleration
                          ? 'Integrated Graphics Boost enabled.'
                          : 'Switched local AI to CPU mode.',
                      );
                    })
                    .catch(() =>
                      toast.error('Could not update integrated graphics setting.'),
                    )
                    .finally(() => setTogglingIgpu(false));
                }}
              />
              {accelState.igpuFallbackActive && (
                <p className="rounded-md border border-sunny/45 bg-sunny-wash px-3 py-2 text-caption text-amber-ink">
                  Switched to CPU mode automatically after a graphics error
                  {accelState.igpuFallbackReason ? ` (${accelState.igpuFallbackReason})` : ''}.
                </p>
              )}
            </div>
          )}

          {/* 1C. Quick-Reply AI Mode (Tiers A & B) */}
          {fastStatus?.eligible && activeFastOption && (
            <div className="space-y-3 border-t border-line/70 pt-4">
              <SettingHeader
                title="Quick-Reply AI Mode"
                subtitle="Switch to a lighter AI brain when you want faster summaries, diagrams, and chat."
                info={{
                  title: 'Quick-Reply AI Mode',
                  whatItDoes:
                    'Lets you temporarily run a smaller local AI model without removing your primary model. Great when you want quick drafts or faster laptop responses.',
                  speedImpact:
                    '2×–4× faster Summaries, Explanations, Diagrams, and Chat depending on the lighter size you pick.',
                  sizeAndTradeoff:
                    fastOptions.length > 1
                      ? 'Balanced 4B (~3.3 GB) or Fastest 2B (~1.95 GB). Slightly shallower analysis than 12B; toggle off anytime.'
                      : 'Fastest 2B (~1.95 GB). Slightly lighter nuance than 4B; toggle off anytime.',
                  technical:
                    fastOptions.length > 1
                      ? 'Qwen 3.5 4B (16K ctx) / Qwen 3.5 2B (8K ctx) via Ollama'
                      : 'Qwen 3.5 2B Q4_K_M (8K ctx) via Ollama',
                }}
              />

              {fastOptions.length > 1 && (
                <div
                  role="radiogroup"
                  aria-label="Quick-Reply AI model"
                  className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                >
                  {fastOptions.map((option) => {
                    const selected = option.tier === activeFastOption.tier;
                    const friendlyName =
                      option.tier === 'B' ? 'Balanced Speed (4B)' : 'Fastest Replies (2B)';
                    return (
                      <button
                        key={option.tier}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => void handleSelectFastOption(option.tier)}
                        className={cn(
                          'rounded-lg border-[1.5px] px-3 py-2 text-left transition-colors',
                          selected
                            ? 'border-blue bg-blue-wash/70 text-ink'
                            : 'border-line bg-card text-muted hover:border-blue/45 hover:text-ink',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-caption font-semibold text-ink">
                            {friendlyName}
                          </span>
                          {option.available && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-paper-alt px-2 py-0.5 text-[10px] font-medium text-ink">
                              <Check className="size-3 text-blue" aria-hidden="true" />
                              Ready
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[11px] text-muted">
                          ~{Math.round(option.approx_size_mb)} MB · {option.label}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}

              {activeFastOption.available ? (
                <Toggle
                  label={`Use Quick-Reply AI (${activeFastOption.tier === 'B' ? 'Balanced 4B' : 'Fastest 2B'})`}
                  description="Your main tier model stays installed — switch back off anytime."
                  checked={fastEnabled}
                  onChange={handleToggleFastMode}
                />
              ) : activeFastOption.downloading || activeBackendDl === 'fast_mode' ? (
                <ActiveDownloadBox
                  label={`Downloading ${activeFastOption.label}…`}
                  percent={pct}
                  downloadedBytes={progress.data?.downloaded_bytes}
                  totalBytes={progress.data?.total_bytes}
                  bytesPerSecond={progress.data?.bytes_per_second}
                  etaSeconds={progress.data?.eta_seconds}
                  onCancel={() => void handleCancelBackendDownload()}
                />
              ) : (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={busyKey === 'fast_mode_dl'}
                  disabled={anyBackendDownloading}
                  leadingIcon={<Download className="size-3.5" aria-hidden="true" />}
                  onClick={() => void handleDownloadFastMode()}
                >
                  Download {activeFastOption.tier === 'B' ? 'Balanced 4B' : 'Fastest 2B'} (~
                  {Math.round(activeFastOption.approx_size_mb)} MB)
                </Button>
              )}
            </div>
          )}

          {/* 1D. Instant Follow-Up Memory (Direct llama-server KV cache) */}
          {llm?.llama_server_available && (
            <div className="space-y-2 border-t border-line/70 pt-4">
              <SettingHeader
                title="Instant Follow-Up Memory"
                subtitle="Keeps your active document warm so follow-up Chat & Refine questions answer almost instantly."
                info={{
                  title: 'Instant Follow-Up Memory',
                  whatItDoes:
                    'Remembers the already-read document context between consecutive questions so VoxMind skips re-reading the same pages from scratch.',
                  speedImpact:
                    'Follow-up Chat and Refine answers drop to under 1 second on GPU (up to 85× faster on repeated document context).',
                  sizeAndTradeoff:
                    '0 MB download — reuses your existing local AI model files directly with automatic Ollama fallback.',
                  technical: `Direct llama-server.exe (${llm.llama_server_backend ?? 'gpu'}) · single-slot KV prefix cache · q8_0 KV`,
                }}
              />
              <Toggle
                label="Keep document context warm between questions"
                description="Reuses your installed AI models directly with zero extra downloads."
                checked={llm.engine === 'llama_server'}
                onChange={(next) => {
                  if (busyKey) return;
                  void updateLlmEngine({ engine: next ? 'llama_server' : 'ollama' });
                }}
              />
            </div>
          )}

          {/* 1E. Lighter Laptop Memory Mode (hidden on full-GPU Tier A) */}
          {showCompactQuantOption && llm && (
            <div className="space-y-2 border-t border-line/70 pt-4">
              <SettingHeader
                title="Lighter Laptop Memory Mode"
                subtitle="Prefers smaller, bandwidth-friendly model variants on laptops with limited RAM."
                info={{
                  title: 'Lighter Laptop Memory Mode',
                  whatItDoes:
                    'When compact model variants are present on Tier B/C laptops, VoxMind selects them automatically to ease memory pressure.',
                  speedImpact:
                    '~15–25% faster word-by-word generation on CPU-only laptops.',
                  sizeAndTradeoff:
                    '0 MB toggle. Negligible quality difference; keeps extra headroom for browser tabs and PDFs.',
                  technical: 'Prefers IQ4_XS / Q4_K_S quantized GGUF variants over Q4_K_M',
                }}
              />
              <Toggle
                label="Prefer lighter memory format on laptops"
                description="Saves RAM bandwidth on CPU-only devices."
                checked={llm.quant_profile === 'compact'}
                onChange={(next) => {
                  if (busyKey) return;
                  void updateLlmEngine({ quant_profile: next ? 'compact' : 'standard' });
                }}
              />
            </div>
          )}

          {/* 1F. Fast Image & Diagram Reader (CPU-only Tier B/C laptops) */}
          {cpuVis && (cpuVis.recommended || cpuVis.installed) && (
            <div className="space-y-2.5 border-t border-line/70 pt-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <SettingHeader
                  title="Fast Image & Diagram Reader"
                  subtitle="Lightweight vision helper that describes charts and figures much faster on CPU-only laptops."
                  recommended={recommended.has('cpu_vision')}
                  info={{
                    title: 'Fast Image & Diagram Reader',
                    whatItDoes:
                      'Adds a compact vision model dedicated to describing embedded charts, figures, and slide images so your laptop does not wait minutes on a heavy multimodal model.',
                    speedImpact:
                      '4×–8× faster image and diagram descriptions on laptops without a dedicated GPU.',
                    sizeAndTradeoff: `~${Math.round(cpuVis.approx_size_mb)} MB download. Shorter visual descriptions than 12B, ideal for fast study notes.`,
                    technical: `Ollama ${cpuVis.model} · automatic CPU-only Tier B/C vision routing`,
                  }}
                />
                {cpuVis.installed ? (
                  <span className="shrink-0 rounded-full border border-mint/40 bg-mint-wash px-3 py-1 text-caption font-semibold text-mint-ink">
                    Active on CPU
                  </span>
                ) : (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={busyKey === 'dl_cpu_vision'}
                    disabled={anyBackendDownloading}
                    leadingIcon={<Download className="size-3.5" aria-hidden="true" />}
                    onClick={() =>
                      void startBackendDownload('cpu_vision', () => systemApi.downloadCpuVision())
                    }
                  >
                    Download (~{Math.round(cpuVis.approx_size_mb)} MB)
                  </Button>
                )}
              </div>
              {(cpuVis.downloading || activeBackendDl === 'cpu_vision') && (
                <ActiveDownloadBox
                  label="Downloading Fast Image & Diagram Reader…"
                  percent={pct}
                  downloadedBytes={progress.data?.downloaded_bytes}
                  totalBytes={progress.data?.total_bytes}
                  bytesPerSecond={progress.data?.bytes_per_second}
                  etaSeconds={progress.data?.eta_seconds}
                  onCancel={() => void handleCancelBackendDownload()}
                />
              )}
            </div>
          )}
        </Card>
      )}

      {/* Card 2: Voice & Audiobook Speed (All Tiers) */}
      <Card className="space-y-5 p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Volume2 className="size-4 text-blue-ink" aria-hidden="true" />
            <div>
              <h3 className="font-display text-h3 font-bold text-ink">
                Voice &amp; Audiobook Speed
              </h3>
              <p className="text-caption text-muted">
                Speed up long audiobooks, Listen Now streaming, and two-host study podcasts.
              </p>
            </div>
          </div>
          <span className="rounded-full border border-line bg-paper-alt px-2.5 py-0.5 text-[11px] font-semibold text-ink">
            Active: {voiceChipLabel}
          </span>
        </div>

        {/* 2A. GPU Voice Acceleration (NVIDIA) or Intel Voice Boost (OpenVINO) */}
        {ttsStatus?.hw_runtime_kind && (
          <div
            className={cn(
              'space-y-3 border-t border-line/70 pt-4',
              busyKey === 'tts_cfg' && 'pointer-events-none opacity-60',
            )}
          >
            {(() => {
              const isCudaVoice = ttsStatus.hw_runtime_kind === 'cuda';
              const title = isCudaVoice ? 'GPU Voice Acceleration' : 'Intel Voice Boost';
              const recKey: BoosterId = isCudaVoice ? 'gpu_voice' : 'intel_voice';
              const sizeMb = Math.round(ttsStatus.hw_runtime_size_mb ?? (isCudaVoice ? 770 : 96));
              return (
                <>
                  <SettingHeader
                    title={title}
                    subtitle={
                      isCudaVoice
                        ? 'Generates full Studio narration directly on your NVIDIA graphics card.'
                        : 'Speeds up Studio narration using your Intel graphics & processor.'
                    }
                    recommended={recommended.has(recKey)}
                    info={
                      isCudaVoice
                        ? {
                            title: 'GPU Voice Acceleration',
                            whatItDoes:
                              'Runs VoxMind’s full-quality Studio narrator directly on your NVIDIA GPU inside an isolated worker so VRAM clears cleanly when done.',
                            speedImpact:
                              '~15× real-time narration: 7-page doc in ~18s, 100-page book in ~8 min, 12-turn podcast in ~6s, first audio in ~2s.',
                            sizeAndTradeoff: `~${sizeMb} MB one-time download (automatically skips ~435 MB if NVIDIA GPU Boost is already installed). Zero quality loss.`,
                            technical:
                              'onnxruntime-gpu (CUDAExecutionProvider · HEURISTIC cuDNN) isolated worker',
                          }
                        : {
                            title: 'Intel Voice Boost',
                            whatItDoes:
                              'Accelerates VoxMind’s Studio narrator using Intel OpenVINO optimized execution on Intel Iris Xe graphics or Intel CPUs.',
                            speedImpact:
                              'Noticeably faster narration and lower CPU heat on Intel laptops with full Studio voice quality.',
                            sizeAndTradeoff: `~${sizeMb} MB one-time download. Zero quality loss; automatic CPU fallback.`,
                            technical: 'onnxruntime-openvino (GPU/CPU) isolated worker',
                          }
                    }
                  />

                  {ttsStatus.hw_runtime_downloading || activeBackendDl === 'tts_runtime' ? (
                    <ActiveDownloadBox
                      label={`Downloading ${title}…`}
                      percent={pct}
                      downloadedBytes={progress.data?.downloaded_bytes}
                      totalBytes={progress.data?.total_bytes}
                      bytesPerSecond={progress.data?.bytes_per_second}
                      etaSeconds={progress.data?.eta_seconds}
                      onCancel={() => void handleCancelBackendDownload()}
                    />
                  ) : !ttsStatus.hw_runtime_installed ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      loading={busyKey === 'dl_tts_runtime'}
                      disabled={anyBackendDownloading}
                      leadingIcon={<Download className="size-3.5" aria-hidden="true" />}
                      onClick={() =>
                        void startBackendDownload('tts_runtime', () =>
                          systemApi.downloadTtsRuntime(),
                        )
                      }
                    >
                      Enable {title} (~{sizeMb} MB)
                    </Button>
                  ) : (
                    <div className="space-y-2.5">
                      <Toggle
                        label={`Use ${title}`}
                        description="Turns off cleanly anytime to use multi-core CPU narration."
                        checked={ttsStatus.use_gpu}
                        onChange={(next) =>
                          void handleConfigureTts(
                            { use_gpu: next },
                            next
                              ? `${title} enabled.`
                              : 'Switched voice synthesis to multi-core CPU.',
                          )
                        }
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={Boolean(busyKey) || anyBackendDownloading}
                        leadingIcon={<Trash2 className="size-3.5" aria-hidden="true" />}
                        onClick={async () => {
                          setBusyKey('tts_rm_rt');
                          try {
                            const updated = await systemApi.removeTtsRuntime();
                            queryClient.setQueryData(['system', 'tts-accel'], updated);
                            toast.success(`Removed ${title}.`);
                          } catch (err) {
                            toast.error(
                              err instanceof ApiError ? err.message : 'Could not remove runtime.',
                            );
                          } finally {
                            setBusyKey(null);
                          }
                        }}
                      >
                        Remove runtime
                      </Button>
                    </div>
                  )}

                  {ttsStatus.hw_fallback_active && (
                    <p className="rounded-md border border-sunny/45 bg-sunny-wash px-3 py-2 text-caption text-amber-ink">
                      Switched to multi-core CPU automatically after a voice hardware error
                      {ttsStatus.hw_fallback_reason ? ` (${ttsStatus.hw_fallback_reason})` : ''}.
                    </p>
                  )}
                </>
              );
            })()}
          </div>
        )}

        {/* 2B. Express Audiobook Voice (Piper Neural Light ONNX) */}
        {piperStatus?.runtime_available && (
          <div className="space-y-3 border-t border-line/70 pt-4">
            <SettingHeader
              title="Express Audiobook Voice"
              subtitle="Ultra-fast narrator built for turning long books into audio quickly on any laptop."
              recommended={recommended.has('express_voice')}
              info={{
                title: 'Express Audiobook Voice',
                whatItDoes:
                  'Replaces the heavier Studio narrator with a super-light neural voice when generating new document audio — ideal for 50–100+ page books on CPU-only laptops.',
                speedImpact:
                  '~30× real-time on desktop CPU (7-page doc in ~8s, 100-page book in ~3–5 min, first sound in ~1.6s).',
                sizeAndTradeoff: `~${piperStatus.approx_size_mb} MB download. Single crisp American voice (less expressive than Studio’s 28 voices); switch back anytime.`,
                technical: 'Piper Neural Light ONNX (en_US-lessac-medium) · multi-worker CPU',
              }}
            />

            {piperStatus.downloading || activeBackendDl === 'piper' ? (
              <ActiveDownloadBox
                label="Downloading Express Audiobook Voice…"
                percent={pct}
                downloadedBytes={progress.data?.downloaded_bytes}
                totalBytes={progress.data?.total_bytes}
                bytesPerSecond={progress.data?.bytes_per_second}
                etaSeconds={progress.data?.eta_seconds}
                onCancel={() => void handleCancelBackendDownload()}
              />
            ) : piperStatus.installed ? (
              <div className="space-y-2.5">
                <Toggle
                  label="Use Express Audiobook Voice for new audio"
                  description="Turn off anytime to return to your selected Studio voice."
                  checked={isPiperActive}
                  onChange={async (next) => {
                    if (!user || busyKey) return;
                    setBusyKey('piper_toggle');
                    try {
                      const updated = await userApi.updateTtsEngineMode(
                        user.name,
                        next ? 'piper_turbo' : 'kokoro',
                      );
                      setUser(updated);
                      toast.success(
                        next
                          ? 'Express Audiobook Voice enabled.'
                          : 'Switched back to Studio voice.',
                      );
                    } catch (err) {
                      toast.error(
                        err instanceof ApiError ? err.message : 'Could not update voice engine.',
                      );
                    } finally {
                      setBusyKey(null);
                    }
                  }}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={Boolean(busyKey) || anyBackendDownloading}
                  leadingIcon={<Trash2 className="size-3.5" aria-hidden="true" />}
                  onClick={async () => {
                    setBusyKey('piper_rm');
                    try {
                      if (isPiperActive && user) {
                        const u = await userApi.updateTtsEngineMode(user.name, 'kokoro');
                        setUser(u);
                      }
                      const nextStatus = await systemApi.removePiper();
                      queryClient.setQueryData(['system', 'piper-turbo'], nextStatus);
                      toast.success('Removed Express Audiobook Voice.');
                    } catch (err) {
                      toast.error(
                        err instanceof ApiError ? err.message : 'Could not remove voice.',
                      );
                    } finally {
                      setBusyKey(null);
                    }
                  }}
                >
                  Remove
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={busyKey === 'dl_piper'}
                disabled={anyBackendDownloading}
                leadingIcon={<Download className="size-3.5" aria-hidden="true" />}
                onClick={() =>
                  void startBackendDownload('piper', () => systemApi.downloadPiper())
                }
              >
                Download Express Voice (~{piperStatus.approx_size_mb} MB)
              </Button>
            )}
          </div>
        )}

        {/* 2C. Studio Voice Quality & Size (Kokoro ONNX FP32/FP16/INT8) */}
        {ttsStatus && (
          <div className="space-y-3 border-t border-line/70 pt-4">
            <SettingHeader
              title="Studio Voice Quality & Size"
              subtitle="Choose between highest vocal fidelity or smaller, faster laptop voice files."
              info={{
                title: 'Studio Voice Quality & Size',
                whatItDoes:
                  'Controls which precision of the 28-voice Studio narrator is stored on your PC. Fast CPU uses less RAM and runs faster on laptops; Studio gives maximum audio clarity.',
                speedImpact:
                  'Fast CPU reduces memory footprint by 66% and speeds up laptop narration; Studio is best paired with GPU Voice Acceleration.',
                sizeAndTradeoff: `Studio ~${ttsStatus.fp32_size_mb ?? 338} MB · Compact ~${ttsStatus.fp16_size_mb ?? 196} MB · Fast CPU ~${ttsStatus.int8_size_mb ?? 115} MB.`,
                technical: 'Kokoro-82M v1.0 ONNX (FP32 / FP16 / INT8) · parallel CPU workers',
              }}
            />

            <Segmented<'fp32' | 'fp16' | 'int8'>
              label="Studio voice quality"
              value={selectedPrecision}
              onChange={(v) => void handlePrecisionChange(v)}
              options={[
                {
                  value: 'fp32',
                  label: `Studio (~${ttsStatus.fp32_size_mb ?? 338} MB)`,
                },
                {
                  value: 'fp16',
                  label: `Compact (~${ttsStatus.fp16_size_mb ?? 196} MB)`,
                },
                {
                  value: 'int8',
                  label: `Fast CPU (~${ttsStatus.int8_size_mb ?? 115} MB)`,
                },
              ]}
            />

            {ttsStatus.downloading || activeBackendDl === 'tts_weights' ? (
              <ActiveDownloadBox
                label="Downloading Studio voice weights…"
                percent={pct}
                downloadedBytes={progress.data?.downloaded_bytes}
                totalBytes={progress.data?.total_bytes}
                bytesPerSecond={progress.data?.bytes_per_second}
                etaSeconds={progress.data?.eta_seconds}
                onCancel={() => void handleCancelBackendDownload()}
              />
            ) : !selectedPrecisionInstalled ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={busyKey === 'dl_tts_weights'}
                disabled={anyBackendDownloading}
                leadingIcon={<Download className="size-3.5" aria-hidden="true" />}
                onClick={() =>
                  void startBackendDownload('tts_weights', () =>
                    systemApi.downloadTtsAccel(selectedPrecision),
                  )
                }
              >
                Download{' '}
                {selectedPrecision === 'fp32'
                  ? 'Studio'
                  : selectedPrecision === 'fp16'
                    ? 'Compact'
                    : 'Fast CPU'}{' '}
                weights (~{selectedPrecisionMb} MB)
              </Button>
            ) : null}

            {anyStudioWeightsInstalled && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Toggle
                  label="Use accelerated Studio voice engine"
                  description="Uses multi-core ONNX synthesis for faster narration."
                  checked={ttsStatus.enabled}
                  onChange={(next) =>
                    void handleConfigureTts(
                      { enabled: next },
                      next
                        ? 'Accelerated Studio voice enabled.'
                        : 'Switched to fallback voice mode.',
                    )
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={Boolean(busyKey) || anyBackendDownloading}
                  leadingIcon={<Trash2 className="size-3.5" aria-hidden="true" />}
                  onClick={async () => {
                    setBusyKey('tts_rm_w');
                    try {
                      const updated = await systemApi.removeTtsAccel();
                      queryClient.setQueryData(['system', 'tts-accel'], updated);
                      toast.success('Removed Studio voice weights.');
                    } catch (err) {
                      toast.error(
                        err instanceof ApiError ? err.message : 'Could not remove weights.',
                      );
                    } finally {
                      setBusyKey(null);
                    }
                  }}
                >
                  Remove weights
                </Button>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Card 3: Smart Search & Voice Input (All Tiers) */}
      <Card className="space-y-5 p-6">
        <div className="flex items-center gap-2.5">
          <Search className="size-4 text-blue-ink" aria-hidden="true" />
          <div>
            <h3 className="font-display text-h3 font-bold text-ink">
              Smart Search &amp; Voice Input
            </h3>
            <p className="text-caption text-muted">
              Tiny offline add-ons that improve document Q&amp;A accuracy and microphone speed on every tier.
            </p>
          </div>
        </div>

        {/* 3A. Meaning-Based Search (MiniLM INT8) */}
        {emb && emb.runtime_available && (
          <div className="space-y-2.5 border-t border-line/70 pt-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <SettingHeader
                title="Meaning-Based Search"
                subtitle="Finds relevant passages by concept and meaning — not just exact keywords."
                recommended={recommended.has('semantic_search')}
                info={{
                  title: 'Meaning-Based Search',
                  whatItDoes:
                    'Indexes your documents with local semantic embeddings fused with keyword matching so Document Chat, Subject Folders, and Tier D Instant Q&A find the right paragraphs even when you phrase questions differently.',
                  speedImpact:
                    '<38 ms retrieval across 100-page books with much better answer relevance across all tiers (especially Tier D).',
                  sizeAndTradeoff: `Only ~${emb.approx_size_mb} MB download. Negligible RAM usage.`,
                  technical: 'all-MiniLM-L6-v2 INT8 ONNX + Porter-BM25 RRF fusion',
                }}
              />
              {emb.installed ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={Boolean(busyKey) || anyBackendDownloading}
                  leadingIcon={<Trash2 className="size-3.5" aria-hidden="true" />}
                  onClick={async () => {
                    setBusyKey('rm_emb');
                    try {
                      const next = await systemApi.removeEmbeddings();
                      queryClient.setQueryData(['system', 'embeddings'], next);
                      toast.success('Removed Meaning-Based Search.');
                    } finally {
                      setBusyKey(null);
                    }
                  }}
                >
                  Installed · Remove
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={busyKey === 'dl_embeddings'}
                  disabled={anyBackendDownloading}
                  leadingIcon={<Download className="size-3.5" aria-hidden="true" />}
                  onClick={() =>
                    void startBackendDownload('embeddings', () =>
                      systemApi.downloadEmbeddings(),
                    )
                  }
                >
                  Download (~{emb.approx_size_mb} MB)
                </Button>
              )}
            </div>
            {(emb.downloading || activeBackendDl === 'embeddings') && (
              <ActiveDownloadBox
                label="Downloading Meaning-Based Search…"
                percent={pct}
                downloadedBytes={progress.data?.downloaded_bytes}
                totalBytes={progress.data?.total_bytes}
                bytesPerSecond={progress.data?.bytes_per_second}
                etaSeconds={progress.data?.eta_seconds}
                onCancel={() => void handleCancelBackendDownload()}
              />
            )}
          </div>
        )}

        {/* 3B. Instant Microphone Dictation (Moonshine Tiny ONNX) */}
        {stt && (
          <div className="space-y-2.5 border-t border-line/70 pt-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <SettingHeader
                title="Instant Microphone Dictation"
                subtitle="Transcribes spoken questions in a fraction of a second for hands-free Voice Q&A."
                badge={
                  <span className="rounded-full border border-line bg-paper-alt px-2 py-0.5 text-[10px] font-medium text-muted">
                    {stt.moonshine_installed ? 'Instant active' : 'Standard active'}
                  </span>
                }
                info={{
                  title: 'Instant Microphone Dictation',
                  whatItDoes:
                    'Replaces the heavier 30-second-window speech recognizer with a fast, variable-length offline speech engine tailored for short spoken questions.',
                  speedImpact:
                    'Transcribes short mic questions in ~0.2 seconds — huge responsiveness boost on CPU laptops.',
                  sizeAndTradeoff: `Only ~${stt.moonshine_size_mb} MB download. Automatically falls back to Whisper if needed.`,
                  technical: `Moonshine Tiny INT8 ONNX · active engine: ${stt.active_engine}`,
                }}
              />
              {stt.moonshine_installed ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={Boolean(busyKey) || anyBackendDownloading}
                  leadingIcon={<Trash2 className="size-3.5" aria-hidden="true" />}
                  onClick={async () => {
                    setBusyKey('rm_stt');
                    try {
                      const next = await systemApi.removeMoonshine();
                      queryClient.setQueryData(['system', 'stt'], next);
                      toast.success('Removed Instant Microphone Dictation.');
                    } finally {
                      setBusyKey(null);
                    }
                  }}
                >
                  Installed · Remove
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={busyKey === 'dl_stt'}
                  disabled={anyBackendDownloading}
                  leadingIcon={<Download className="size-3.5" aria-hidden="true" />}
                  onClick={() =>
                    void startBackendDownload('stt', () => systemApi.downloadMoonshine())
                  }
                >
                  Download (~{stt.moonshine_size_mb} MB)
                </Button>
              )}
            </div>
            {(stt.moonshine_downloading || activeBackendDl === 'stt') && (
              <ActiveDownloadBox
                label="Downloading Instant Microphone Dictation…"
                percent={pct}
                downloadedBytes={progress.data?.downloaded_bytes}
                totalBytes={progress.data?.total_bytes}
                bytesPerSecond={progress.data?.bytes_per_second}
                etaSeconds={progress.data?.eta_seconds}
                onCancel={() => void handleCancelBackendDownload()}
              />
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
