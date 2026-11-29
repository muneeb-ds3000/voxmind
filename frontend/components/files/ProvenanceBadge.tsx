'use client';

/**
 * The honesty mechanism (brief §8.6).
 *
 * Appears on Summarize, Explain, and the audio dock whenever an output was
 * derived from `extracted_text`. Its whole job is preventing a quiet lie: a
 * summary that silently omitted half a document is exactly the failure §8
 * exists to stop.
 *
 * `StaleWarning` is separate because it answers a different question — not
 * "what went into this?" but "is this still current?".
 */

import { Headphones, RefreshCw, X } from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Card';
import { parseExtractedText } from '@/lib/utils/parseExtractedText';
import {
  canEnrichWithImages,
  imagesUnavailableOnTier,
  includesImageContent,
  type FileDetail,
  type StaleReason,
  type Tier,
} from '@/types/api';

export function ProvenanceBadge({
  file,
  tier,
  onAnalyze,
  imagePromptVisible = false,
  isAnalyzing = false,
}: {
  file: FileDetail;
  tier: Tier | null;
  onAnalyze?: () => void;
  /** Suppress badge while the image selection prompt or active job banner is visible. */
  imagePromptVisible?: boolean;
  isAnalyzing?: boolean;
}) {
  // No images, or prompt/running banner is already on screen: render nothing.
  if (file.embedded_image_count === 0 || imagePromptVisible || isAnalyzing) {
    return null;
  }

  if (includesImageContent(file)) {
    if (file.category === 'DOCUMENT' && (tier === 'A' || tier === 'B')) {
      const analyzedCount = parseExtractedText(file.extracted_text).images.length;
      const total = file.embedded_image_count;
      const label =
        analyzedCount > 0 && analyzedCount < total
          ? `${analyzedCount} of ${total} images analyzed`
          : `${total} image${total === 1 ? '' : 's'} analyzed`;
      return (
        <div className="flex flex-wrap items-center gap-2">
          <Chip tone="mint">🟢 {label}</Chip>
          {onAnalyze && (
            <button
              type="button"
              onClick={onAnalyze}
              className="rounded-sm text-caption font-semibold text-blue-ink underline-offset-2 hover:underline"
            >
              Analyze images and redo
            </button>
          )}
        </div>
      );
    }
    return null;
  }

  if (imagesUnavailableOnTier(file, tier)) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone="neutral">
          ⚪ Text only — image analysis isn&rsquo;t available on this tier
        </Chip>
        <Link
          href="/app/system"
          className="rounded-sm text-caption font-semibold text-blue-ink underline-offset-2 hover:underline"
        >
          Why?
        </Link>
      </div>
    );
  }

  if (canEnrichWithImages(file, tier)) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone="amber">
          🟡 Text only — {file.embedded_image_count} image
          {file.embedded_image_count === 1 ? '' : 's'} not included
        </Chip>
        {onAnalyze && (
          <button
            type="button"
            onClick={onAnalyze}
            className="rounded-sm text-caption font-semibold text-blue-ink underline-offset-2 hover:underline"
          >
            Analyze images and redo
          </button>
        )}
      </div>
    );
  }

  return null;
}

/**
 * Stale-output warning (brief §8.6, Decision 7).
 *
 * The image pass REWRITES `extracted_text`, so an output generated before it
 * describes a document the reader is no longer looking at. This became exactly
 * checkable once the backend gained per-event timestamps — before that it could
 * only have been guessed at, and a guess here is worse than nothing.
 *
 * Never auto-regenerates: that costs real local compute and would discard work
 * the user may still want.
 */
export function StaleWarning({
  kind,
  reason = 'image_pass',
  onRegenerate,
  onDismiss,
  regenerating,
}: {
  kind: 'summary' | 'explanation';
  reason?: StaleReason;
  onRegenerate: () => void;
  onDismiss?: () => void;
  regenerating: boolean;
}) {
  const noun = kind === 'summary' ? 'summary' : 'explanation';
  const message =
    reason === 'source_edited'
      ? `You edited the full text after this ${noun} was generated. Regenerate to reflect your edits.`
      : `Your ${noun} was made before the images were analyzed. It doesn’t include what’s in them.`;

  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 rounded-md border-[1.5px] border-sunny/45 bg-sunny-wash px-4 py-3"
    >
      <p className="flex-1 text-caption font-medium text-amber-ink">
        <span aria-hidden="true">🟡 </span>
        {message}
      </p>
      <div className="flex items-center gap-1.5">
        <Button
          size="sm"
          variant="secondary"
          loading={regenerating}
          leadingIcon={<RefreshCw className="size-3.5" aria-hidden="true" />}
          onClick={onRegenerate}
        >
          Regenerate {noun}
        </Button>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={`Dismiss ${noun} outdated notice`}
            title="Dismiss"
            className="inline-flex size-7 items-center justify-center rounded-md text-amber-ink/70 transition-colors hover:bg-amber-ink/10 hover:text-amber-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

export function AudioStaleWarning({
  onRegenerate,
  onDismiss,
  regenerating,
}: {
  onRegenerate: () => void;
  onDismiss?: () => void;
  regenerating: boolean;
}) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 rounded-md border-[1.5px] border-sunny/45 bg-sunny-wash px-4 py-2.5"
    >
      <p className="flex flex-1 items-center gap-2 text-caption font-medium text-amber-ink">
        <Headphones className="size-4 shrink-0" aria-hidden="true" />
        <span>
          Text in this view was edited after its audio was generated. Regenerate narration so listening stays in sync.
        </span>
      </p>
      <div className="flex items-center gap-1.5">
        <Button
          size="sm"
          variant="secondary"
          loading={regenerating}
          leadingIcon={<RefreshCw className="size-3.5" aria-hidden="true" />}
          onClick={onRegenerate}
        >
          Regenerate audio
        </Button>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss audio out-of-sync notice"
            title="Dismiss"
            className="inline-flex size-7 items-center justify-center rounded-md text-amber-ink/70 transition-colors hover:bg-amber-ink/10 hover:text-amber-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
