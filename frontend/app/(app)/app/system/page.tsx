'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  Cpu,
  HardDrive,
  MemoryStick,
  Minus,
  Monitor,
  Terminal,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect } from 'react';

import { Companion } from '@/components/companion/Companion';
import { HowItWorksStepper } from '@/components/marketing/HowItWorksStepper';
import { Button } from '@/components/ui/Button';
import { Card, Chip } from '@/components/ui/Card';
import { FadeInView, SpotlightCard, StaggerGroup, StaggerItem } from '@/components/ui/Motion';
import { ErrorState, Skeleton } from '@/components/ui/States';
import { systemApi } from '@/lib/api/endpoints';
import { queryKeys, useTier } from '@/lib/hooks/queries';
import { cn } from '@/lib/utils/cn';
import type { ArtifactReadiness, Tier } from '@/types/api';

const SUPPORTED_DOC_FORMATS = ['PDF', 'DOCX', 'TXT', 'EPUB', 'PPTX', 'RTF', 'Markdown'];
const SUPPORTED_IMAGE_FORMATS = ['JPG / JPEG', 'PNG', 'TIFF', 'HEIC / HEIF', 'WebP'];

/** Plain-language tier names and the companion's honest, never-apologetic voice. */
const TIER_COPY: Record<Tier, { name: string; line: string; mood: 'happy' | 'idle' | 'resting' }> = {
  A: { name: 'High-end', line: 'Your computer runs full 12B multimodal AI smoothly.', mood: 'happy' },
  B: { name: 'Mid-range', line: 'Your computer handles balanced local AI and Study tools smoothly.', mood: 'happy' },
  C: { name: 'Compact AI', line: 'Your computer runs compact local AI, vision, and Study tools cleanly.', mood: 'happy' },
  D: { name: 'Lightweight', line: 'Your computer handles OCR, extractive summaries, and neural speech.', mood: 'idle' },
  BELOW_MIN: {
    name: 'Below minimum',
    line: 'This computer is under the minimum for local AI models.',
    mood: 'resting',
  },
};

const FEATURES: { label: string; a: boolean; b: boolean; c: boolean; d: boolean }[] = [
  { label: 'Read text aloud', a: true, b: true, c: true, d: true },
  { label: 'Read text in images (OCR)', a: true, b: true, c: true, d: true },
  { label: 'Offline voice microphone', a: true, b: true, c: true, d: true },
  { label: 'Summarize', a: true, b: true, c: true, d: true },
  { label: 'Explain in plain language', a: true, b: true, c: true, d: false },
  { label: 'Describe images', a: true, b: true, c: true, d: false },
  { label: 'Refine & inline rewrite', a: true, b: true, c: true, d: false },
  { label: 'Study AI & AI Diagrams', a: true, b: true, c: true, d: false },
];

