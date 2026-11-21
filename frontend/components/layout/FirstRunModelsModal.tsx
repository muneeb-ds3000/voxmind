'use client';

import { Cpu, Download, HardDrive } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Card';
import { Modal } from '@/components/ui/Modal';
import { useSetup, useTier } from '@/lib/hooks/queries';
import {
  formatTransferSize,
  getMissingDownloadableSummary,
} from '@/lib/utils/downloadProgress';
import type { Tier } from '@/types/api';

const DISMISSED_KEY = 'voxmind.setupPromptDismissed';

const TIER_LABEL: Record<Tier, string> = {
  A: 'Tier A · High-end profile',
  B: 'Tier B · Balanced profile',
  C: 'Tier C · Lightweight CPU',
  BELOW_MIN: 'Below minimum specs',
};

const TIER_TONE: Record<Tier, 'mint' | 'blue' | 'amber' | 'coral'> = {
  A: 'mint',
  B: 'blue',
  C: 'amber',
  BELOW_MIN: 'coral',
};

function readDismissedForSession(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem(DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeDismissedForSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(DISMISSED_KEY, '1');
  } catch {
    // Ignore storage quota/private mode failures cleanly.
  }
}

export function FirstRunModelsModal() {
  const pathname = usePathname();
  const router = useRouter();
  const setup = useSetup();
  const tier = useTier();

  const [dismissed, setDismissed] = useState<boolean>(readDismissedForSession);

  const summary = getMissingDownloadableSummary(setup.data?.readiness.artifacts);
  const missingMb = summary.totalMb || setup.data?.readiness.missing_download_mb || 0;
  const activeTier: Tier =
    setup.data?.selected_tier ??
    setup.data?.detected_tier ??
    tier.data?.tier ??
    'C';

  const suppressedRoute =
    pathname === '/app/setup' || pathname === '/app/system';
  const hasMissingModels = summary.hasMissing && missingMb > 0;
  const open = !dismissed && !suppressedRoute && Boolean(setup.data) && hasMissingModels;

  const showCpuTierATip =
    activeTier === 'A' && tier.data != null && !tier.data.usable_gpu;

  function handleDismiss() {
    writeDismissedForSession();
    setDismissed(true);
  }

  function handleDownloadNow() {
    writeDismissedForSession();
    setDismissed(true);
    router.push('/app/setup?step=2');
  }

  return (
    <Modal
      open={open}
      onClose={handleDismiss}
      title="Download missing local AI models"
      description="Your app runtime is ready. Download these optional model weights now for offline AI summaries, neural speech, and captions — or install them later from System & Tier."
      footer={
        <>
          <Button variant="secondary" onClick={handleDismiss}>
            Later in System &amp; Tier
          </Button>
          <Button
            variant="primary"
            leadingIcon={<Download className="size-4" aria-hidden="true" />}
            onClick={handleDownloadNow}
          >
            Download now
          </Button>
        </>
      }
    >
      <div className="space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-canvas px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <Chip tone={TIER_TONE[activeTier]}>{TIER_LABEL[activeTier]}</Chip>
            {tier.data && !tier.data.usable_gpu && (
              <span className="inline-flex items-center gap-1 text-caption text-muted">
                <Cpu className="size-3.5" aria-hidden="true" />
                On-device CPU
              </span>
            )}
          </div>
          <span className="inline-flex items-center gap-1 text-caption font-semibold text-ink">
            <HardDrive className="size-3.5 text-muted" aria-hidden="true" />
            {formatTransferSize(missingMb * 1024 * 1024)} needed
          </span>
        </div>

        {showCpuTierATip && (
          <div className="rounded-xl border border-amber/30 bg-amber-wash/60 px-3.5 py-2.5 text-caption text-ink">
            <strong>Tip for CPU-only laptops:</strong> Your PC meets Tier A
            RAM (16 GB+), but without a dedicated GPU, Gemma 4 12B (~8 GB) runs
            slower on CPU. You can pick lighter <strong>Tier B (Qwen 3.5 4B)</strong>{' '}
            on the next screen for faster downloads and quicker replies.
          </div>
        )}

        <div className="divide-y divide-line rounded-xl border border-line bg-card">
          {summary.items.map((item) => (
            <div
              key={item.name}
              className="flex items-center justify-between gap-3 px-3.5 py-2.5"
            >
              <div className="min-w-0">
                <p className="truncate text-label font-semibold text-ink">
                  {item.label}
                </p>
                {item.task && (
                  <p className="truncate text-caption text-muted">
                    {item.task}
                  </p>
                )}
              </div>
              <span className="shrink-0 font-mono text-caption text-muted">
                {item.approx_size_mb > 0
                  ? formatTransferSize(item.approx_size_mb * 1024 * 1024)
                  : 'Required'}
              </span>
            </div>
          ))}
        </div>

        <p className="text-caption text-muted">
          Live download percentage, transfer speed, and estimated time remaining
          are shown during download. You can always open this anytime under{' '}
          <strong className="text-ink">System &amp; Tier</strong>.
        </p>
      </div>
    </Modal>
  );
}
