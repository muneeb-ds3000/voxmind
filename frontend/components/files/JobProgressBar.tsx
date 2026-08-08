'use client';

import { ProgressBar } from '@/components/ui/States';
import type { JobProgress, ProcessingStatus } from '@/types/api';

/** "0:07", "1:24" — elapsed time reads better than a countdown that can be wrong. */
function formatElapsed(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** "48s", "1m 32s" — a duration being reported, not a clock ticking. */
function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, '0')}s`;
}

const STATUS_LABEL: Partial<Record<ProcessingStatus, string>> = {
  EXTRACTING: 'Reading the document',
  PENDING_OCR: 'Reading the text in this image',
  SUMMARIZING: 'Working on the text',
  GENERATING_AUDIO: 'Generating audio',
};

/**
 * Progress for a running job.
 *
 * Two modes, and which one appears is the honest part:
 *
 * - **Determinate** when the backend reports real countable units (chunks of a
 *   long document, segments of audio). The percentage is measured, not timed.
 * - **Indeterminate** otherwise — a short document is one model call, and there
 *   is no second unit to count. A bar that creeps forward on a timer would stall
 *   visibly at 90%, which teaches users the number means nothing.
 *
 * Elapsed time is shown in both cases, and no ETA in either: generation time
 * varies enormously with tier and hardware (the same source measured 41s on Tier
 * A and 94s on Tier B), so any estimate would be wrong often enough to mislead.
 */
export function JobProgressBar({
  status,
  progress,
  className,
}: {
  status: ProcessingStatus;
  progress: JobProgress | null;
  className?: string;
}) {
  // Finished: report how long it took rather than dropping the number at the
  // exact moment it becomes interesting. The bar sits at 100% and stops moving.
  if (progress?.done) {
    return (
      <ProgressBar
        className={className}
        value={100}
        label={`${progress.stage} — done in ${formatDuration(progress.elapsed_seconds)}`}
      />
    );
  }

  const stage = progress?.stage ?? STATUS_LABEL[status] ?? 'Working';
  const elapsed = progress ? ` · ${formatElapsed(progress.elapsed_seconds)}` : '';

  // Only pass a value when the backend says it is meaningful.
  const value =
    progress && progress.determinate
      ? (progress.current / progress.total) * 100
      : undefined;

  const detail =
    progress && progress.determinate
      ? ` (${progress.current} of ${progress.total})`
      : '';

  return (
    <ProgressBar
      className={className}
      value={value}
      label={`${stage}${detail}${elapsed}`}
    />
  );
}