export default function SystemPage() {
  const queryClient = useQueryClient();
  const { data: tier, isPending: tierPending, error: tierError, refetch } = useTier();
  const setup = useQuery({
    queryKey: queryKeys.setup,
    queryFn: systemApi.setup,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  });

  const refresh = useCallback(() => {
    void refetch();
    void queryClient.invalidateQueries({ queryKey: queryKeys.setup });
  }, [queryClient, refetch]);

  useEffect(() => {
    refresh();
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        refresh();
      }
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [refresh]);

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
    <div className="mx-auto w-full max-w-app px-5 py-5 sm:px-8 sm:py-6 lg:px-10">
      {/* Tier hero */}
      <FadeInView>
        <SpotlightCard tone="mint" className="p-4 sm:p-5">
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
              <p className="mt-1 text-body text-muted">
                {tier.recommendation_reason || copy.line}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <TierFlag on={tier.usable_gpu} onLabel="GPU accelerated" offLabel="CPU only" />
                {tier.profile?.mode_label && <Chip tone="blue">{tier.profile.mode_label}</Chip>}
                {tier.cpu_limited && <Chip tone="amber">CPU-limited</Chip>}
                {tier.is_apple_silicon && <Chip tone="blue">Apple Silicon</Chip>}
              </div>
              {tier.warning && (
                <p className="mt-3 rounded-lg border border-amber/40 bg-amber-wash/70 px-3 py-2 text-caption text-ink">
                  <strong>Performance note:</strong> {tier.warning}
                </p>
              )}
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

      {tier.profile && (
        <>
          <h3 className="mt-8 font-display text-h2 font-bold text-ink">
            Active performance profile
          </h3>
          <Card className="mt-3 grid grid-cols-2 gap-4 p-4 sm:grid-cols-3 lg:grid-cols-6">
            <div>
              <p className="text-caption text-muted">Active LLM</p>
              <p className="mt-0.5 font-display text-label font-bold text-ink">
                {tier.profile.model ?? 'Extractive (sumy)'}
              </p>
            </div>
            <div>
              <p className="text-caption text-muted">Context window</p>
              <p className="mt-0.5 font-display text-label font-bold text-ink">
                {tier.profile.num_ctx > 0 ? `${tier.profile.num_ctx.toLocaleString()} tok` : 'N/A'}
              </p>
            </div>
            <div>
              <p className="text-caption text-muted">Chunk budget</p>
              <p className="mt-0.5 font-display text-label font-bold text-ink">
                {tier.profile.chunk_chars > 0 ? `${Math.round(tier.profile.chunk_chars / 1000)}K chars` : 'Full doc'}
              </p>
            </div>
            <div>
              <p className="text-caption text-muted">KV cache</p>
              <p className="mt-0.5 font-display text-label font-bold text-ink">
                {tier.profile.kv_cache_quantized ? 'Q8_0 + FlashAttn' : 'Default'}
              </p>
            </div>
            <div>
              <p className="text-caption text-muted">Threads / GPU</p>
              <p className="mt-0.5 font-display text-label font-bold text-ink">
                {tier.profile.num_thread ? `${tier.profile.num_thread} phys cores` : `Auto (${tier.profile.gpu_offload})`}
              </p>
            </div>
            <div>
              <p className="text-caption text-muted">Memory mode</p>
              <p className="mt-0.5 font-display text-label font-bold text-ink">
                {tier.profile.strict_sequential ? `Sequential (${tier.profile.keep_alive})` : `Resident (${tier.profile.keep_alive})`}
              </p>
            </div>
          </Card>
        </>
      )}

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
                {(['A', 'B', 'C', 'D'] as const).map((t) => (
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
                  <FeatureCell on={row.d} highlight={activeTier === 'D'} />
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

      {/* Pipeline & supported formats (migrated from public Services view) */}
      <h3 className="mt-10 font-display text-h2 font-bold text-ink">
        Processing pipeline
      </h3>
      <p className="mt-1 text-body text-muted">
        Five local stages from input file to spoken audio. Step 3 runs only when embedded images are present and supported by your tier.
      </p>
      <div className="mt-4">
        <HowItWorksStepper variant="grid" />
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <SpotlightCard tone="blue" className="p-5">
          <h4 className="font-display text-h3 font-bold text-ink">Supported documents</h4>
          <div className="mt-3 flex flex-wrap gap-2">
            {SUPPORTED_DOC_FORMATS.map((fmt) => (
              <Chip key={fmt} tone="blue">
                {fmt}
              </Chip>
            ))}
          </div>
          <p className="mt-3 text-caption text-muted">Up to 50 MB per file.</p>
        </SpotlightCard>
        <SpotlightCard tone="mint" className="p-5">
          <h4 className="font-display text-h3 font-bold text-ink">Supported images + OCR</h4>
          <div className="mt-3 flex flex-wrap gap-2">
            {SUPPORTED_IMAGE_FORMATS.map((fmt) => (
              <Chip key={fmt} tone="mint">
                {fmt}
              </Chip>
            ))}
          </div>
          <p className="mt-3 text-caption text-muted">Extracted locally with RapidOCR &amp; optional Vision.</p>
        </SpotlightCard>
      </div>
    </div>
  );
}

function TierMedallion({ tier }: { tier: Tier }) {
  const tone: Record<Tier, string> = {
    A: 'bg-mint text-white',
    B: 'bg-blue text-white',
    C: 'bg-blue/80 text-white',
    D: 'bg-sunny text-ink',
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
