/**
 * Empty, error, and loading states (brief §11).
 *
 * "Every stateful component must define all five: loading, empty, error,
 * success, and disabled. A component without an error state is unfinished."
 * These are the shared shells so no screen invents its own.
 *
 * Empty states are INVITATIONS, not apologies — "Nothing here yet" followed by
 * what to do about it, never "You have no files."
 */

import { Companion, type CompanionMood } from '@/components/companion/Companion';
import { cn } from '@/lib/utils/cn';

export function EmptyState({
  title,
  description,
  action,
  mood = 'resting',
  className,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
  mood?: CompanionMood;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-4 px-6 py-16 text-center',
        className,
      )}
    >
      <Companion mood={mood} size="md" />
      <div className="space-y-1.5">
        <h3 className="font-display text-h3 font-bold text-ink">{title}</h3>
        {description && (
          <p className="mx-auto max-w-[46ch] text-body text-muted">{description}</p>
        )}
      </div>
      {action}
    </div>
  );
}

export function ErrorState({
  title = 'Something went wrong',
  description,
  action,
  className,
}: {
  title?: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      // Assertive: an error the user is looking at needs to interrupt, unlike a
      // progress update which can wait its turn (§14).
      role="alert"
      aria-live="assertive"
      className={cn(
        'flex flex-col items-center justify-center gap-4 px-6 py-16 text-center',
        className,
      )}
    >
      <Companion mood="concerned" size="md" />
      <div className="space-y-1.5">
        <h3 className="font-display text-h3 font-bold text-ink">{title}</h3>
        {description && (
          <p className="mx-auto max-w-[46ch] text-body text-muted">{description}</p>
        )}
      </div>
      {action}
    </div>
  );
}

/**
 * Skeleton placeholder. Shapes must match the final layout so nothing shifts
 * when content lands (§14) — a skeleton that changes size on load is worse
 * than no skeleton.
 */
export function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn('animate-pulse rounded-md bg-line/60', className)}
      {...props}
    />
  );
}

/**
 * Indeterminate progress.
 *
 * Indeterminate is the DEFAULT and usually the only honest option: the backend
 * reports no numeric progress for processing jobs (verified — /status returns
 * status and error only), so a percentage would be invented. Pass `value` only
 * where a real number exists, which today means upload byte progress alone.
 */
export function ProgressBar({
  value,
  label,
  className,
}: {
  value?: number;
  label?: string;
  className?: string;
}) {
  const determinate = typeof value === 'number';

  return (
    <div className={cn('w-full', className)}>
      {label && (
        <p className="mb-1.5 text-caption font-medium text-muted" aria-live="polite">
          {label}
        </p>
      )}
      <div
        role="progressbar"
        aria-valuenow={determinate ? Math.round(value) : undefined}
        aria-valuemin={determinate ? 0 : undefined}
        aria-valuemax={determinate ? 100 : undefined}
        aria-label={label ?? 'Progress'}
        className="h-2 w-full overflow-hidden rounded-full bg-line/70"
      >
        {determinate ? (
          <div
            className="h-full rounded-full bg-sunny transition-[width] duration-300 ease-[var(--ease-out)]"
            style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
          />
        ) : (
          <div className="h-full w-2/5 animate-[indeterminate_1.4s_ease-in-out_infinite] rounded-full bg-sunny" />
        )}
      </div>
    </div>
  );
}
