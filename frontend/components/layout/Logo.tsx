'use client';

import { useId } from 'react';

import { cn } from '@/lib/utils/cn';

/**
 * The VoxMind mark: an audio waveform whose bars also read as lines of text.
 *
 * That double reading is the point — it is what the product does to a document,
 * in one shape. Rounded caps and a vertical gradient keep it friendly rather than
 * clinical, matching the "reading buddy" voice.
 *
 * Colour comes from the brand tokens (`--blue` to `--mint`) rather than the
 * reference artwork's orange/magenta, so it belongs to this interface and follows
 * the theme. `tone="mono"` renders in `currentColor` instead — needed anywhere a
 * gradient cannot go: a one-colour print, a system tray, a favicon fallback.
 *
 * `bars` trades detail for legibility. The full 13-bar mark is right at sidebar
 * size and turns to mush at 16px, so small placements use the 5-bar variant: the
 * silhouette survives, which is all a favicon needs.
 */

// Bar heights as a fraction of the viewBox, peaking at the centre. Kept as data
// so the compact variant is a slice of the same curve rather than a second
// drawing that could drift out of sync.
const FULL_BARS = [0.16, 0.26, 0.38, 0.54, 0.72, 0.88, 1, 0.86, 0.66, 0.5, 0.34, 0.22, 0.14];
const COMPACT_BARS = [0.38, 0.72, 1, 0.66, 0.34];

export function LogoMark({
  className,
  bars = 'full',
  tone = 'brand',
}: {
  className?: string;
  bars?: 'full' | 'compact';
  tone?: 'brand' | 'mono';
}) {
  // Unique per instance: duplicate gradient ids on one page make every copy
  // resolve to whichever rendered first.
  const gradientId = useId();
  const heights = bars === 'full' ? FULL_BARS : COMPACT_BARS;

  const barWidth = 6;
  const gap = 4;
  const pitch = barWidth + gap;
  const dotRadius = 3;
  const dotGap = 9;

  const height = 64;
  const midY = height / 2;
  const maxBar = 58;

  const firstBarX = dotRadius * 2 + dotGap;
  const barsWidth = heights.length * pitch - gap;
  const lastBarEnd = firstBarX + barsWidth;
  const width = lastBarEnd + dotGap + dotRadius * 2;

  const fill = tone === 'mono' ? 'currentColor' : `url(#${gradientId})`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className={cn('block', className)}
      role="img"
      aria-label="VoxMind"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      {tone === 'brand' && (
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--mint)" />
            <stop offset="100%" stopColor="var(--blue)" />
          </linearGradient>
        </defs>
      )}

      {/* The end dots close the waveform so it reads as a clip with a start and
          an end, not an arbitrary slice. */}
      <circle cx={dotRadius} cy={midY} r={dotRadius} fill={fill} />

      {heights.map((factor, index) => {
        const barHeight = Math.round(maxBar * factor);
        return (
          <rect
            key={index}
            x={firstBarX + index * pitch}
            y={midY - barHeight / 2}
            width={barWidth}
            height={barHeight}
            rx={barWidth / 2}
            fill={fill}
          />
        );
      })}

      <circle cx={width - dotRadius} cy={midY} r={dotRadius} fill={fill} />
    </svg>
  );
}

/** The mark plus the wordmark, for the sidebar and the public header. */
export function Logo({
  className,
  markClassName,
  bars = 'full',
  tone = 'brand',
}: {
  className?: string;
  markClassName?: string;
  bars?: 'full' | 'compact';
  tone?: 'brand' | 'mono';
}) {
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <LogoMark bars={bars} tone={tone} className={cn('h-6 w-auto', markClassName)} />
      <span className="font-display text-h3 font-bold tracking-tight text-ink">
        VoxMind
      </span>
    </span>
  );
}
