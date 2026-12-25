'use client';

import { useQueryClient } from '@tanstack/react-query';
import { motion, useReducedMotion } from 'motion/react';
import {
  Check,
  ChevronRight,
  Cpu,
  Download,
  HardDrive,
  Lock,
  MemoryStick,
  Monitor,
  Terminal,
  X,
} from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { toast } from 'sonner';

import { Companion } from '@/components/companion/Companion';
import { LogoMark } from '@/components/layout/Logo';
import { Button } from '@/components/ui/Button';
import { Card, Chip } from '@/components/ui/Card';
import { Skeleton } from '@/components/ui/States';
import { ApiError } from '@/lib/api/client';
import { systemApi } from '@/lib/api/endpoints';
import {
  queryKeys,
  useDownloadProgress,
  useSetup,
  useTier,
} from '@/lib/hooks/queries';
import { cn } from '@/lib/utils/cn';
import {
  formatEta,
  formatTransferSize,
  formatTransferSpeed,
} from '@/lib/utils/downloadProgress';
import type { Tier, TierOption } from '@/types/api';

type StepIndex = 0 | 1 | 2 | 3;
const STEP_TITLES = ['Welcome', 'Your computer', 'Choose setup', 'Download'];

const TIER_NAME: Record<Tier, string> = {
  A: 'High-end',
  B: 'Mid-range',
  C: 'Compact AI',
  D: 'Lightweight',
  BELOW_MIN: 'Below minimum',
};

function parseInitialStep(rawStep: string | null): StepIndex {
  const numeric = Number(rawStep);
  if (numeric === 0 || numeric === 1 || numeric === 2 || numeric === 3) {
    return numeric;
  }
  return 0;
}

function SetupWizardInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const reduceMotion = useReducedMotion();
  const queryClient = useQueryClient();

  const [step, setStep] = useState<StepIndex>(() =>
    parseInitialStep(searchParams.get('step')),
  );
  const [direction, setDirection] = useState<1 | -1>(1);
  // Only the user's explicit pick lives in state. The effective selection falls
  // back to the detected tier from query data — computed, not stored, so there
  // is no "copy query data into state" effect to go stale (or to trip the lint
  // rule that rightly flags that pattern).
  const [pickedTier, setPickedTier] = useState<Tier | null>(null);
  const [downloadStarted, setDownloadStarted] = useState(false);

  // Always start Setup scrolled cleanly to the top below the desktop titlebar.
  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [step]);

  const setup = useSetup();
  const tier = useTier();

  const selectedTier =
    pickedTier ?? setup.data?.selected_tier ?? setup.data?.detected_tier ?? null;

  const go = (next: StepIndex) => {
    setDirection(next > step ? 1 : -1);
    setStep(next);
  };

  const confirmTier = async (chosen: Tier, acknowledgeWarning: boolean) => {
    try {
      await systemApi.selectTier(chosen, acknowledgeWarning);
      setPickedTier(chosen);
      void queryClient.invalidateQueries({ queryKey: queryKeys.setup });
      void queryClient.invalidateQueries({ queryKey: queryKeys.tier });
      go(3);
    } catch (err) {
      toast.error(
        err instanceof ApiError ? err.message : 'Couldn’t select that tier.',
      );
    }
  };

  const startDownload = async () => {
    try {
      const initial = await systemApi.startDownload();
      queryClient.setQueryData(queryKeys.setupProgress, initial);
      setDownloadStarted(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        // Already running (e.g. resumed after reload) — just start polling.
        void queryClient.invalidateQueries({ queryKey: queryKeys.setupProgress });
        setDownloadStarted(true);
      } else {
        toast.error(
          err instanceof ApiError ? err.message : 'Couldn’t start the download.',
        );
      }
    }
  };

  return (
    <div className="flex min-h-[calc(100dvh-var(--desktop-tb-h,0px))] flex-col bg-paper">
      {/* Minimal top bar with progress dots and an escape hatch. */}
      <header className="flex items-center justify-between px-5 py-4 sm:px-8">
        <div className="flex items-center gap-2">
          <LogoMark bars="full" className="h-6 w-auto shrink-0" />
          <span className="font-display text-h3 font-extrabold tracking-tight text-ink">
            VoxMind
          </span>
        </div>
        <div className="flex items-center gap-1.5" aria-hidden="true">
          {STEP_TITLES.map((title, i) => (
            <span
              key={title}
              className={cn(
                'h-1.5 rounded-full transition-all duration-[240ms]',
                i === step ? 'w-6 bg-blue' : i < step ? 'w-1.5 bg-blue' : 'w-1.5 bg-line',
              )}
            />
          ))}
        </div>
        <button
          type="button"
          onClick={() => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.setup });
            void queryClient.invalidateQueries({ queryKey: queryKeys.tier });
            router.push('/app');
          }}
          className="rounded-sm p-1.5 text-muted transition-colors hover:text-ink"
          aria-label="Close setup"
        >
          <X className="size-5" aria-hidden="true" />
        </button>
      </header>

      <main id="main" className="flex flex-1 items-center justify-center overflow-hidden px-5 py-8">
        {/* Enter-only, keyed by step. An earlier version used
            `AnimatePresence mode="wait"` with an x-exit and `custom` — motion
            never fired exit-complete for it, so the old step stayed mounted and
            the wizard froze on step 0. A keyed motion.div that just slides the
            NEW step in has no exit to deadlock on. */}
        <motion.div
          key={step}
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, x: direction * 60 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: reduceMotion ? 0.12 : 0.42, ease: [0.65, 0, 0.35, 1] }}
          className="w-full max-w-lg"
        >
          {step === 0 && <WelcomeStep onNext={() => go(1)} />}
          {step === 1 && (
            <DetectStep
              loading={tier.isPending}
              tierLetter={setup.data?.detected_tier ?? tier.data?.recommended_tier ?? tier.data?.tier ?? null}
              reason={setup.data?.recommendation_reason ?? tier.data?.recommendation_reason ?? null}
              signals={tier.data?.signals}
              onBack={() => go(0)}
              onNext={() => go(2)}
            />
          )}
          {step === 2 && (
            <ChooseStep
              loading={setup.isPending}
              options={setup.data?.options ?? []}
              detected={setup.data?.detected_tier ?? null}
              selected={selectedTier}
              usableGpu={Boolean(tier.data?.signals?.usable_gpu)}
              onSelect={setPickedTier}
              onBack={() => go(1)}
              onConfirm={confirmTier}
            />
          )}
          {step === 3 && (
            <DownloadStep
              started={downloadStarted}
              onStart={startDownload}
              onFinish={() => {
                void queryClient.invalidateQueries({ queryKey: queryKeys.setup });
                void queryClient.invalidateQueries({ queryKey: queryKeys.tier });
                router.push('/app');
              }}
            />
          )}
        </motion.div>
      </main>
    </div>
  );
}

export default function SetupWizardPage() {
  return (
    <Suspense fallback={null}>
      <SetupWizardInner />
    </Suspense>
  );
}

