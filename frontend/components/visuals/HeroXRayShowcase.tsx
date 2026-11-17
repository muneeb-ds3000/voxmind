'use client';

/**
 * Interactive Hero "X-Ray" Liquid Blob Reveal + 5-Stage Showcase.
 *
 * Sweeping the cursor across the document stage drives a 60fps velocity-stretched
 * organic metaball SVG mask that peels away the raw document surface to reveal
 * VoxMind's underlying structured Markdown, diagram captions, muted phrase
 * strikethroughs, and live spoken audio wave underneath.
 *
 * Zero React re-renders during pointer movement (`requestAnimationFrame` +
 * direct SVG `<path>` attribute mutation).
 */

import { AnimatePresence, motion } from 'motion/react';
import {
  BookOpen,
  FileUp,
  Headphones,
  ScanText,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import { Companion } from '@/components/companion/Companion';
import { Chip, type Tone } from '@/components/ui/Card';
import { SoundWave, useMotionDisabled } from '@/components/ui/Motion';
import { cn } from '@/lib/utils/cn';

const SHOWCASE_STAGES = [
  {
    id: 'upload',
    step: '01',
    label: 'Drop & Detect',
    mood: 'idle' as const,
    icon: FileUp,
    tone: 'blue' as Tone,
    file: 'Systems_Architecture_Ch4.pdf · 18 pages',
    rawTitle: 'Raw PDF · Page 4 of 18',
    rawExcerpt:
      '4.2 Distributed Consensus. Nodes elect a single leader per term using randomized heartbeat timers between 150ms and 300ms...',
    rawDiagram: '[Embedded schematic · Figure 4.1]',
    rawFooter: 'Lecture Handout · Do not distribute · Slide 4',
    xrayHeadline: 'Signature verified & routed locally',
    xrayLines: [
      '✓ PDF 1.7 signature verified (18 pages, 3 figures)',
      '✓ Tier A CUDA acceleration ready on device',
      '✓ Zero cloud upload — processed locally',
    ],
  },
  {
    id: 'extract',
    step: '02',
    label: 'Structure & OCR',
    mood: 'reading' as const,
    icon: ScanText,
    tone: 'blue' as Tone,
    file: 'Systems_Architecture_Ch4.pdf → Markdown',
    rawTitle: 'Scanned Multi-Column PDF',
    rawExcerpt:
      'Protocol Fault Model Msg Complexity Raft Crash-fault 2n RPCs Paxos Crash-fault 3n RPCs...',
    rawDiagram: '[Monospace snippet · leader_loop()]',
    rawFooter: 'Page 4 · CS-402 Distributed Systems',
    xrayHeadline: 'Clean headings, tables & fenced code',
    xrayLines: [
      '## 4.2 Distributed Consensus & Fault Tolerance',
      '| Protocol | Fault Model | Complexity |',
      '```python  # study-mode summary cached ```',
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
    rawTitle: 'Embedded Diagram (No Alt Text)',
    rawExcerpt:
      'State diagram showing three circles connected by curved arrows with millisecond labels...',
    rawDiagram: '[Follower] ---> [Candidate] ---> [Leader]',
    rawFooter: 'Figure 4.1 · Uncaptioned vector graphic',
    xrayHeadline: 'Local VLM captions inside prose',
    xrayLines: [
      '🖼️ Follower → Candidate on election timeout (150–300ms).',
      '🖼️ Candidate → Leader after receiving majority votes.',
    ],
  },
  {
    id: 'understand',
    step: '04',
    label: 'Summarize & Explain',
    mood: 'happy' as const,
    icon: Wand2,
    tone: 'mint' as Tone,
    file: '3 Output Modes · Non-Destructive Muting',
    rawTitle: 'Dense 18-Page Textbook Chapter',
    rawExcerpt:
      'To preserve safety under network partitions, Raft restricts leader election to candidates whose log is at least as up-to-date...',
    rawDiagram: '[Code block + footer boilerplate]',
    rawFooter: 'Page 4 · Copyright Notice · Reference [14]',
    xrayHeadline: 'Plain-English study rewrite + mute',
    xrayLines: [
      '• Summary: 6 concise exam takeaways in plain English.',
      '• Muted audio-only: Page 4 · Copyright Notice',
      '• Raw document & DOCX export remain 100% intact.',
    ],
  },
  {
    id: 'listen',
    step: '05',
    label: 'Neural Audio',
    mood: 'listening' as const,
    icon: Headphones,
    tone: 'mint' as Tone,
    file: 'Playing · American Female (Heart) · 1.0×',
    rawTitle: 'Ready for Hands-Free Study',
    rawExcerpt:
      'Chapter 4, Section 2 explains how distributed servers stay synchronized even when individual nodes crash...',
    rawDiagram: '[Audio Track · 04:12 duration]',
    rawFooter: 'Audio-only skip: 2 muted footer lines',
    xrayHeadline: 'Natural voice + live Companion pulse',
    xrayLines: [
      '🔊 "Section 4.2: Distributed consensus lets nodes agree…"',
      '✓ Skipped 2 muted pointer labels automatically',
      '✓ Play in AudioDock or download offline WAV',
    ],
  },
];

/** Builds a smooth closed cubic-bezier SVG path from N polar points. */
function buildOrganicBlobPath(
  cx: number,
  cy: number,
  radius: number,
  vx: number,
  vy: number,
  time: number,
): string {
  const count = 20;
  const speed = Math.min(28, Math.hypot(vx, vy));
  const angleVel = Math.atan2(vy, vx);
  const points: Array<{ x: number; y: number }> = [];

  for (let i = 0; i < count; i++) {
    const theta = (i / count) * Math.PI * 2;
    const wave1 = Math.sin(theta * 3 + time * 2.4) * 5.5;
    const wave2 = Math.cos(theta * 2 - time * 1.7) * 4.5;
    // Directional velocity stretch along swipe axis
    const directional =
      Math.cos(theta - angleVel) * (speed * 0.42) +
      Math.cos((theta - angleVel) * 2) * (speed * 0.28);
    const r = Math.max(24, radius + wave1 + wave2 + directional);
    points.push({
      x: cx + Math.cos(theta) * r,
      y: cy + Math.sin(theta) * r,
    });
  }

  let d = '';
  for (let i = 0; i < count; i++) {
    const curr = points[i]!;
    const next = points[(i + 1) % count]!;
    const midX = (curr.x + next.x) * 0.5;
    const midY = (curr.y + next.y) * 0.5;
    if (i === 0) {
      const prev = points[count - 1]!;
      d += `M ${((prev.x + curr.x) * 0.5).toFixed(1)} ${((prev.y + curr.y) * 0.5).toFixed(1)} `;
    }
    d += `Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)} `;
  }
  return `${d}Z`;
}

export function HeroXRayShowcase() {
  const [activeIdx, setActiveIdx] = useState(0);
  const [paused, setPaused] = useState(false);
  const [manualReveal, setManualReveal] = useState(false);
  const [demoEnergy, setDemoEnergy] = useState(0);
  const disabled = useMotionDisabled();

  const rawMaskId = useId();
  const maskId = `xray-mask-${rawMaskId.replace(/:/g, '')}`;

  const lensStageRef = useRef<HTMLDivElement>(null);
  const blobPathRef = useRef<SVGPathElement>(null);
  const ringPathRef = useRef<SVGPathElement>(null);
  const hoveringLensRef = useRef(false);
  const targetRef = useRef({ x: 240, y: 118 });
  const currentRef = useRef({ x: 240, y: 118 });

  // Stage auto-advance (paused on hover or reduced motion)
  useEffect(() => {
    if (disabled || paused) return;
    const timer = window.setInterval(() => {
      setActiveIdx((prev) => (prev + 1) % SHOWCASE_STAGES.length);
    }, 4200);
    return () => window.clearInterval(timer);
  }, [disabled, paused]);

  const current = SHOWCASE_STAGES[activeIdx] ?? SHOWCASE_STAGES[0];
  const Icon = current.icon;

  // Simulated audio energy envelope on Stage 05 ("listen") for Companion demo
  useEffect(() => {
    if (disabled || current.id !== 'listen') {
      const raf = window.requestAnimationFrame(() => setDemoEnergy(0));
      return () => window.cancelAnimationFrame(raf);
    }
    let rafId = 0;
    const tick = (now: number) => {
      const t = now * 0.005;
      const e = 0.42 + 0.28 * Math.sin(t * 2.1) + 0.16 * Math.sin(t * 5.3);
      setDemoEnergy(Math.max(0.15, Math.min(0.95, e)));
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [disabled, current.id]);

  // 60fps liquid metaball SVG mask loop (zero React re-renders)
  useEffect(() => {
    if (disabled || typeof window === 'undefined') return;
    const stage = lensStageRef.current;
    if (!stage) return;

    let rafId: number | null = null;
    let inView = true;
    const startTime = performance.now();

    const observer = new IntersectionObserver(
      ([entry]) => {
        inView = Boolean(entry?.isIntersecting);
        if (inView && rafId === null) {
          rafId = window.requestAnimationFrame(tick);
        }
      },
      { threshold: 0.05 },
    );
    observer.observe(stage);

    const tick = (now: number) => {
      rafId = null;
      if (!inView || document.hidden) return;

      const rect = stage.getBoundingClientRect();
      const w = Math.max(240, rect.width);
      const h = Math.max(160, rect.height);
      const t = (now - startTime) * 0.001;

      if (!hoveringLensRef.current) {
        // Gentle figure-8 autonomous inspection orbit before cursor enters
        targetRef.current.x = w * (0.52 + 0.24 * Math.sin(t * 0.75));
        targetRef.current.y = h * (0.5 + 0.18 * Math.sin(t * 1.5));
      }

      const prevX = currentRef.current.x;
      const prevY = currentRef.current.y;
      currentRef.current.x += (targetRef.current.x - prevX) * 0.16;
      currentRef.current.y += (targetRef.current.y - prevY) * 0.16;

      const vx = currentRef.current.x - prevX;
      const vy = currentRef.current.y - prevY;
      const baseRadius = hoveringLensRef.current
        ? Math.min(130, w * 0.32)
        : Math.min(92, w * 0.24);
      const d = buildOrganicBlobPath(
        currentRef.current.x,
        currentRef.current.y,
        baseRadius,
        vx,
        vy,
        t,
      );

      if (blobPathRef.current) {
        blobPathRef.current.setAttribute('d', d);
      }
      if (ringPathRef.current) {
        ringPathRef.current.setAttribute('d', d);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [disabled]);

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="relative w-full min-w-0 overflow-hidden rounded-xl border-[1.5px] border-line bg-card p-4 shadow-card sm:p-7"
    >
      {/* Interactive stage pills */}
      <div className="relative flex flex-wrap items-center justify-between gap-2 border-b-[1.5px] border-line pb-4">
        <div
          className="flex flex-wrap gap-1.5"
          role="tablist"
          aria-label="Pipeline stage preview"
        >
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
                  isSelected
                    ? 'text-white'
                    : 'text-muted hover:bg-paper-alt hover:text-ink',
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
          {disabled ? 'Stage preview' : 'Move cursor to X-ray'}
        </Chip>
      </div>

      {/* Stage status row with Companion + SoundWave */}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Companion
            mood={current.mood}
            size="md"
            audioEnergy={current.id === 'listen' ? demoEnergy : 0}
          />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5 text-caption font-semibold text-blue-ink">
              <Icon className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{current.file}</span>
            </div>
            <p className="font-display text-h3 font-bold text-ink">
              Stage {current.step}/05 · {current.label}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 rounded-full border border-line bg-paper-alt px-3 py-1">
          <SoundWave
            playing={current.id === 'listen' || current.id === 'understand'}
            bars={6}
            tone={current.tone === 'mint' ? 'mint' : 'blue'}
          />
          <span className="text-caption font-semibold text-ink tabular">
            {current.id === 'listen' ? 'Speaking' : 'Live'}
          </span>
        </div>
      </div>

      {/* Dual-layer Liquid Blob X-Ray Stage */}
      <div
        ref={lensStageRef}
        data-cursor="xray"
        onMouseEnter={(e) => {
          hoveringLensRef.current = true;
          const rect = e.currentTarget.getBoundingClientRect();
          targetRef.current = {
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
          };
        }}
        onMouseMove={(e) => {
          if (disabled) return;
          hoveringLensRef.current = true;
          const rect = e.currentTarget.getBoundingClientRect();
          targetRef.current = {
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
          };
        }}
        onMouseLeave={() => {
          hoveringLensRef.current = false;
        }}
        className="relative mt-4 min-h-[250px] w-full min-w-0 select-none overflow-hidden rounded-lg border-[1.5px] border-line bg-paper-alt sm:min-h-[224px]"
      >
        <AnimatePresence mode="wait">
          <motion.div
            key={current.id}
            initial={disabled ? { opacity: 1 } : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={disabled ? { opacity: 1 } : { opacity: 0 }}
            transition={{ duration: 0.22 }}
            className="relative h-full min-h-[250px] w-full sm:min-h-[224px]"
          >
            {/* BASE LAYER — Raw document input */}
            <div className="flex h-full min-h-[250px] flex-col justify-between p-4 sm:min-h-[224px] sm:p-5">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded bg-line/70 px-2 py-0.5 font-mono text-[11px] font-semibold text-muted">
                    INPUT LAYER
                  </span>
                  <span className="truncate text-[11px] font-medium text-muted">
                    {current.rawTitle}
                  </span>
                </div>
                <p className="mt-3 font-body text-body leading-relaxed text-ink/75">
                  {current.rawExcerpt}
                </p>
                <div className="mt-3 truncate rounded border border-dashed border-line bg-card/80 px-3 py-2 font-mono text-caption text-muted">
                  {current.rawDiagram}
                </div>
              </div>
              <p className="mt-3 truncate border-t border-line/70 pt-2 font-mono text-[11px] text-muted/80">
                {current.rawFooter}
              </p>
            </div>

            {/* X-RAY LAYER — Revealed inside the liquid metaball mask */}
            <div
              className={cn(
                'absolute inset-0 flex flex-col justify-between bg-[#F4F8FF] p-4 sm:p-5',
                disabled && !manualReveal && 'pointer-events-none opacity-0',
              )}
              style={{
                backgroundImage:
                  'radial-gradient(rgba(77, 150, 255, 0.16) 1px, transparent 1px)',
                backgroundSize: '14px 14px',
                ...(!disabled
                  ? {
                      maskImage: `url(#${maskId})`,
                      WebkitMaskImage: `url(#${maskId})`,
                      maskRepeat: 'no-repeat',
                      WebkitMaskRepeat: 'no-repeat',
                    }
                  : {}),
              }}
            >
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded-full bg-blue px-2.5 py-0.5 text-[11px] font-bold text-white">
                    VOXMIND X-RAY
                  </span>
                  <span className="text-caption font-semibold text-mint-ink">
                    ✦ Local AI structure
                  </span>
                </div>
                <h3 className="mt-2.5 font-display text-h3 font-bold text-ink">
                  {current.xrayHeadline}
                </h3>
                <div className="mt-2.5 space-y-1.5 rounded-md border border-blue/25 bg-card/95 p-3 text-caption font-medium text-ink">
                  {current.xrayLines.map((line) => (
                    <p key={line} className="truncate">
                      {line}
                    </p>
                  ))}
                </div>
              </div>
              <p className="mt-2 truncate text-[11px] font-semibold text-blue-ink">
                Extracted, captioned &amp; ready for spoken playback
              </p>
            </div>
          </motion.div>
        </AnimatePresence>

        {/* SVG Liquid Mask + Soft Lens Border Overlay */}
        {!disabled && (
          <svg
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full"
          >
            <defs>
              <mask id={maskId}>
                <rect width="100%" height="100%" fill="black" />
                <path ref={blobPathRef} fill="white" />
              </mask>
            </defs>
            <path
              ref={ringPathRef}
              fill="none"
              stroke="rgba(77, 150, 255, 0.72)"
              strokeWidth="2"
            />
          </svg>
        )}

        {/* Accessible reduced-motion toggle fallback */}
        {disabled && (
          <button
            type="button"
            onClick={() => setManualReveal((v) => !v)}
            className="absolute bottom-3 right-3 rounded-full border border-blue/40 bg-card px-3 py-1 text-caption font-semibold text-blue-ink shadow-xs"
          >
            {manualReveal ? 'Show raw input' : 'Inspect AI X-ray'}
          </button>
        )}
      </div>

      {/* Bottom capability strip */}
      <div className="relative mt-5 flex flex-wrap items-center justify-between gap-2 border-t-[1.5px] border-line pt-4 text-caption text-muted">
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
