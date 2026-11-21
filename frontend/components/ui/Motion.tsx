'use client';

/**
 * Shared kinetic motion & interactive visual primitives.
 *
 * Built on `motion/react` (Framer Motion v12) and the Companion design tokens.
 * Every primitive respects both the OS `prefers-reduced-motion` setting and
 * VoxMind's in-app `reduceMotion` preference.
 */

import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  BookOpen,
  FileUp,
  Headphones,
  ScanText,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Companion } from '@/components/companion/Companion';
import { Chip, type Tone } from '@/components/ui/Card';
import { usePrefs } from '@/lib/stores/prefs';
import { cn } from '@/lib/utils/cn';

/** Combined reduced-motion check (OS media query OR in-app preference). */
export function useMotionDisabled(): boolean {
  const osReduced = useReducedMotion();
  const { reduceMotion } = usePrefs();
  return Boolean(osReduced || reduceMotion === 'reduced');
}

/* ==========================================================================
   1. Scroll / Entrance Reveal (`FadeInView`)
   ========================================================================== */

export function FadeInView({
  children,
  className,
  delay = 0,
  y = 20,
  once = true,
}: {
  children: React.ReactNode;
  className?: string;
  delay?: number;
  y?: number;
  once?: boolean;
}) {
  const disabled = useMotionDisabled();

  if (disabled) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once, amount: 'some' }}
      transition={{
        duration: 0.48,
        delay,
        ease: [0.22, 1, 0.36, 1],
      }}
    >
      {children}
    </motion.div>
  );
}

/* ==========================================================================
   2. Staggered Cascade Container & Item (`StaggerGroup` / `StaggerItem`)
   ========================================================================== */

export function StaggerGroup({
  children,
  className,
  stagger = 0.065,
  scrollReveal = true,
}: {
  children: React.ReactNode;
  className?: string;
  stagger?: number;
  scrollReveal?: boolean;
}) {
  const disabled = useMotionDisabled();

  if (disabled) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      className={className}
      initial="hidden"
      {...(scrollReveal
        ? { whileInView: 'visible', viewport: { once: true, amount: 'some' } }
        : { animate: 'visible' })}
      variants={{
        hidden: {},
        visible: {
          transition: {
            staggerChildren: stagger,
          },
        },
      }}
    >
      {children}
    </motion.div>
  );
}

export function StaggerItem({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const disabled = useMotionDisabled();

  if (disabled) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      className={className}
      variants={{
        hidden: { opacity: 0, y: 18, scale: 0.985 },
        visible: {
          opacity: 1,
          y: 0,
          scale: 1,
          transition: {
            duration: 0.42,
            ease: [0.22, 1, 0.36, 1],
          },
        },
      }}
    >
      {children}
    </motion.div>
  );
}

/* ==========================================================================
   3. Cursor-Tracking Spotlight Card (`SpotlightCard`)
   ========================================================================== */

const SPOTLIGHT_COLOR: Record<Tone, string> = {
  blue: 'rgba(77, 150, 255, 0.13)',
  mint: 'rgba(99, 200, 155, 0.14)',
  amber: 'rgba(255, 210, 63, 0.16)',
  coral: 'rgba(255, 107, 107, 0.12)',
  neutral: 'rgba(77, 150, 255, 0.09)',
};

