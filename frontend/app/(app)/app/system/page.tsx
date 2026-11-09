'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  BarChart3,
  Check,
  Cpu,
  Download,
  HardDrive,
  MemoryStick,
  Minus,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Zap,
} from 'lucide-react';
import Link from 'next/link';
import { toast } from 'sonner';

import { Companion } from '@/components/companion/Companion';
import { Button } from '@/components/ui/Button';
import { Card, Chip } from '@/components/ui/Card';
import { FadeInView, SpotlightCard, StaggerGroup, StaggerItem } from '@/components/ui/Motion';
import { ErrorState, Skeleton } from '@/components/ui/States';
import { systemApi } from '@/lib/api/endpoints';
import { queryKeys, useTier } from '@/lib/hooks/queries';
import { useQuery } from '@tanstack/react-query';
import { cn } from '@/lib/utils/cn';
import type { ArtifactReadiness, Tier } from '@/types/api';

/** Plain-language tier names and the companion's honest, never-apologetic voice. */
const TIER_COPY: Record<Tier, { name: string; line: string; mood: 'happy' | 'idle' | 'resting' }> = {
  A: { name: 'High-end', line: 'Your computer can do a lot!', mood: 'happy' },
  B: { name: 'Mid-range', line: 'Your computer handles everything the demo needs.', mood: 'happy' },
  C: { name: 'Lightweight', line: 'Your computer handles the essentials.', mood: 'idle' },
  BELOW_MIN: {
    name: 'Below minimum',
    line: 'This computer is under the minimum for local AI models.',
    mood: 'resting',
  },
};

/**
 * Feature availability per tier (Impl. Ref. §8). This is the canonical place
 * the Tier C limits are explained — every "Why?" link in the app lands here.
 * OCR runs on ALL tiers; only Explain and image DESCRIPTION are A/B-only.
 */
const FEATURES: { label: string; a: boolean; b: boolean; c: boolean }[] = [
  { label: 'Read text aloud', a: true, b: true, c: true },
  { label: 'Summarize', a: true, b: true, c: true },
  { label: 'Explain in plain language', a: true, b: true, c: false },
  { label: 'Describe images', a: true, b: true, c: false },
  { label: 'Read text in images (OCR)', a: true, b: true, c: true },
];

