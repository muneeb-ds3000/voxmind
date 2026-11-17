'use client';

/**
 * The five-step pipeline, shown on the landing and services pages (brief §5.1
 * §3, §5.3 §4). It IS the real pipeline (§8.6), and step 3 is drawn as optional
 * with a dashed ring — even the marketing page tells the truth about the
 * pipeline: image analysis doesn't always run.
 *
 * Supports two presentations:
 * - `grid`: clean 5-column responsive grid (used on /services and mobile fallback)
 * - `pinned`: GSAP ScrollTrigger pinned narrative stage on desktop (`lg+`),
 *   gracefully collapsing to the responsive grid on mobile or reduced motion.
 */

import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { AnimatePresence, motion } from 'motion/react';
import { FileUp, Headphones, ScanText, Sparkles, Wand2 } from 'lucide-react';
import { useRef, useState } from 'react';

import { Companion, type CompanionMood } from '@/components/companion/Companion';
import { type Tone } from '@/components/ui/Card';
import {
  SoundWave,
  SpotlightCard,
  StaggerGroup,
  StaggerItem,
  useMotionDisabled,
} from '@/components/ui/Motion';
import { cn } from '@/lib/utils/cn';

gsap.registerPlugin(ScrollTrigger, useGSAP);

interface PipelineStep {
  icon: typeof FileUp;
  tone: Tone;
  mood: CompanionMood;
  title: string;
  tag: string;
  line: string;
  artifactTitle: string;
  artifactMeta: string;
  artifactLines: readonly string[];
  optional?: boolean;
}

const STEPS: readonly PipelineStep[] = [
  {
    icon: FileUp,
    tone: 'blue',
    mood: 'idle',
    title: 'Upload',
    tag: '13 formats · 50 MB',
    line: 'Drop in a PDF, Word doc, slide deck, EPUB, or scanned image.',
    artifactTitle: 'Lecture_07_Consensus.pdf',
    artifactMeta: 'Verified magic header · 24 pages · 4 diagrams detected',
    artifactLines: [
      '✓ Format signature matched: application/pdf',
      '✓ Routed to local extraction queue (Tier A CUDA)',
      '✓ 0 bytes sent outside your machine',
    ],
  },
  {
    icon: ScanText,
    tone: 'blue',
    mood: 'reading',
    title: 'Read text',
    tag: 'Layout + RapidOCR',
    line: 'VoxMind extracts clean headings, lists, emphasis, and tables.',
    artifactTitle: 'Clean Hierarchical Markdown',
    artifactMeta: 'Layout preserved · Code blocks fenced · RapidOCR applied',
    artifactLines: [
      '## 7.2 Raft Leader Election & Safety',
      '| State | Term Rule | Heartbeat |',
      '```python  # fenced automatically for study summaries```',
    ],
  },
  {
    icon: Sparkles,
    tone: 'amber',
    mood: 'thinking',
    title: 'Analyze images',
    tag: 'Optional · Tier A/B',
    line: 'Describes diagrams and embedded pictures when your setup supports it.',
    artifactTitle: 'Figure 7.1 — State Machine Caption',
    artifactMeta: 'Optional Vision Pass · Local VLM',
    artifactLines: [
      '🖼️ Diagram: Follower → Candidate → Leader cycle with election timeout.',
      '🖼️ Callout labels preserved inline beside surrounding prose.',
    ],
    optional: true,
  },
  {
    icon: Wand2,
    tone: 'mint',
    mood: 'happy',
    title: 'Choose output',
    tag: '3 reading modes',
    line: 'Full text, a condensed summary, or a plain-language explanation.',
    artifactTitle: 'Tailored Study View + Non-Destructive Muting',
    artifactMeta: 'Full Text · Summary · Plain-Language Explain',
    artifactLines: [
      '• Summary: 24 pages distilled into 7 crisp revision points.',
      '• Code study: plain-English summary replaces raw syntax reading.',
      '• Mute control: strike through phrases for audio-only skipping.',
    ],
  },
  {
    icon: Headphones,
    tone: 'mint',
    mood: 'listening',
    title: 'Listen',
    tag: 'Neural TTS + DOCX',
    line: 'Play back with per-line mute control or download audio & Word files.',
    artifactTitle: 'Local Neural Narration Ready',
    artifactMeta: 'WAV Audio · Formatted DOCX · Persistent Bookmarks',
    artifactLines: [
      '🔊 "Section 7.2: Raft keeps distributed state consistent across nodes…"',
      '✓ Muted footer labels skipped automatically during playback',
      '✓ Ready to stream in AudioDock or export offline',
    ],
  },
];

