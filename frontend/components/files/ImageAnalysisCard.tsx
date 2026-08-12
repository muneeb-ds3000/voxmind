'use client';

/**
 * The component that carries the mixed-content contract (brief §8.3).
 *
 * Seven states, derived from `(category, embedded_image_count,
 * embedded_images_described, status, tier)` — never from tier alone.
 *
 * The state ORDER below matters. "Already described" is checked before "not
 * available on this tier", so a document analyzed on Tier A and later opened on
 * a Tier C machine reports `done` rather than claiming a feature is missing
 * while its descriptions sit visible further down the page.
 *
 * All the conditions come from the selectors in types/api.ts. This file renders
 * them; it does not re-derive them.
 */

import { ArrowDown, RefreshCw } from 'lucide-react';
import Link from 'next/link';

import { Companion } from '@/components/companion/Companion';
import { Button } from '@/components/ui/Button';
import { ProgressBar } from '@/components/ui/States';
import { cn } from '@/lib/utils/cn';
import {
  canEnrichWithImages,
  imagesUnavailableOnTier,
  includesImageContent,
  needsImageAnalysis,
  type FileDetail,
  type Tier,
} from '@/types/api';

type CardState =
  | 'none'
  | 'optional-available'
  | 'required-pending'
  | 'running'
  | 'done'
  | 'unavailable-tier-c'
  | 'failed';

function resolveState(
  file: FileDetail,
  tier: Tier | null,
  isRunning: boolean,
): CardState {
  if (isRunning) return 'running';
  if (file.status === 'FAILED' && file.embedded_image_count > 0) return 'failed';
  if (needsImageAnalysis(file)) return 'required-pending';
  if (canEnrichWithImages(file, tier)) return 'optional-available';
  if (imagesUnavailableOnTier(file, tier)) return 'unavailable-tier-c';
  if (includesImageContent(file)) return 'done';
  return 'none';
}

export function ImageAnalysisCard({
  file,
  tier,
  isRunning,
  onAnalyze,
  onSkip,
  skipped = false,
  onJumpToImages,
}: {
  file: FileDetail;
  tier: Tier | null;
  isRunning: boolean;
  onAnalyze: () => void;
  /** Dismiss the optional prompt. Only that prompt can be dismissed. */
  onSkip?: () => void;
  skipped?: boolean;
  /** Scroll to the descriptions. Only meaningful once they exist. */
  onJumpToImages?: () => void;
}) {
  const state = resolveState(file, tier, isRunning);

  // §8.3 state 7: a document with no images renders NOTHING. No empty ceremony.
  if (state === 'none') return null;

  const shell = (extra: string) =>
    cn('rounded-lg border-[1.5px] p-5 sm:p-6', extra);

  if (state === 'required-pending') {
    return (
      <div className={shell('border-blue/25 bg-blue-wash')}>
        <Row mood="reading">
          <h3 className="font-display text-h3 font-bold text-ink">
            This file is an image
          </h3>
          <p className="mt-1 text-body text-muted">
            VoxMind needs to read the text in it before anything else can happen.
          </p>
          {/* Auto-triggered on upload, so this is the retry affordance for
              anyone who lands here after a failure or a refresh. */}
          <Button className="mt-4" onClick={onAnalyze}>
            Read the text
          </Button>
        </Row>
      </div>
    );
  }

  if (state === 'running') {
    const isOcr = file.category !== 'DOCUMENT';
    return (
      <div className={shell('border-sunny/45 bg-sunny-wash')}>
        <Row mood="thinking">
          <h3 className="font-display text-h3 font-bold text-ink">
            {isOcr ? 'Reading the text…' : 'Looking at the images…'}
          </h3>
          <p className="mt-1 text-body text-muted">
            {isOcr
              ? 'This can take a moment on a scanned document.'
              : `Describing ${file.embedded_image_count} image${file.embedded_image_count === 1 ? '' : 's'} from this document.`}
          </p>
          {/* Indeterminate, always: /status reports no numeric progress, and a
              fake percentage would be a lie the user can time (Decision 21). */}
          <ProgressBar className="mt-4" />
        </Row>
      </div>
    );
  }

  if (state === 'optional-available') {
    // Waved off: the prompt goes, and the provenance badge beside the output
    // carries on saying the images are not included, with the same action
    // attached. Asking twice on one screen is what made it feel duplicated.
    if (skipped) return null;

    return (
      <div className={shell('border-line bg-card')}>
        <Row mood="idle">
          <h3 className="font-display text-h3 font-bold text-ink">
            This document has {file.embedded_image_count} image
            {file.embedded_image_count === 1 ? '' : 's'}
          </h3>
          <p className="mt-1 text-body text-muted">
            Analyze them to include what&rsquo;s in them in your summary,
            explanation, and audio.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button onClick={onAnalyze}>Analyze images</Button>
            {onSkip && (
              <Button variant="ghost" onClick={onSkip}>
                Skip for now
              </Button>
            )}
          </div>
        </Row>
      </div>
    );
  }

  if (state === 'unavailable-tier-c') {
    return (
      <div className={shell('border-line bg-paper-alt')}>
        <Row mood="resting">
          <h3 className="font-display text-h3 font-bold text-ink">
            Image analysis isn&rsquo;t available on this tier
          </h3>
          <p className="mt-1 text-body text-muted">
            Your computer runs the lightweight setup, which doesn&rsquo;t include
            an image model. The document&rsquo;s text is fully available — only
            the pictures inside it can&rsquo;t be described.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {/* Rendered DISABLED, not removed: a hidden feature is
                undiscoverable, a disabled one with a reason teaches the tier
                system (Decision 9). The backend also returns 400 here. */}
            <Button disabled>Analyze images</Button>
            <Link
              href="/app/system"
              className="rounded-sm text-caption font-semibold text-blue-ink underline-offset-2 hover:underline"
            >
              Why? →
            </Link>
          </div>
        </Row>
      </div>
    );
  }

  if (state === 'failed') {
    return (
      <div className={shell('border-coral/30 bg-coral-wash')}>
        <Row mood="concerned">
          <h3 className="font-display text-h3 font-bold text-ink">
            Couldn&rsquo;t analyze the images
          </h3>
          {file.error_message && (
            <p className="mt-1 text-body text-muted">{file.error_message}</p>
          )}
          <Button
            className="mt-4"
            variant="secondary"
            leadingIcon={<RefreshCw className="size-4" aria-hidden="true" />}
            onClick={onAnalyze}
          >
            Try again
          </Button>
        </Row>
      </div>
    );
  }

  // done
  return (
    <div className={shell('border-mint/30 bg-mint-wash')}>
      <Row mood="happy">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="font-display text-h3 font-bold text-ink">
            {file.embedded_image_count} image
            {file.embedded_image_count === 1 ? '' : 's'} analyzed
          </h3>
          {onJumpToImages && (
            <button
              type="button"
              onClick={onJumpToImages}
              className="inline-flex items-center gap-1 rounded-sm text-caption font-semibold text-mint-ink underline-offset-2 hover:underline"
            >
              Jump to images
              <ArrowDown className="size-3" aria-hidden="true" />
            </button>
          )}
        </div>
      </Row>
    </div>
  );
}

/** Shared orb + content row, so every state lines up identically. */
function Row({
  mood,
  children,
}: {
  mood: 'idle' | 'thinking' | 'happy' | 'reading' | 'concerned' | 'resting';
  children: React.ReactNode;
}) {
  return (
    <div className="flex gap-4">
      <Companion mood={mood} size="sm" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
