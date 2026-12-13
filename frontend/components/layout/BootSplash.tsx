'use client';

/**
 * Full-viewport desktop boot splash shown briefly during initial session
 * hydration and local engine warm-up inside `/app`.
 */

import { Companion } from '@/components/companion/Companion';
import { PaperInkBackdrop } from '@/components/visuals/PaperInkBackdrop';

const SERVICE_BADGES = [
  { label: 'Database Ready', tone: 'bg-mint' },
  { label: 'Local AI Engine', tone: 'bg-blue' },
  { label: 'Neural TTS', tone: 'bg-sunny' },
] as const;

export function BootSplash() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="relative flex min-h-[calc(100dvh-var(--desktop-tb-h,0px))] flex-col items-center justify-center overflow-hidden bg-paper px-6 text-center"
    >
      <PaperInkBackdrop />

      <div className="relative flex flex-col items-center">
        <Companion mood="thinking" size="lg" />

        <h1 className="mt-5 font-display text-h1 font-extrabold tracking-tight text-ink">
          VoxMind
        </h1>
        <p className="mt-1 text-body text-muted">
          Starting local workspace &amp; multimodal services…
        </p>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
          {SERVICE_BADGES.map((badge) => (
            <span
              key={badge.label}
              className="inline-flex items-center gap-2 rounded-full border border-line bg-card/90 px-3 py-1 text-caption font-semibold text-ink shadow-xs"
            >
              <span
                aria-hidden="true"
                className={`size-2 rounded-full ${badge.tone}`}
              />
              {badge.label}
            </span>
          ))}
        </div>
      </div>

      <span className="sr-only">Loading VoxMind workspace</span>
    </div>
  );
}
