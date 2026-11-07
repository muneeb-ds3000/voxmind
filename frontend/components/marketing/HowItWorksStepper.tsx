'use client';

/**
 * The five-step pipeline, shown on the landing and services pages (brief §5.1
 * §3, §5.3 §4). It IS the real pipeline (§8.6), and step 3 is drawn as optional
 * with a dashed ring — even the marketing page tells the truth about the
 * pipeline: image analysis doesn't always run.
 */

import { FileUp, Headphones, ScanText, Sparkles, Wand2 } from 'lucide-react';

import { SpotlightCard, StaggerGroup, StaggerItem } from '@/components/ui/Motion';
import { cn } from '@/lib/utils/cn';

const STEPS = [
  {
    icon: FileUp,
    tone: 'blue' as const,
    title: 'Upload',
    tag: '13 formats · 50 MB',
    line: 'Drop in a PDF, Word doc, slide deck, EPUB, or scanned image.',
  },
  {
    icon: ScanText,
    tone: 'blue' as const,
    title: 'Read text',
    tag: 'Layout + RapidOCR',
    line: 'VoxMind extracts clean headings, lists, emphasis, and tables.',
  },
  {
    icon: Sparkles,
    tone: 'amber' as const,
    title: 'Analyze images',
    tag: 'Optional · Tier A/B',
    line: 'Describes diagrams and embedded pictures when your setup supports it.',
    optional: true,
  },
  {
    icon: Wand2,
    tone: 'mint' as const,
    title: 'Choose output',
    tag: '3 reading modes',
    line: 'Full text, a condensed summary, or a plain-language explanation.',
  },
  {
    icon: Headphones,
    tone: 'mint' as const,
    title: 'Listen',
    tag: 'Neural TTS + DOCX',
    line: 'Play back with per-line mute control or download audio & Word files.',
  },
];

export function HowItWorksStepper() {
  return (
    <StaggerGroup className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
      {STEPS.map((step, i) => {
        const Icon = step.icon;
        return (
          <StaggerItem key={step.title} className="h-full">
            <SpotlightCard
              tone={step.tone}
              className={cn(
                'h-full p-5',
                step.optional && 'border-dashed border-blue/40 bg-paper-alt/70',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div
                  className={cn(
                    'flex size-11 items-center justify-center rounded-full border-[1.5px]',
                    step.optional
                      ? 'border-dashed border-blue/40 bg-blue-wash text-blue-ink'
                      : 'border-line bg-paper-alt text-blue-ink',
                  )}
                >
                  <Icon className="size-5" aria-hidden="true" />
                </div>
                <span className="rounded-full bg-paper-alt px-2.5 py-0.5 font-display text-caption font-bold text-muted tabular">
                  0{i + 1}
                </span>
              </div>

              <p className="mt-4 font-display text-h3 font-bold text-ink">
                {step.title}
              </p>

              <span
                className={cn(
                  'mt-1.5 inline-block rounded-full px-2.5 py-0.5 text-caption font-semibold',
                  step.optional
                    ? 'bg-blue-wash text-blue-ink'
                    : 'bg-mint-wash text-mint-ink',
                )}
              >
                {step.optional ? 'Optional' : step.tag}
              </span>

              <p className="mt-2 text-body text-muted">{step.line}</p>
            </SpotlightCard>
          </StaggerItem>
        );
      })}
    </StaggerGroup>
  );
}
