'use client';

/**
 * The five-step pipeline stepper (brief §8.8).
 *
 * The point of this component is that SKIPPED is visually distinct from DONE.
 * A user must be able to see at a glance that image analysis didn't happen —
 * collapsing the two into one "finished" look is precisely the dishonesty §8
 * exists to prevent.
 *
 * Step 3 draws with a dashed connector because it's genuinely optional.
 */

import { Check, Lock } from 'lucide-react';

import { cn } from '@/lib/utils/cn';
import {
  canEnrichWithImages,
  imagesUnavailableOnTier,
  includesImageContent,
  type FileDetail,
  type Tier,
} from '@/types/api';

type StepState = 'done' | 'current' | 'upcoming' | 'skipped' | 'unavailable';

const STEPS = ['Upload', 'Read text', 'Analyze images', 'Choose output', 'Listen'];

function resolveStates(
  file: FileDetail,
  tier: Tier | null,
  hasAudioForMode: boolean,
): StepState[] {
  const hasText = Boolean(file.extracted_text);
  const hasOutput = Boolean(file.summary || file.explanation);
  const running = file.status === 'EXTRACTING' || file.status === 'SUMMARIZING';

  // 1 — Upload is done the moment a record exists.
  const upload: StepState = 'done';

  // 2 — Read text.
  let readText: StepState = 'upcoming';
  if (hasText) readText = 'done';
  else if (file.status === 'EXTRACTING' || file.status === 'PENDING_OCR')
    readText = 'current';

  // 3 — Analyze images: the honest one.
  let images: StepState = 'upcoming';
  if (file.embedded_image_count === 0) {
    images = 'skipped'; // nothing to analyze — not an achievement
  } else if (imagesUnavailableOnTier(file, tier)) {
    images = 'unavailable';
  } else if (includesImageContent(file)) {
    images = 'done';
  } else if (running && hasText) {
    images = 'current';
  } else if (canEnrichWithImages(file, tier)) {
    images = 'skipped';
  }

  // 4 — Choose output.
  let output: StepState = 'upcoming';
  if (hasOutput) output = 'done';
  else if (file.status === 'SUMMARIZING') output = 'current';
  else if (hasText) output = 'current';

  // 5 — Listen, for the mode being viewed.
  //
  // `hasAudioForMode` rather than the document status, which is the whole point:
  // status is document-wide, so generating full-text audio set it to COMPLETED
  // and every mode's Listen step turned green — including a Summarize the user
  // had never generated. Audio is per mode now, so this asks about the mode on
  // screen. The status still drives the *running* state, since only one job
  // runs at a time.
  let listen: StepState = 'upcoming';
  if (hasAudioForMode) listen = 'done';
  else if (file.status === 'GENERATING_AUDIO') listen = 'current';

  return [upload, readText, images, output, listen];
}

export function PipelineStepper({
  file,
  tier,
  hasAudioForMode = false,
}: {
  file: FileDetail;
  tier: Tier | null;
  /** Whether the mode currently on screen already has audio. */
  hasAudioForMode?: boolean;
}) {
  const states = resolveStates(file, tier, hasAudioForMode);

  return (
    <ol className="flex items-start gap-1 overflow-x-auto pb-1" aria-label="Progress">
      {STEPS.map((label, index) => {
        const state = states[index];
        return (
          <li key={label} className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
            <div className="flex w-full items-center">
              {/* Connector before the marker, with invisible spacer on step 0 for centered alignment. */}
              {index > 0 ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-px flex-1',
                    // Dashed into step 3: optional, and drawn as such.
                    index === 2 ? 'border-t border-dashed border-line' : 'bg-line',
                  )}
                />
              ) : (
                <span aria-hidden="true" className="h-px flex-1 invisible" />
              )}
              <Marker state={state} />
              {/* Connector after the marker, with invisible spacer on last step for centered alignment. */}
              {index < STEPS.length - 1 ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-px flex-1',
                    index === 2 ? 'border-t border-dashed border-line' : 'bg-line',
                  )}
                />
              ) : (
                <span aria-hidden="true" className="h-px flex-1 invisible" />
              )}
            </div>
            <span
              className={cn(
                'text-center text-caption',
                state === 'current' && 'font-semibold text-ink',
                state === 'done' && 'text-mint-ink',
                (state === 'skipped' || state === 'unavailable') && 'text-muted',
                state === 'upcoming' && 'text-muted',
              )}
            >
              {label}
              {state === 'skipped' && <span className="block">Skipped</span>}
              {state === 'unavailable' && <span className="block">Not on this tier</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Marker({ state }: { state: StepState }) {
  const base =
    'flex size-7 shrink-0 items-center justify-center rounded-full text-caption font-bold';

  if (state === 'done') {
    return (
      <span className={cn(base, 'bg-mint text-white')}>
        <Check className="size-3.5" aria-hidden="true" />
      </span>
    );
  }
  if (state === 'current') {
    return <span className={cn(base, 'bg-sunny text-ink')} aria-current="step" />;
  }
  if (state === 'unavailable') {
    return (
      <span className={cn(base, 'bg-line text-muted')} title="Not available on Tier C">
        <Lock className="size-3" aria-hidden="true" />
      </span>
    );
  }
  if (state === 'skipped') {
    // Dashed ring — deliberately NOT the same as a filled done marker.
    return (
      <span
        className={cn(base, 'border border-dashed border-muted bg-transparent')}
      />
    );
  }
  return <span className={cn(base, 'border-[1.5px] border-line bg-card')} />;
}