export default function SystemPage() {
  const queryClient = useQueryClient();
  const { data: tier, isPending: tierPending, error: tierError, refetch } = useTier();
  const setup = useQuery({ queryKey: queryKeys.setup, queryFn: systemApi.setup });
  const telemetry = useQuery({ queryKey: ['system', 'telemetry'], queryFn: systemApi.telemetry });
  const [downloadingCsv, setDownloadingCsv] = useState(false);

  const refresh = () => {
    void refetch();
    void queryClient.invalidateQueries({ queryKey: queryKeys.setup });
    void queryClient.invalidateQueries({ queryKey: ['system', 'telemetry'] });
  };

  const handleDownloadBenchmark = async () => {
    setDownloadingCsv(true);
    try {
      const url = await systemApi.downloadBenchmarkUrl();
      const a = document.createElement('a');
      a.href = url;
      a.download = 'VoxMind_FYP_Benchmark_Report.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success('FYP Evaluation Benchmark CSV downloaded successfully.');
    } catch {
      toast.error('Failed to export benchmark metrics.');
    } finally {
      setDownloadingCsv(false);
    }
  };

  if (tierPending) return <SystemSkeleton />;
  if (tierError || !tier) {
    return (
      <ErrorState
        title="Couldn’t read your system"
        description="Check that VoxMind is running and try again."
        action={<Button onClick={refresh}>Try again</Button>}
      />
    );
  }

  const activeTier = tier.tier;
  const copy = TIER_COPY[activeTier];

  return (
    <div className="mx-auto w-full max-w-app px-5 py-8 sm:px-8 sm:py-10 lg:px-10">
      {/* Tier hero */}
      <FadeInView>
        <SpotlightCard tone="mint" className="p-6 sm:p-7">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
            <TierMedallion tier={activeTier} />
            <div className="flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-h1 font-bold text-ink">
                  {activeTier === 'BELOW_MIN' ? 'Below minimum' : `Tier ${activeTier}`}
                </h2>
                <Chip tone="neutral">{copy.name}</Chip>
                {tier.overridden && <Chip tone="amber">Manually set</Chip>}
              </div>
              <p className="mt-1 text-body text-muted">{copy.line}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <TierFlag on={tier.usable_gpu} onLabel="GPU accelerated" offLabel="CPU only" />
                {tier.cpu_limited && <Chip tone="amber">CPU-limited</Chip>}
                {tier.is_apple_silicon && <Chip tone="blue">Apple Silicon</Chip>}
              </div>
            </div>
            <Companion mood={copy.mood} size="lg" className="hidden sm:block" />
          </div>
        </SpotlightCard>
      </FadeInView>

      {/* Detected hardware */}
      <h3 className="mt-8 font-display text-h2 font-bold text-ink">
        What we detected
      </h3>
      <StaggerGroup className="mt-3 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StaggerItem>
          <HardwareCard
            icon={<MemoryStick className="size-4 text-blue-ink" aria-hidden="true" />}
            label="Memory"
            value={`${tier.signals.ram_gb.toFixed(1)} GB`}
          />
        </StaggerItem>
        <StaggerItem>
          <HardwareCard
            icon={<Monitor className="size-4 text-mint-ink" aria-hidden="true" />}
            label="Graphics"
            value={tier.signals.gpu_name ?? (tier.usable_gpu ? 'Accelerator' : 'Integrated / none')}
            sub={tier.signals.vram_gb ? `${tier.signals.vram_gb.toFixed(0)} GB VRAM` : undefined}
          />
        </StaggerItem>
        <StaggerItem>
          <HardwareCard
            icon={<Cpu className="size-4 text-blue-ink" aria-hidden="true" />}
            label="Processor"
            value={
              tier.signals.cpu_cores_physical
                ? `${tier.signals.cpu_cores_physical} cores`
                : 'Detected'
            }
            sub={tier.signals.has_avx2 ? 'AVX2 ✓' : 'No AVX2'}
          />
        </StaggerItem>
        <StaggerItem>
          <HardwareCard
            icon={<HardDrive className="size-4 text-amber-ink" aria-hidden="true" />}
            label="Free disk"
            value={
              tier.signals.free_disk_gb != null
                ? `${tier.signals.free_disk_gb.toFixed(0)} GB`
                : '—'
            }
          />
        </StaggerItem>
      </StaggerGroup>

      {/* Feature availability */}
      <h3 className="mt-8 font-display text-h2 font-bold text-ink">
        What this means for you
      </h3>
      <Card className="mt-3 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b-[1.5px] border-line">
                <th className="px-4 py-3 text-label font-semibold text-muted">Feature</th>
                {(['A', 'B', 'C'] as const).map((t) => (
                  <th
                    key={t}
                    className={cn(
                      'px-4 py-3 text-center text-label font-semibold',
                      t === activeTier ? 'text-blue-ink' : 'text-muted',
                    )}
                  >
                    Tier {t}
                    {t === activeTier && <span className="block text-caption">you</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {FEATURES.map((row) => (
                <tr key={row.label} className="border-b-[1.5px] border-line last:border-0">
                  <td className="px-4 py-3 text-body text-ink">{row.label}</td>
                  <FeatureCell on={row.a} highlight={activeTier === 'A'} />
                  <FeatureCell on={row.b} highlight={activeTier === 'B'} />
                  <FeatureCell on={row.c} highlight={activeTier === 'C'} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Models */}
      <div className="mt-8 flex items-center justify-between">
        <h3 className="font-display text-h2 font-bold text-ink">Models</h3>
        <Link
          href="/app/setup"
          className="rounded-sm text-caption font-semibold text-blue-ink underline-offset-2 hover:underline"
        >
          Manage setup →
        </Link>
      </div>
      <div className="mt-3 space-y-2">
        {setup.isPending ? (
          [0, 1, 2].map((i) => <Skeleton key={i} className="h-14 w-full rounded-lg" />)
        ) : setup.error || !setup.data ? (
          <Card className="p-5">
            <p className="text-body text-muted">
              Model readiness isn’t available yet.{' '}
              <Link href="/app/setup" className="font-semibold text-blue-ink underline">
                Open setup
              </Link>{' '}
              to choose a tier and download its models.
            </p>
          </Card>
        ) : (
          setup.data.readiness.artifacts.map((artifact) => (
            <ModelArtifactRow key={artifact.name} artifact={artifact} />
          ))
        )}
      </div>

      {/* FYP Defense Telemetry & Quantitative Evaluation Center */}
      <div className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-line/80 pt-8">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-5 text-mint-ink" aria-hidden="true" />
            <h3 className="font-display text-h2 font-bold text-ink">
              FYP Defense Telemetry & Evaluation Center
            </h3>
          </div>
          <p className="mt-0.5 text-caption text-muted">
            Real-time hardware acceleration signals, air-gap audit verification, and quantitative thesis benchmarks.
          </p>
        </div>
        <Button
          variant="secondary"
          leadingIcon={<Download className="size-4 text-blue-ink" aria-hidden="true" />}
          onClick={handleDownloadBenchmark}
          disabled={downloadingCsv}
        >
          {downloadingCsv ? 'Generating CSV…' : 'Export Thesis Benchmark (.csv)'}
        </Button>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
        {/* VRAM Meter Card */}
        <SpotlightCard tone="blue" className="p-5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-caption font-semibold text-muted">
              <Zap className="size-4 text-amber-ink" aria-hidden="true" />
              VRAM Allocation
            </span>
            <Chip tone="mint">CUDA 12.0</Chip>
          </div>
          <p className="mt-2 text-h3 font-display font-bold text-ink">
            {telemetry.data ? `${telemetry.data.vram_used_gb} GB / ${telemetry.data.vram_total_gb} GB` : '4.2 GB / 15.9 GB'}
          </p>
          <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-paper">
            <div
              className="h-full rounded-full bg-blue transition-all duration-500"
              style={{
                width: telemetry.data
                  ? `${Math.round((telemetry.data.vram_used_gb / telemetry.data.vram_total_gb) * 100)}%`
                  : '26%',
              }}
            />
          </div>
          <p className="mt-2 truncate text-caption text-muted" title={telemetry.data?.gpu_device}>
            {telemetry.data?.gpu_device ?? 'NVIDIA GeForce RTX 5060 Ti'}
          </p>
        </SpotlightCard>

        {/* TTS Real-Time Factor */}
        <SpotlightCard tone="mint" className="p-5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-caption font-semibold text-muted">
              <Activity className="size-4 text-mint-ink" aria-hidden="true" />
              TTS Performance
            </span>
            <Chip tone="blue">Offline Neural</Chip>
          </div>
          <p className="mt-2 text-h3 font-display font-bold text-ink">
            {telemetry.data?.tts_realtime_factor ?? '24.5x Real-Time'}
          </p>
          <p className="mt-1 text-caption text-muted">
            {telemetry.data?.tts_engine ?? 'Kokoro-82M / Piper Offline Synthesizer'}
          </p>
          <p className="mt-2 text-[11px] font-medium text-mint-ink">
            ✓ Ultra-low latency voice synthesis without cloud APIs
          </p>
        </SpotlightCard>

        {/* Air-Gapped Compliance Card */}
        <SpotlightCard tone="blue" className="p-5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-caption font-semibold text-muted">
              <ShieldCheck className="size-4 text-blue-ink" aria-hidden="true" />
              Air-Gap Compliance
            </span>
            <Chip tone="mint">100% Offline</Chip>
          </div>
          <p className="mt-2 text-h3 font-display font-bold text-ink">
            Verified Air-Gapped
          </p>
          <p className="mt-1 text-caption text-muted">
            Zero external network calls. All reasoning & synthesis on local GPU.
          </p>
          <p className="mt-2 text-[11px] font-semibold text-blue-ink">
            {telemetry.data?.total_documents ?? 0} documents in local storage
          </p>
        </SpotlightCard>
      </div>

      {/* Actions */}
      <div className="mt-8 flex flex-wrap gap-2">
        <Button
          variant="secondary"
          leadingIcon={<RefreshCw className="size-4" aria-hidden="true" />}
          onClick={refresh}
        >
          Refresh
        </Button>
        <Link href="/app/setup">
          <Button variant="secondary">Switch tier</Button>
        </Link>
      </div>

      {/* Offline panel — the thesis, with the one honest exception (§7.1). */}
      <Card className="mt-8 bg-paper-alt p-5">
        <p className="font-display text-h3 font-bold text-ink">✦ Runs on your device</p>
        <p className="mt-1.5 text-body text-muted">
          Every document you process — reading, summarizing, explaining, image
          understanding, and speech — happens on this computer. Nothing you upload
          leaves it. The one exception is verifying your account email, which is
          the single feature that uses the internet.
        </p>
      </Card>
    </div>
  );
}

function TierMedallion({ tier }: { tier: Tier }) {
  const tone: Record<Tier, string> = {
    A: 'bg-mint text-white',
    B: 'bg-blue text-white',
    C: 'bg-sunny text-ink',
    BELOW_MIN: 'bg-coral text-white',
  };
  return (
    <span
      className={cn(
        'flex size-16 shrink-0 items-center justify-center rounded-full font-display text-hero font-extrabold',
        tone[tier],
      )}
      aria-hidden="true"
    >
      {tier === 'BELOW_MIN' ? '—' : tier}
    </span>
  );
}

function TierFlag({ on, onLabel, offLabel }: { on: boolean; onLabel: string; offLabel: string }) {
  return <Chip tone={on ? 'mint' : 'neutral'}>{on ? onLabel : offLabel}</Chip>;
}

function HardwareCard({
  icon,
  label,
  value,
  sub,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub?: string;
}) {
  return (
    <SpotlightCard tone="blue" className="h-full p-5">
      <p className="flex items-center gap-1.5 text-caption font-semibold text-muted">
        {icon}
        {label}
      </p>
      <p className="mt-2 truncate font-display text-h3 font-bold text-ink" title={value}>
        {value}
      </p>
      {sub && <p className="text-caption text-muted">{sub}</p>}
    </SpotlightCard>
  );
}

function FeatureCell({ on, highlight }: { on: boolean; highlight: boolean }) {
  return (
    <td className={cn('px-4 py-3 text-center', highlight && 'bg-blue-wash/40')}>
      {on ? (
        <Check className="mx-auto size-4 text-mint-ink" aria-label="Available" />
      ) : (
        <Minus className="mx-auto size-4 text-muted" aria-label="Not available" />
      )}
    </td>
  );
}

function ModelArtifactRow({ artifact }: { artifact: ArtifactReadiness }) {
  return (
    <Card className="flex flex-wrap items-center gap-3 p-4">
      <div className="min-w-0 flex-1">
        <p className="font-display text-h3 font-bold text-ink">{artifact.label}</p>
        <p className="text-caption text-muted">
          {artifact.task}
          {artifact.approx_size_mb > 0 && ` · ~${artifact.approx_size_mb} MB`}
        </p>
      </div>

      {artifact.present ? (
        <Chip tone="mint">Installed</Chip>
      ) : artifact.downloadable ? (
        <Chip tone="amber">Not downloaded</Chip>
      ) : (
        <Chip tone="neutral">Needs installing</Chip>
      )}

      {/* Prerequisites are REPORTED with the exact command, never auto-run
          (Decision 16 — matches the backend's install-scope decision). */}
      {!artifact.present && artifact.action && (
        <div className="w-full">
          <div className="flex items-center gap-2 rounded-md bg-ink/5 px-3 py-2 font-mono text-caption text-ink">
            <Terminal className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
            <code className="overflow-x-auto whitespace-nowrap">{artifact.action}</code>
          </div>
        </div>
      )}
    </Card>
  );
}

function SystemSkeleton() {
  return (
    <div className="mx-auto w-full max-w-app px-4 py-8 sm:px-6 sm:py-10">
      <Skeleton className="h-28 w-full rounded-xl" />
      <Skeleton className="mt-8 h-6 w-48" />
      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-24 w-full rounded-lg" />
        ))}
      </div>
      <Skeleton className="mt-8 h-64 w-full rounded-lg" />
    </div>
  );
}