export function SpotlightCard({
  children,
  className,
  tone = 'blue',
  interactive = true,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  tone?: Tone;
  interactive?: boolean;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const glowRef = useRef<HTMLDivElement>(null);
  const targetRef = useRef({ x: 0, y: 0 });
  const currentRef = useRef({ x: 0, y: 0 });
  const activeRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const disabled = useMotionDisabled();

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const scheduleTick = () => {
    if (rafRef.current !== null || typeof window === 'undefined') return;
    const tick = () => {
      rafRef.current = null;
      const glow = glowRef.current;
      if (!glow) return;

      const dx = targetRef.current.x - currentRef.current.x;
      const dy = targetRef.current.y - currentRef.current.y;
      currentRef.current.x += dx * 0.22;
      currentRef.current.y += dy * 0.22;

      glow.style.background = `radial-gradient(360px circle at ${currentRef.current.x.toFixed(1)}px ${currentRef.current.y.toFixed(1)}px, ${SPOTLIGHT_COLOR[tone]}, transparent 70%)`;
      glow.style.opacity = activeRef.current ? '1' : '0';

      if (activeRef.current || Math.hypot(dx, dy) > 0.5) {
        rafRef.current = window.requestAnimationFrame(tick);
      }
    };
    rafRef.current = window.requestAnimationFrame(tick);
  };

  return (
    <div
      ref={cardRef}
      onMouseEnter={(e) => {
        if (disabled || !cardRef.current) return;
        const rect = cardRef.current.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        targetRef.current = { x, y };
        currentRef.current = { x, y };
        activeRef.current = true;
        scheduleTick();
      }}
      onMouseMove={(e) => {
        if (disabled || !cardRef.current) return;
        const rect = cardRef.current.getBoundingClientRect();
        targetRef.current = {
          x: e.clientX - rect.left,
          y: e.clientY - rect.top,
        };
        activeRef.current = true;
        scheduleTick();
      }}
      onMouseLeave={() => {
        activeRef.current = false;
        if (glowRef.current) {
          glowRef.current.style.opacity = '0';
        }
      }}
      className={cn(
        'group relative overflow-hidden rounded-lg border-[1.5px] border-line bg-card shadow-card',
        interactive &&
          'transition-all duration-[240ms] ease-[var(--ease-out)] hover:-translate-y-1 hover:border-blue/45',
        className,
      )}
      {...props}
    >
      {!disabled && (
        <div
          ref={glowRef}
          aria-hidden="true"
          className="pointer-events-none absolute -inset-px opacity-0 transition-opacity duration-300"
        />
      )}
      <div className="relative">{children}</div>
    </div>
  );
}

/* ==========================================================================
   4. Reactive Audio Equalizer / Waveform (`SoundWave`)
   ========================================================================== */

const BAR_HEIGHTS = [0.38, 0.72, 0.52, 0.95, 0.64, 0.86, 0.44, 0.78, 0.56];

export function SoundWave({
  playing = true,
  bars = 7,
  tone = 'blue',
  className,
}: {
  playing?: boolean;
  bars?: number;
  tone?: 'blue' | 'mint' | 'amber';
  className?: string;
}) {
  const disabled = useMotionDisabled();
  const active = playing && !disabled;

  const color =
    tone === 'mint'
      ? 'bg-mint'
      : tone === 'amber'
        ? 'bg-sunny'
        : 'bg-blue';

  return (
    <div
      aria-hidden="true"
      className={cn('inline-flex h-5 items-end gap-[3px]', className)}
    >
      {Array.from({ length: bars }).map((_, idx) => {
        const peak = BAR_HEIGHTS[idx % BAR_HEIGHTS.length] ?? 0.6;
        return (
          <motion.span
            key={idx}
            className={cn('w-[3px] rounded-full', color)}
            initial={{ height: `${Math.round(peak * 45)}%` }}
            animate={
              active
                ? {
                    height: [
                      `${Math.round(peak * 35)}%`,
                      `${Math.round(peak * 100)}%`,
                      `${Math.round(peak * 50)}%`,
                      `${Math.round(peak * 90)}%`,
                      `${Math.round(peak * 35)}%`,
                    ],
                  }
                : { height: `${Math.round(peak * 42)}%` }
            }
            transition={
              active
                ? {
                    duration: 1.05 + (idx % 3) * 0.16,
                    repeat: Infinity,
                    ease: 'easeInOut',
                    delay: idx * 0.08,
                  }
                : { duration: 0.25 }
            }
          />
        );
      })}
    </div>
  );
}

/* ==========================================================================
   5. Interactive Live Pipeline Stage Preview (`LivePipelineShowcase`)
   ========================================================================== */

const SHOWCASE_STAGES = [
  {
    id: 'upload',
    step: '01',
    label: 'Drop & Detect',
    mood: 'idle' as const,
    icon: FileUp,
    tone: 'blue' as Tone,
    file: 'Systems_Architecture_Ch4.pdf · 18 pages · 3 diagrams',
    headline: 'Instant format & scan detection',
    detail:
      'Verifies file signatures up to 50 MB and routes digital documents or scanned pages automatically.',
    previewLines: [
      '✓ Signature verified: PDF 1.7 (18 pages)',
      '✓ 3 embedded figures queued for optional vision pass',
      '✓ Hardware profile: Tier A · GPU acceleration ready',
    ],
  },
  {
    id: 'extract',
    step: '02',
    label: 'Structure & OCR',
    mood: 'reading' as const,
    icon: ScanText,
    tone: 'blue' as Tone,
    file: 'Systems_Architecture_Ch4.pdf → Clean Markdown',
    headline: 'Headings, tables & emphasis preserved',
    detail:
      'Extracts hierarchical Markdown, normalizes bold/italic boundaries, and runs RapidOCR on scanned pages.',
    previewLines: [
      '## 4.2 Distributed Consensus & Fault Tolerance',
      '| Protocol | Fault Model | Message Complexity |',
      '**Key takeaway:** Leader election completes in 1 round.',
    ],
  },
  {
    id: 'vision',
    step: '03',
    label: 'Image Analysis',
    mood: 'thinking' as const,
    icon: Sparkles,
    tone: 'amber' as Tone,
    file: 'Figure 4.1 — Raft State Transition Diagram',
    headline: 'Describes diagrams inside your document',
    detail:
      'On Tier A and Tier B setups, local vision-language models turn embedded charts into readable descriptions.',
    previewLines: [
      '🖼️ Figure 4.1: State machine showing Follower → Candidate → Leader transitions.',
      '🖼️ Timeout arrows labeled 150–300ms election window.',
    ],
  },
  {
    id: 'understand',
    step: '04',
    label: 'Summarize & Explain',
    mood: 'happy' as const,
    icon: Wand2,
    tone: 'mint' as Tone,
    file: '3 Output Modes · Refine with follow-up prompts',
    headline: 'Condense key points or rewrite in plain language',
    detail:
      'Switch between Full Text, Summary, and Plain-Language Explanation — or edit tables and prose directly.',
    previewLines: [
      '• Summary: 18 pages condensed into 6 actionable takeaways.',
      '• Explain: Rewritten in clear, everyday language for fast study.',
      '• Interactive: Mute individual pointer lines before narration.',
    ],
  },
  {
    id: 'listen',
    step: '05',
    label: 'Neural Audio',
    mood: 'listening' as const,
    icon: Headphones,
    tone: 'mint' as Tone,
    file: 'Playing · American Female (Heart) · 1.0× speed',
    headline: 'Natural spoken audio, 100% on your device',
    detail:
      'Stream immediately in the persistent dock or download WAV audio and formatted Word (.docx) files.',
    previewLines: [
      '🔊 "Chapter 4, Section 2: Distributed Consensus and Fault Tolerance…"',
      '✓ Skipped 2 muted diagram pointer labels automatically',
      '✓ Ready to play or download offline',
    ],
  },
];

export function LivePipelineShowcase() {
  const [activeIdx, setActiveIdx] = useState(0);
  const [paused, setPaused] = useState(false);
  const disabled = useMotionDisabled();

  useEffect(() => {
    if (disabled || paused) return;
    const timer = window.setInterval(() => {
      setActiveIdx((prev) => (prev + 1) % SHOWCASE_STAGES.length);
    }, 3800);
    return () => window.clearInterval(timer);
  }, [disabled, paused]);

  const current = SHOWCASE_STAGES[activeIdx] ?? SHOWCASE_STAGES[0];
  const Icon = current.icon;

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="relative overflow-hidden rounded-xl border-[1.5px] border-line bg-card p-6 shadow-card sm:p-8"
    >
      {/* Ambient top-right glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-20 -top-20 size-64 rounded-full bg-blue-wash blur-3xl opacity-70"
      />

      {/* Interactive stage pills */}
      <div className="relative flex flex-wrap items-center justify-between gap-2 border-b-[1.5px] border-line pb-4">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Pipeline stage preview">
          {SHOWCASE_STAGES.map((stage, idx) => {
            const isSelected = idx === activeIdx;
            return (
              <button
                key={stage.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => setActiveIdx(idx)}
                className={cn(
                  'relative rounded-full px-3 py-1.5 text-caption font-semibold transition-colors',
                  isSelected ? 'text-white' : 'text-muted hover:bg-paper-alt hover:text-ink',
                )}
              >
                {isSelected && (
                  <motion.span
                    layoutId="hero-stage-pill"
                    className="absolute inset-0 rounded-full bg-blue"
                    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                  />
                )}
                <span className="relative z-10 flex items-center gap-1.5">
                  <span className="tabular opacity-80">{stage.step}</span>
                  <span>{stage.label}</span>
                </span>
              </button>
            );
          })}
        </div>

        <Chip tone="mint" className="shrink-0">
          <span className="inline-block size-1.5 rounded-full bg-mint" />
          Live preview
        </Chip>
      </div>

      {/* Stage body */}
      <div className="relative mt-6 grid items-center gap-6 sm:grid-cols-[auto_1fr]">
        <div className="flex flex-col items-center gap-3">
          <Companion mood={current.mood} size="lg" />
          <div className="flex items-center gap-2 rounded-full border border-line bg-paper-alt px-3 py-1">
            <SoundWave
              playing={current.id === 'listen' || current.id === 'understand'}
              bars={6}
              tone={current.tone === 'mint' ? 'mint' : 'blue'}
            />
            <span className="text-caption font-semibold text-ink">
              Stage {current.step}/05
            </span>
          </div>
        </div>

        <AnimatePresence mode="wait">
          <motion.div
            key={current.id}
            initial={disabled ? { opacity: 1 } : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={disabled ? { opacity: 1 } : { opacity: 0, y: -10 }}
            transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
            className="min-w-0"
          >
            <div className="flex items-center gap-2 text-caption font-semibold text-blue-ink">
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{current.file}</span>
            </div>
            <h3 className="mt-1.5 font-display text-h2 font-bold text-ink">
              {current.headline}
            </h3>
            <p className="mt-1 text-body text-muted">{current.detail}</p>

            {/* Simulated live terminal / document output card */}
            <div className="mt-4 space-y-1.5 rounded-lg border-[1.5px] border-line bg-paper-alt p-3.5 font-body text-caption text-ink">
              {current.previewLines.map((line) => (
                <p key={line} className="truncate">
                  {line}
                </p>
              ))}
            </div>
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Bottom capability strip */}
      <div className="relative mt-6 flex flex-wrap items-center justify-between gap-2 border-t-[1.5px] border-line pt-4 text-caption text-muted">
        <span className="flex items-center gap-1.5 font-medium text-ink">
          <BookOpen className="size-3.5 text-blue-ink" aria-hidden="true" />
          13 supported file &amp; image formats
        </span>
        <span className="font-semibold text-mint-ink">
          ✦ 100% offline processing on your machine
        </span>
      </div>
    </div>
  );
}
