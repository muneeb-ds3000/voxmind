'use client';

/**
 * The tier chip (brief §4.2 point 5).
 *
 * Tier is a system truth, not a destination — so it reads as ambient status in
 * the navbar, and clicking through to /app/system is a drill-down rather than
 * navigation. Every "Why?" link in the app lands in the same place.
 */

import { Zap } from 'lucide-react';
import Link from 'next/link';

import { useTier } from '@/lib/hooks/queries';
import { cn } from '@/lib/utils/cn';
import type { Tier } from '@/types/api';

const TIER_TONE: Record<Tier, string> = {
  A: 'bg-mint-wash text-mint-ink border-mint/30',
  B: 'bg-blue-wash text-blue-ink border-blue/25',
  C: 'bg-blue-wash/70 text-blue-ink border-line',
  D: 'bg-sunny-wash text-amber-ink border-sunny/45',
  BELOW_MIN: 'bg-coral-wash text-coral-ink border-coral/30',
};

const TIER_LABEL: Record<Tier, string> = {
  A: 'Tier A',
  B: 'Tier B',
  C: 'Tier C',
  D: 'Tier D',
  BELOW_MIN: 'Below minimum',
};

export function TierBadge({ className }: { className?: string }) {
  const { data, isPending } = useTier();

  if (isPending) {
    return <span className={cn('h-7 w-20 animate-pulse rounded-full bg-line/60', className)} />;
  }
  if (!data) return null;

  return (
    <Link
      href="/app/system"
      title="What your computer can run"
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1',
        'text-caption font-semibold transition-opacity hover:opacity-85',
        TIER_TONE[data.tier],
        className,
      )}
    >
      <Zap className="size-3" aria-hidden="true" />
      {TIER_LABEL[data.tier]}
    </Link>
  );
}