export function HowItWorksStepper({
  variant = 'grid',
}: {
  variant?: 'grid' | 'pinned';
}) {
  if (variant === 'pinned') {
    return <PinnedPipelineStory />;
  }
  return <GridPipelineStepper />;
}

function GridPipelineStepper() {
  return (
    <StaggerGroup className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
      {STEPS.map((step, i) => (
        <StepCard key={step.title} step={step} index={i} />
      ))}
    </StaggerGroup>
  );
}

function StepCard({ step, index }: { step: PipelineStep; index: number }) {
  const Icon = step.icon;
  return (
    <StaggerItem className="h-full">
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
            0{index + 1}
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
}

function PinnedPipelineStory() {
  const sectionRef = useRef<HTMLDivElement>(null);
  const pinTargetRef = useRef<HTMLDivElement>(null);
  const progressLineRef = useRef<HTMLDivElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const disabled = useMotionDisabled();

  useGSAP(
    () => {
      if (disabled || !sectionRef.current || !pinTargetRef.current) return;

      const mm = gsap.matchMedia();
      mm.add('(min-width: 1024px)', () => {
        const trigger = ScrollTrigger.create({
          trigger: pinTargetRef.current,
          start: 'top 108px',
          end: '+=1500',
          pin: true,
          scrub: 0.4,
          anticipatePin: 1,
          onUpdate: (self) => {
            const p = self.progress;
            if (progressLineRef.current) {
              progressLineRef.current.style.transform = `scaleY(${Math.max(0.06, p)})`;
            }
            const nextIdx = Math.min(
              STEPS.length - 1,
              Math.floor(p * STEPS.length * 0.999),
            );
            setActiveIndex((prev) => (prev === nextIdx ? prev : nextIdx));
          },
        });

        return () => {
          trigger.kill();
        };
      });

      return () => mm.revert();
    },
    { scope: sectionRef, dependencies: [disabled] },
  );

  const current = STEPS[activeIndex] ?? STEPS[0];
  const CurrentIcon = current.icon;

  return (
    <div ref={sectionRef}>
      {/* Mobile / reduced-motion view */}
      <div className={cn(disabled ? 'block' : 'block lg:hidden')}>
        <GridPipelineStepper />
      </div>

      {/* Desktop pinned scroll-driven presentation */}
      {!disabled && (
        <div
          ref={pinTargetRef}
          className="hidden lg:grid lg:grid-cols-[0.95fr_1.05fr] lg:items-center lg:gap-10"
        >
          {/* Left rail: 5 pipeline chapters with live progress track */}
          <div className="relative pl-6">
            <div
              aria-hidden="true"
              className="absolute bottom-4 left-2 top-4 w-[2px] rounded-full bg-line"
            >
              <div
                ref={progressLineRef}
                className="h-full w-full origin-top rounded-full bg-gradient-to-b from-blue via-mint to-sunny transition-transform duration-75"
                style={{ transform: 'scaleY(0.1)' }}
              />
            </div>

            <div className="space-y-2.5">
              {STEPS.map((step, idx) => {
                const Icon = step.icon;
                const isActive = idx === activeIndex;
                const isPast = idx < activeIndex;
                return (
                  <button
                    key={step.title}
                    type="button"
                    onClick={() => setActiveIndex(idx)}
                    className={cn(
                      'group flex w-full items-start gap-3.5 rounded-lg border-[1.5px] p-3.5 text-left transition-all duration-200',
                      isActive
                        ? 'border-blue/50 bg-card shadow-card'
                        : 'border-transparent bg-transparent hover:border-line hover:bg-card/60',
                      step.optional && isActive && 'border-dashed border-blue/55',
                    )}
                  >
                    <span
                      className={cn(
                        'mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full border-[1.5px] transition-colors',
                        isActive
                          ? 'border-blue bg-blue text-white'
                          : isPast
                            ? 'border-mint/40 bg-mint-wash text-mint-ink'
                            : 'border-line bg-paper-alt text-muted',
                        step.optional && !isActive && 'border-dashed',
                      )}
                    >
                      <Icon className="size-4" aria-hidden="true" />
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-display text-h3 font-bold text-ink">
                          <span className="mr-2 font-mono text-caption text-muted tabular">
                            0{idx + 1}
                          </span>
                          {step.title}
                        </p>
                        <span
                          className={cn(
                            'rounded-full px-2 py-0.5 text-[11px] font-semibold',
                            step.optional
                              ? 'bg-blue-wash text-blue-ink'
                              : isActive
                                ? 'bg-mint-wash text-mint-ink'
                                : 'bg-paper-alt text-muted',
                          )}
                        >
                          {step.optional ? 'Optional' : step.tag}
                        </span>
                      </div>
                      <p
                        className={cn(
                          'mt-1 text-body transition-colors',
                          isActive ? 'text-muted' : 'text-muted/75 line-clamp-1',
                        )}
                      >
                        {step.line}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right stage: living artifact card morphing per scroll chapter */}
          <SpotlightCard
            tone={current.tone}
            interactive={false}
            className="min-h-[380px] rounded-xl bg-card p-8"
          >
            <div className="flex items-center justify-between gap-4 border-b-[1.5px] border-line pb-5">
              <div className="flex items-center gap-3">
                <Companion mood={current.mood} size="sm" />
                <div>
                  <p className="font-display text-caption font-bold uppercase tracking-wider text-blue-ink">
                    Stage 0{activeIndex + 1} of 0{STEPS.length}
                  </p>
                  <p className="font-display text-h3 font-bold text-ink">
                    {current.title}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 rounded-full border border-line bg-paper-alt px-3 py-1.5">
                <SoundWave
                  playing={current.mood === 'listening' || current.mood === 'happy'}
                  bars={6}
                  tone={current.tone === 'mint' ? 'mint' : 'blue'}
                />
                <span className="text-caption font-semibold text-ink tabular">
                  {current.optional ? 'Optional Pass' : 'Local Engine'}
                </span>
              </div>
            </div>

            <AnimatePresence mode="wait">
              <motion.div
                key={current.title}
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                className="mt-6"
              >
                <div className="flex items-center gap-2 text-caption font-semibold text-blue-ink">
                  <CurrentIcon className="size-4 shrink-0" aria-hidden="true" />
                  <span>{current.artifactMeta}</span>
                </div>
                <h3 className="mt-2 font-display text-h1 font-bold text-ink">
                  {current.artifactTitle}
                </h3>
                <p className="mt-2 text-body text-muted">{current.line}</p>

                <div className="mt-5 space-y-2 rounded-lg border-[1.5px] border-line bg-paper-alt p-4 font-body text-body text-ink">
                  {current.artifactLines.map((line) => (
                    <p key={line} className="leading-relaxed">
                      {line}
                    </p>
                  ))}
                </div>
              </motion.div>
            </AnimatePresence>

            <div className="mt-6 flex items-center justify-between text-caption text-muted">
              <span>Scroll to step through the pipeline · or click any chapter</span>
              <span className="font-semibold text-mint-ink">✦ Offline by default</span>
            </div>
          </SpotlightCard>
        </div>
      )}
    </div>
  );
}
