'use client';

/**
 * Initials avatar (brief §4.3, Decision 5).
 *
 * Generated from the name and user id — zero backend work, zero storage, fully
 * offline. Custom uploads are a stretch item (§12.3) precisely because they
 * would add an authenticated file-serving path for very little gain.
 *
 * The background is chosen by hashing the user id across the four accents, so
 * it is stable for a person but varied across a shared machine. Text colour
 * follows §2.2: --ink on sunny, white on the rest.
 */

import { cn } from '@/lib/utils/cn';

const PALETTE = [
  { bg: 'bg-blue', text: 'text-white' },
  { bg: 'bg-mint', text: 'text-white' },
  // Never white on sunny — it fails contrast at every size.
  { bg: 'bg-sunny', text: 'text-ink' },
  { bg: 'bg-coral', text: 'text-white' },
] as const;

const SIZES = {
  sm: 'size-8 text-caption',
  md: 'size-9 text-label',
  lg: 'size-12 text-h3',
} as const;

export function Avatar({
  name,
  userId,
  size = 'md',
  className,
}: {
  name: string;
  userId: number;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const initial = name.trim().charAt(0).toUpperCase() || '?';
  const tone = PALETTE[Math.abs(userId) % PALETTE.length];

  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full font-display font-bold',
        tone.bg,
        tone.text,
        SIZES[size],
        className,
      )}
    >
      {initial}
    </span>
  );
}
