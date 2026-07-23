/**
 * Card, Chip, and Badge (brief §11).
 *
 * The Companion look comes from VISIBLE SOFT BORDERS, not heavy shadows —
 * 1.5px --line and exactly one shadow. A second, stronger shadow exists but is
 * reserved for modals and the audio dock; nothing else may use it.
 */

import { cn } from '@/lib/utils/cn';

export function Card({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'rounded-lg border-[1.5px] border-line bg-card shadow-card',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

/**
 * Accent tones. Each maps to a fixed meaning (§2.1) and each pairs a wash
 * background with its ACCESSIBLE ink variant — never the raw accent, which
 * fails contrast at text sizes.
 */
export type Tone = 'neutral' | 'blue' | 'mint' | 'amber' | 'coral';

const TONE_STYLES: Record<Tone, string> = {
  neutral: 'bg-paper-alt text-muted border-line',
  blue: 'bg-blue-wash text-blue-ink border-blue/25',
  mint: 'bg-mint-wash text-mint-ink border-mint/30',
  // --sunny fails contrast at ANY text size, so amber text is --amber-ink.
  amber: 'bg-sunny-wash text-amber-ink border-sunny/45',
  coral: 'bg-coral-wash text-coral-ink border-coral/30',
};

export function Chip({
  tone = 'neutral',
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1',
        'text-caption font-semibold',
        TONE_STYLES[tone],
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}

/** A small solid marker — counts, tier letters, notification dots. */
export function Badge({
  tone = 'blue',
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  const solid: Record<Tone, string> = {
    neutral: 'bg-muted text-white',
    blue: 'bg-blue text-white',
    mint: 'bg-mint text-white',
    // Text on --sunny must be --ink, never white (§2.2).
    amber: 'bg-sunny text-ink',
    coral: 'bg-coral text-white',
  };

  return (
    <span
      className={cn(
        'inline-flex min-w-5 items-center justify-center rounded-full px-1.5',
        'font-display text-caption font-bold tabular',
        solid[tone],
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}
