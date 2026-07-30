'use client';

/**
 * Avatar — a custom picture when one is set, otherwise generated initials.
 *
 * Initials remain the default and the fallback: they need no storage, no
 * network, and work for every account without the user doing anything. A custom
 * picture (§5.12) is served from an authenticated endpoint, so callers fetch it
 * as an object URL and pass it in via `src` — this component never fetches.
 *
 * No remote lookup (Gravatar and the like) is used: hashing a user's email to a
 * third party on every render would be a second, recurring exception to the
 * offline principle beyond the documented OTP one.
 *
 * The initials background is chosen by hashing the user id across the four
 * accents, so it is stable for a person but varied across a shared machine. Text
 * colour follows §2.2: --ink on sunny, white on the rest.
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
  src,
  className,
}: {
  name: string;
  userId: number;
  size?: keyof typeof SIZES;
  /** Object URL of a custom picture. Omit (or pass null) for initials. */
  src?: string | null;
  className?: string;
}) {
  const initial = name.trim().charAt(0).toUpperCase() || '?';
  const tone = PALETTE[Math.abs(userId) % PALETTE.length];
  const shape = cn('inline-block shrink-0 rounded-full', SIZES[size], className);

  if (src) {
    // A plain <img>, not next/image: the source is a blob: URL created from an
    // authenticated fetch, so there is nothing for the optimizer to fetch or
    // cache, and routing it through the loader would only break it.
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt=""
        aria-hidden="true"
        className={cn(shape, 'object-cover')}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        shape,
        'inline-flex items-center justify-center font-display font-bold',
        tone.bg,
        tone.text,
      )}
    >
      {initial}
    </span>
  );
}