/* ------------------------------------------------------------------ Step 0 */
function WelcomeStep({ onNext }: { onNext: () => void }) {
  return (
    <div className="text-center">
      <Companion mood="happy" size="xl" className="mx-auto" />
      <h1 className="mt-6 font-display text-hero font-extrabold text-ink">
        Let’s set up VoxMind for your computer.
      </h1>
      <p className="mx-auto mt-3 max-w-md text-body text-muted">
        We’ll check what your computer can run, then download only the models it
        needs. It all stays on this device.
      </p>
      <Button
        className="mt-7"
        size="lg"
        trailingIcon={<ChevronRight className="size-4" aria-hidden="true" />}
        onClick={onNext}
      >
        Get started
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------------ Step 1 */
function DetectStep({
  loading,
  tierLetter,
  reason,
  signals,
  onBack,
  onNext,
}: {
  loading: boolean;
  tierLetter: Tier | null;
  reason?: string | null;
  signals?: {
    ram_gb: number;
    gpu_name: string | null;
    usable_gpu: boolean;
    cpu_cores_physical: number | null;
    has_avx2: boolean;
    free_disk_gb: number | null;
    vram_gb: number | null;
  };
  onBack: () => void;
  onNext: () => void;
}) {
  const [revealed, setRevealed] = useState(0);

  const gpuDisplay = signals
    ? signals.gpu_name
      ? signals.vram_gb
        ? `${signals.gpu_name} (${signals.vram_gb.toFixed(0)} GB VRAM)`
        : signals.gpu_name
      : signals.usable_gpu
        ? 'Accelerator'
        : 'Integrated / none'
    : '';

  const rows = signals
    ? [
        {
          icon: <MemoryStick className="size-4" aria-hidden="true" />,
          label: 'Memory',
          value: `${signals.ram_gb.toFixed(1)} GB`,
        },
        {
          icon: <Monitor className="size-4" aria-hidden="true" />,
          label: 'Graphics',
          value: gpuDisplay,
        },
        {
          icon: <Cpu className="size-4" aria-hidden="true" />,
          label: 'Processor',
          value: `${signals.cpu_cores_physical ?? '?'} cores${signals.has_avx2 ? ' · AVX2' : ''}`,
        },
        {
          icon: <HardDrive className="size-4" aria-hidden="true" />,
          label: 'Free disk',
          value: signals.free_disk_gb != null ? `${signals.free_disk_gb.toFixed(0)} GB` : '—',
        },
      ]
    : [];

  // Reveal rows one at a time (§9.7 step 2 — 180ms stagger).
  useEffect(() => {
    if (loading || rows.length === 0) return;
    if (revealed >= rows.length) return;
    const id = window.setTimeout(() => setRevealed((r) => r + 1), 180);
    return () => window.clearTimeout(id);
  }, [loading, revealed, rows.length]);

  const done = !loading && revealed >= rows.length;

  return (
    <div>
      <div className="text-center">
        <Companion mood={done ? 'happy' : 'thinking'} size="lg" className="mx-auto" />
        <h1 className="mt-5 font-display text-h1 font-bold text-ink">
          {done ? 'Here’s what we found' : 'Checking your computer…'}
        </h1>
      </div>

      <Card className="mt-6 divide-y divide-line p-0">
        {loading
          ? [0, 1, 2, 3].map((i) => <Skeleton key={i} className="m-4 h-6" />)
          : rows.map((row, i) => (
              <div
                key={row.label}
                className={cn(
                  'flex items-center gap-3 px-4 py-3 transition-opacity duration-[240ms]',
                  i < revealed ? 'opacity-100' : 'opacity-0',
                )}
              >
                <span className="text-muted">{row.icon}</span>
                <span className="flex-1 text-label font-semibold text-muted">
                  {row.label}
                </span>
                <span className="font-display font-bold text-ink">{row.value}</span>
              </div>
            ))}
      </Card>

      {done && tierLetter && (
        <motion.div
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.24, ease: [0.34, 1.56, 0.64, 1] }}
          className="mt-6 flex items-center gap-3 rounded-lg bg-blue-wash p-4"
        >
          <span className="flex size-11 items-center justify-center rounded-full bg-blue font-display text-h2 font-extrabold text-white">
            {tierLetter === 'BELOW_MIN' ? '—' : tierLetter}
          </span>
          <div>
            <p className="font-display text-h3 font-bold text-ink">
              {tierLetter === 'BELOW_MIN' ? 'Below minimum' : `Tier ${tierLetter}`} ·{' '}
              {TIER_NAME[tierLetter]}
            </p>
            <p className="text-caption text-muted">
              {reason || 'This is what your computer can run efficiently.'}
            </p>
          </div>
        </motion.div>
      )}

      <div className="mt-7 flex justify-between">
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button
          disabled={!done}
          trailingIcon={<ChevronRight className="size-4" aria-hidden="true" />}
          onClick={onNext}
        >
          Choose your setup
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ Step 2 */
function ChooseStep({
  loading,
  options,
  detected,
  selected,
  usableGpu,
  onSelect,
  onBack,
  onConfirm,
}: {
  loading: boolean;
  options: TierOption[];
  detected: Tier | null;
  selected: Tier | null;
  usableGpu: boolean;
  onSelect: (tier: Tier) => void;
  onBack: () => void;
  onConfirm: (tier: Tier, acknowledgeWarning: boolean) => void;
}) {
  const [acknowledgedWarning, setAcknowledgedWarning] = useState(false);
  const selectedOption = options.find((o) => o.tier === selected) ?? null;
  const needsAck = Boolean(
    selectedOption?.allowed &&
      (selectedOption?.requires_acknowledgment || selectedOption?.warning),
  );
  const isCpuTierA = selectedOption?.tier === 'A' && !usableGpu;

  return (
    <div>
      <h1 className="text-center font-display text-h1 font-bold text-ink">
        Choose your setup
      </h1>
      <p className="mt-2 text-center text-body text-muted">
        We recommend the setup that runs fastest on your computer. Lighter options
        are smaller downloads; heavier options show a warning if your PC will be slow.
      </p>

      <div className="mt-6 space-y-3">
        {loading
          ? [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 w-full rounded-lg" />)
          : options.map((option) => (
              <TierChoice
                key={option.tier}
                option={option}
                recommended={option.tier === detected}
                selected={option.tier === selected}
                onSelect={() => {
                  if (!option.allowed) return;
                  setAcknowledgedWarning(false);
                  onSelect(option.tier);
                }}
              />
            ))}
      </div>

      {needsAck && selectedOption && (
        <div className="mt-4 rounded-xl border border-amber/40 bg-amber-wash/60 p-3.5 text-caption text-ink">
          <p className="font-semibold text-amber-ink">
            {isCpuTierA
              ? 'Heavy CPU load warning for Tier A'
              : `Performance warning for Tier ${selectedOption.tier}`}
          </p>
          <p className="mt-1">
            {selectedOption.warning ??
              'This setup exceeds the recommended model size for your hardware and may run slowly.'}
          </p>
          <label className="mt-2.5 flex cursor-pointer items-center gap-2 font-medium text-ink">
            <input
              type="checkbox"
              checked={acknowledgedWarning}
              onChange={(e) => setAcknowledgedWarning(e.target.checked)}
              className="size-4 accent-amber"
            />
            <span>
              {isCpuTierA
                ? 'I understand Tier A runs Gemma 12B without a dedicated 12 GB+ GPU and will be very slow on CPU'
                : 'I understand this setup may run slowly on this computer'}
            </span>
          </label>
        </div>
      )}

      <div className="mt-7 flex justify-between">
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button
          disabled={!selected || (needsAck && !acknowledgedWarning)}
          trailingIcon={<ChevronRight className="size-4" aria-hidden="true" />}
          onClick={() => selected && onConfirm(selected, acknowledgedWarning)}
        >
          {needsAck ? 'Use anyway' : 'Use this setup'}
        </Button>
      </div>
    </div>
  );
}

function TierChoice({
  option,
  recommended,
  selected,
  onSelect,
}: {
  option: TierOption;
  recommended: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const blocked = !option.allowed;
  const warned = option.allowed && Boolean(option.warning);
  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={blocked}
      aria-pressed={selected}
      className={cn(
        'flex w-full items-center gap-4 rounded-lg border-[1.5px] p-4 text-left transition-all duration-[140ms]',
        selected ? 'border-blue bg-blue-wash' : 'border-line bg-card',
        blocked ? 'cursor-not-allowed opacity-70' : 'hover:border-blue',
      )}
    >
      <span
        className={cn(
          'flex size-11 shrink-0 items-center justify-center rounded-full font-display text-h2 font-extrabold',
          blocked ? 'bg-line text-muted' : 'bg-blue text-white',
        )}
        aria-hidden="true"
      >
        {option.tier === 'BELOW_MIN' ? '—' : option.tier}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-display text-h3 font-bold text-ink">
            Tier {option.tier} · {TIER_NAME[option.tier]}
          </span>
          {recommended && !blocked && <Chip tone="mint">Recommended</Chip>}
          {warned && <Chip tone="amber">Slower on this PC</Chip>}
          {blocked && (
            <Chip tone="neutral">
              <Lock className="size-3" aria-hidden="true" /> Not supported
            </Chip>
          )}
        </div>
        {blocked && option.reason ? (
          <p className="mt-1 text-caption text-muted">{option.reason}</p>
        ) : (
          <p className="mt-1 text-caption text-muted">
            {option.model_label ? `${option.model_label} · ` : ''}
            {option.total_download_mb > 0
              ? `~${(option.total_download_mb / 1024).toFixed(1)} GB download`
              : 'No large download needed'}
            {option.effective_num_ctx
              ? ` · ${Math.round(option.effective_num_ctx / 1024)}K ctx (${option.profile_mode || 'auto'})`
              : ''}
          </p>
        )}
      </div>
      {selected && <Check className="size-5 shrink-0 text-blue" aria-hidden="true" />}
    </button>
  );
}

/* ------------------------------------------------------------------ Step 3 */
function DownloadStep({
  started,
  onStart,
  onFinish,
}: {
  started: boolean;
  onStart: () => void;
  onFinish: () => void;
}) {
  const queryClient = useQueryClient();
  const progress = useDownloadProgress(started);
  const data = progress.data;

  const [cancelling, setCancelling] = useState(false);

  const artifacts = data?.artifacts ?? [];
  const allDone = data?.finished ?? false;
  const failed = data?.failed ?? false;
  const cancelled = data?.cancelled ?? false;

  const overallPercent = Math.max(0, Math.min(100, data?.overall_percent ?? 0));
  const downloadedBytes = data?.downloaded_bytes ?? 0;
  const totalBytes = data?.total_bytes ?? 0;
  const speedText = formatTransferSpeed(data?.bytes_per_second ?? 0);
  const etaText = allDone
    ? cancelled
      ? 'Download cancelled'
      : failed
        ? 'Download interrupted'
        : 'All models ready'
    : cancelled
      ? 'Cancelling…'
      : formatEta(data?.eta_seconds);

  const handleCancel = async () => {
    setCancelling(true);
    try {
      const res = await systemApi.cancelDownload();
      queryClient.setQueryData(queryKeys.setupProgress, res);
    } catch {
      toast.error('Could not cancel download.');
    } finally {
      setCancelling(false);
    }
  };

  useEffect(() => {
    if (!allDone) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.setup });
    void queryClient.invalidateQueries({ queryKey: queryKeys.tier });
  }, [allDone, queryClient]);

  return (
    <div>
      <div className="text-center">
        <Companion
          mood={allDone && !failed && !cancelled ? 'happy' : started && !allDone ? 'thinking' : 'idle'}
          size="lg"
          className="mx-auto"
        />
        <h1 className="mt-5 font-display text-h1 font-bold text-ink">
          {allDone
            ? cancelled
              ? 'Download cancelled'
              : failed
                ? 'Download paused on an item'
                : 'All set!'
            : started
              ? 'Downloading models…'
              : 'Ready to download'}
        </h1>
        <p className="mt-2 text-body text-muted">
          {allDone && !failed && !cancelled
            ? 'Your models are ready. Everything runs on this computer from here.'
            : 'We’ll fetch only the models your setup needs. You can keep using the app once it’s done.'}
        </p>
      </div>

      {!started ? (
        <div className="mt-7 text-center">
          <Button
            size="lg"
            leadingIcon={<Download className="size-4" aria-hidden="true" />}
            onClick={onStart}
          >
            Start download
          </Button>
        </div>
      ) : (
        <div className="mt-6 space-y-4">
          {data && (
            <Card className="p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <p className="font-display text-h2 font-extrabold text-ink tabular">
                    {Math.round(overallPercent)}%
                  </p>
                  <p className="text-caption text-muted tabular">
                    {totalBytes > 0
                      ? `${formatTransferSize(downloadedBytes)} of ${formatTransferSize(totalBytes)}`
                      : 'Preparing downloads…'}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-label font-semibold text-ink tabular">
                    {etaText}
                  </p>
                  {speedText && !allDone && (
                    <p className="text-caption text-blue-ink tabular">
                      {speedText}
                    </p>
                  )}
                </div>
              </div>
              <div
                className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-paper-alt"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(overallPercent)}
                aria-label="Overall model download progress"
              >
                <div
                  className={cn(
                    'h-full rounded-full transition-[width] duration-300',
                    allDone && !failed && !cancelled
                      ? 'bg-mint'
                      : failed
                        ? 'bg-coral'
                        : cancelled
                          ? 'bg-muted/50'
                          : 'bg-gradient-to-r from-mint to-blue',
                  )}
                  style={{
                    width: `${allDone && !failed && !cancelled ? 100 : Math.max(overallPercent > 0 ? 3 : 0, overallPercent)}%`,
                  }}
                />
              </div>
            </Card>
          )}

          <Card className="divide-y divide-line p-0">
            {progress.isPending && artifacts.length === 0 ? (
              [0, 1].map((i) => <Skeleton key={i} className="m-4 h-6" />)
            ) : artifacts.length === 0 ? (
              <p className="p-4 text-center text-body text-muted">
                Preparing…
              </p>
            ) : (
              artifacts.map((artifact) => (
                <div key={artifact.name} className="px-4 py-3">
                  <div className="flex items-center gap-3">
                    <ArtifactStatusDot status={artifact.status} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-label font-semibold text-ink">
                        {artifact.label}
                      </p>
                      {artifact.status === 'failed' && artifact.error ? (
                        <p className="truncate text-caption text-coral-ink">
                          {artifact.error}
                        </p>
                      ) : artifact.detail ? (
                        <p className="truncate text-caption text-muted">
                          {artifact.detail}
                        </p>
                      ) : null}
                    </div>
                    <div className="shrink-0 text-right tabular">
                      {artifact.status === 'downloading' && (
                        <p className="text-caption font-semibold text-blue-ink">
                          Downloading…
                        </p>
                      )}
                      {artifact.status === 'done' && (
                        <p className="text-caption font-semibold text-mint-ink">
                          Ready
                        </p>
                      )}
                      {artifact.status === 'skipped' && (
                        <p className="text-caption text-muted">Already installed</p>
                      )}
                      {artifact.status === 'pending' && artifact.total_mb > 0 && (
                        <p className="text-caption text-muted">{artifact.total_mb} MB</p>
                      )}
                      {artifact.status === 'failed' && (
                        <p className="text-caption font-semibold text-coral-ink">
                          Failed
                        </p>
                      )}
                      {artifact.status === 'cancelled' && (
                        <p className="text-caption text-muted">Cancelled</p>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
          </Card>
        </div>
      )}

      {/* Prerequisites: reported with their command, never auto-installed. */}
      <PrereqNote />

      <div className="mt-7 flex justify-end gap-2.5">
        {started && !allDone && (
          <Button
            variant="secondary"
            loading={cancelling}
            disabled={cancelled}
            onClick={() => void handleCancel()}
          >
            {cancelled ? 'Cancelling…' : 'Cancel download'}
          </Button>
        )}
        {started && allDone && (failed || cancelled) && (
          <Button
            variant="secondary"
            leadingIcon={<Download className="size-4" aria-hidden="true" />}
            onClick={onStart}
          >
            Retry download
          </Button>
        )}
        <Button
          disabled={started && !allDone}
          onClick={onFinish}
          trailingIcon={allDone && !failed && !cancelled ? undefined : <ChevronRight className="size-4" aria-hidden="true" />}
        >
          {allDone
            ? failed || cancelled
              ? 'Continue anyway'
              : 'Start using VoxMind'
            : started
              ? 'Downloading…'
              : 'Skip for now'}
        </Button>
      </div>
    </div>
  );
}

function ArtifactStatusDot({ status }: { status: string }) {
  if (status === 'done')
    return (
      <span className="flex size-6 items-center justify-center rounded-full bg-mint text-white">
        <Check className="size-3.5" aria-hidden="true" />
      </span>
    );
  if (status === 'failed')
    return (
      <span className="flex size-6 items-center justify-center rounded-full bg-coral text-white">
        <X className="size-3.5" aria-hidden="true" />
      </span>
    );
  if (status === 'downloading')
    return <span className="size-6 animate-pulse rounded-full bg-sunny" aria-hidden="true" />;
  if (status === 'skipped')
    return <span className="size-6 rounded-full bg-line" aria-hidden="true" />;
  return <span className="size-6 rounded-full border-[1.5px] border-line" aria-hidden="true" />;
}

function PrereqNote() {
  const setup = useSetup();
  const prereqs =
    setup.data?.readiness.artifacts.filter((a) => !a.downloadable && a.action) ?? [];
  if (prereqs.length === 0) return null;

  return (
    <div className="mt-4 rounded-lg border-[1.5px] border-line bg-paper-alt p-4">
      <p className="text-label font-semibold text-ink">You’ll need to install these yourself</p>
      <div className="mt-2 space-y-2">
        {prereqs.map((p) => (
          <div key={p.name}>
            <p className="text-caption text-muted">{p.label}</p>
            <div className="mt-1 flex items-center gap-2 rounded-md bg-ink/5 px-3 py-1.5 font-mono text-caption text-ink">
              <Terminal className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
              <code className="overflow-x-auto whitespace-nowrap">{p.action}</code>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
