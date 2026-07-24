'use client';

/**
 * The five-step pipeline, shown on the landing and services pages (brief §5.1
 * §3, §5.3 §4). It IS the real pipeline (§8.6), and step 3 is drawn as optional
 * with a dashed ring — even the marketing page tells the truth about the
 * pipeline: image analysis doesn't always run.
 */

import { FileUp, Headphones, ScanText, Sparkles, Wand2 } from 'lucide-react';

import { cn } from '@/lib/utils/cn';

const STEPS = [
  { icon: FileUp, title: 'Upload', line: 'Drop in a document or an image.' },
  { icon: ScanText, title: 'Read text', line: 'VoxMind pulls out the words.' },
  {
    icon: Sparkles,
    title: 'Analyze images',
    line: 'Describes pictures inside — when your setup supports it.',
    optional: true,
  },
  { icon: Wand2, title: 'Choose output', line: 'Full text, a summary, or a plain-language explanation.' },
  { icon: Headphones, title: 'Listen', line: 'Play it back or download the audio.' },
];

export function HowItWorksStepper() {
  return (
    <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
      {STEPS.map((step, i) => {
        const Icon = step.icon;
        return (
          <li key={step.title} className="relative">
            <div
              className={cn(
                'flex size-12 items-center justify-center rounded-full border-[1.5px]',
                step.optional
                  ? 'border-dashed border-blue/40 bg-blue-wash text-blue-ink'
                  : 'border-line bg-card text-blue-ink',
              )}
            >
              <Icon className="size-5" aria-hidden="true" />
            </div>
            <p className="mt-3 flex items-center gap-2 font-display text-h3 font-bold text-ink">
              <span className="text-caption text-muted tabular">{i + 1}</span>
              {step.title}
            </p>
            {step.optional && (
              <span className="mt-1 inline-block rounded-full bg-blue-wash px-2 py-0.5 text-caption font-semibold text-blue-ink">
                Optional
              </span>
            )}
            <p className="mt-1 text-body text-muted">{step.line}</p>
          </li>
        );
      })}
    </ol>
  );
}
