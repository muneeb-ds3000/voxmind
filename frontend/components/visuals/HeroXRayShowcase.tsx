'use client';

/**
 * 4-Quadrant Everyday Challenges -> VoxMind Capabilities Canvas (Slide 1 Showcase).
 *
 * Highlights everyday limitations users still face with generic open/chat LLMs
 * across Study, Summary & Explanation, Audio, and OCR, and reveals how VoxMind
 * solves each one locally on cursor hover:
 *   - Top-Left:     01 · STUDY               -> Unified Side-by-Side Reading Studio
 *   - Top-Right:    02 · SUMMARY & EXPLAIN   -> On-Device Gemma + Vision AI
 *   - Bottom-Left:  03 · AUDIO               -> Phrase Mute & Spoken Code Summaries
 *   - Bottom-Right: 04 · OCR                 -> RapidOCR + Structure Recovery
 */

import { useEffect, useId, useRef, useState } from 'react';

import { SoundWave, useMotionDisabled } from '@/components/ui/Motion';
import { cn } from '@/lib/utils/cn';

/** Builds a smooth closed cubic-bezier SVG path from 20 polar spline points. */
function buildOrganicBlobPath(
  cx: number,
  cy: number,
  radius: number,
  vx: number,
  vy: number,
  time: number,
): string {
  const count = 20;
  const speed = Math.min(30, Math.hypot(vx, vy));
  const angleVel = Math.atan2(vy, vx);
  const points: Array<{ x: number; y: number }> = [];

  for (let i = 0; i < count; i++) {
    const theta = (i / count) * Math.PI * 2;
    const wave1 = Math.sin(theta * 3 + time * 2.3) * 6.0;
    const wave2 = Math.cos(theta * 2 - time * 1.6) * 4.5;
    const directional =
      Math.cos(theta - angleVel) * (speed * 0.45) +
      Math.cos((theta - angleVel) * 2) * (speed * 0.3);
    const r = Math.max(30, radius + wave1 + wave2 + directional);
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
  const [manualReveal, setManualReveal] = useState(false);
  const disabled = useMotionDisabled();

  const rawMaskId = useId();
  const maskId = `discovery-mask-${rawMaskId.replace(/:/g, '')}`;

  const lensStageRef = useRef<HTMLDivElement>(null);
  const blobPathRef = useRef<SVGPathElement>(null);
  const ringPathRef = useRef<SVGPathElement>(null);
  const hoveringLensRef = useRef(false);
  const targetRef = useRef({ x: 240, y: 150 });
  const currentRef = useRef({ x: 240, y: 150 });

  // 60fps liquid metaball SVG mask loop (zero React re-renders during pointer move)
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
      const w = Math.max(260, rect.width);
      const h = Math.max(220, rect.height);
      const t = (now - startTime) * 0.001;

      if (!hoveringLensRef.current) {
        // Gentle figure-8 sweep across all 4 capability quadrants
        targetRef.current.x = w * (0.5 + 0.28 * Math.sin(t * 0.72));
        targetRef.current.y = h * (0.5 + 0.25 * Math.sin(t * 1.44));
      }

      const prevX = currentRef.current.x;
      const prevY = currentRef.current.y;
      currentRef.current.x += (targetRef.current.x - prevX) * 0.16;
      currentRef.current.y += (targetRef.current.y - prevY) * 0.16;

      const vx = currentRef.current.x - prevX;
      const vy = currentRef.current.y - prevY;
      const baseRadius = hoveringLensRef.current
        ? Math.min(255, w * 0.25)
        : Math.min(195, w * 0.2);

      const d = buildOrganicBlobPath(
        currentRef.current.x,
        currentRef.current.y,
        baseRadius,
        vx,
        vy,
        t,
      );

      if (blobPathRef.current) blobPathRef.current.setAttribute('d', d);
      if (ringPathRef.current) ringPathRef.current.setAttribute('d', d);

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [disabled]);

  return (
    /* 4-Quadrant Everyday Challenges & Local Capabilities Stage */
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
      className="relative min-h-[clamp(320px,48vh,510px)] w-full min-w-0 select-none overflow-hidden rounded-2xl border-[1.5px] border-line bg-card shadow-card"
    >
      {/* BASE LAYER — Everyday Difficulties Despite Open LLMs */}
      <div className="grid min-h-[clamp(320px,48vh,510px)] gap-3.5 p-4 md:auto-rows-fr md:grid-cols-2 sm:gap-4 sm:p-5 lg:gap-5 lg:p-7">
        {/* Quadrant 1 (Top-Left): 01 · Study */}
        <div className="flex min-w-0 flex-col justify-between rounded-xl border-[1.5px] border-line bg-paper-alt/75 p-5 lg:p-7 xl:p-8 [@media(max-height:760px)]:p-4">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded bg-line/70 px-3 py-1 font-mono text-[11px] font-bold text-muted lg:text-xs">
                <span className="size-1.5 animate-pulse rounded-full bg-blue" aria-hidden="true" />
                01 · STUDY
              </span>
            </div>
            <p className="mt-3 text-label font-medium leading-relaxed text-ink/85 sm:text-body lg:text-[1.1rem] xl:text-[1.2rem]">
              &ldquo;Why do I have to copy-paste paragraphs into a chat box and lose
              my place in a 60-page textbook just to study?&rdquo;
            </p>
          </div>
          <p className="mt-3 text-caption font-medium text-muted lg:text-label">
            Open LLMs break reading flow and split your notes from the actual page
          </p>
        </div>

        {/* Quadrant 2 (Top-Right): 02 · Summary & Explanation */}
        <div className="flex min-w-0 flex-col justify-between rounded-xl border-[1.5px] border-line bg-paper-alt/75 p-5 lg:p-7 xl:p-8 [@media(max-height:760px)]:p-4">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded bg-line/70 px-3 py-1 font-mono text-[11px] font-bold text-muted lg:text-xs">
                <span className="size-1.5 animate-pulse rounded-full bg-sunny" aria-hidden="true" />
                02 · SUMMARY &amp; EXPLAIN
              </span>
            </div>
            <p className="mt-3 text-label font-medium leading-relaxed text-ink/85 sm:text-body lg:text-[1.1rem] xl:text-[1.2rem]">
              &ldquo;Generic chat summaries skip diagrams and formulas—how do I
              simplify dense chapters without uploading private files?&rdquo;
            </p>
          </div>
          <p className="mt-3 text-caption font-medium text-muted lg:text-label">
            Chatbots miss visual figures and require sending documents to the cloud
          </p>
        </div>

        {/* Quadrant 3 (Bottom-Left): 03 · Audio */}
        <div className="flex min-w-0 flex-col justify-between rounded-xl border-[1.5px] border-line bg-paper-alt/75 p-5 lg:p-7 xl:p-8 [@media(max-height:760px)]:p-4">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded bg-line/70 px-3 py-1 font-mono text-[11px] font-bold text-muted lg:text-xs">
                <span className="size-1.5 animate-pulse rounded-full bg-mint" aria-hidden="true" />
                03 · AUDIO
              </span>
            </div>
            <p className="mt-3 text-label font-medium leading-relaxed text-ink/85 sm:text-body lg:text-[1.1rem] xl:text-[1.2rem]">
              &ldquo;Why does text-to-speech read out every [Lamport, 1998] citation,
              page footer, and raw code bracket symbol-by-symbol?&rdquo;
            </p>
          </div>
          <p className="mt-3 text-caption font-medium text-muted lg:text-label">
            Standard TTS &amp; voice chat read clutter blindly with no way to mute phrases
          </p>
        </div>

        {/* Quadrant 4 (Bottom-Right): 04 · OCR */}
        <div className="flex min-w-0 flex-col justify-between rounded-xl border-[1.5px] border-line bg-paper-alt/75 p-5 lg:p-7 xl:p-8 [@media(max-height:760px)]:p-4">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded bg-line/70 px-3 py-1 font-mono text-[11px] font-bold text-muted lg:text-xs">
                <span className="size-1.5 animate-pulse rounded-full bg-blue" aria-hidden="true" />
                04 · OCR
              </span>
            </div>
            <p className="mt-3 text-label font-medium leading-relaxed text-ink/85 sm:text-body lg:text-[1.1rem] xl:text-[1.2rem]">
              &ldquo;My professor shared a flat scanned PDF and slide photos—how do I
              search, edit, or listen when text is locked in pixels?&rdquo;
            </p>
          </div>
          <p className="mt-3 text-caption font-medium text-muted lg:text-label">
            Pasting screenshots page-by-page into an LLM destroys layout &amp; tables
          </p>
        </div>
      </div>

        {/* REVEALED LAYER — Aligned 1:1 over the 4 Quadrants inside the optical blob mask */}
        <div
          className={cn(
            'absolute inset-0 grid min-h-[clamp(320px,48vh,510px)] gap-3.5 bg-[#F3F8FF] p-4 md:auto-rows-fr md:grid-cols-2 sm:gap-4 sm:p-5 lg:gap-5 lg:p-7',
            disabled && !manualReveal && 'pointer-events-none opacity-0',
          )}
          style={{
            backgroundImage:
              'radial-gradient(rgba(77, 150, 255, 0.2) 1px, transparent 1px)',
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
          {/* Quadrant 1 Revealed: Study — Unified Reading Studio */}
          <div className="flex min-w-0 flex-col justify-between rounded-xl border-[1.5px] border-blue/35 bg-card/95 p-5 shadow-xs lg:p-7 xl:p-8 [@media(max-height:760px)]:p-4">
            <div>
              <span className="rounded-full bg-blue px-3 py-1 text-[11px] font-bold text-white lg:text-xs">
                STUDY · UNIFIED READING STUDIO
              </span>
              <p className="mt-3 text-label font-medium leading-relaxed text-ink sm:text-body lg:text-[1.1rem] xl:text-[1.2rem]">
                Read, edit, and listen side-by-side. Your original document stays
                synced with clean Markdown, Bionic Reading focus, and live word-by-word
                read-along.
              </p>
            </div>
            <p className="mt-3 text-caption font-semibold text-mint-ink lg:text-label">
              ✓ Zero copy-pasting · Keep full textbook context in one view
            </p>
          </div>

          {/* Quadrant 2 Revealed: Summary & Explain — Local Gemma + Vision */}
          <div className="flex min-w-0 flex-col justify-between rounded-xl border-[1.5px] border-sunny/55 bg-card/95 p-5 shadow-xs lg:p-7 xl:p-8 [@media(max-height:760px)]:p-4">
            <div>
              <span className="rounded-full bg-sunny px-3 py-1 text-[11px] font-bold text-ink lg:text-xs">
                SUMMARY &amp; EXPLAIN · LOCAL GEMMA + VISION
              </span>
              <p className="mt-3 text-label font-medium leading-relaxed text-ink sm:text-body lg:text-[1.1rem] xl:text-[1.2rem]">
                Switch between Full Text, Condensed Summary, and Plain-Language Explain
                in one click—while local Vision AI describes silent diagrams inline.
              </p>
            </div>
            <p className="mt-3 text-caption font-semibold text-amber-ink lg:text-label">
              ✦ Grounded in your page · 100% private offline inference
            </p>
          </div>

          {/* Quadrant 3 Revealed: Audio — Phrase Mute & Code Speech */}
          <div className="flex min-w-0 flex-col justify-between rounded-xl border-[1.5px] border-mint/45 bg-card/95 p-5 shadow-xs lg:p-7 xl:p-8 [@media(max-height:760px)]:p-4">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="rounded-full bg-mint px-3 py-1 text-[11px] font-bold text-white lg:text-xs">
                  AUDIO · PHRASE MUTE &amp; CODE SPEECH
                </span>
                <SoundWave playing bars={7} tone="mint" />
              </div>
              <p className="mt-3 text-label font-medium leading-relaxed text-ink sm:text-body lg:text-[1.1rem] xl:text-[1.2rem]">
                Highlight any citation or footer to [ 🔇 Mute ] it from audio, while
                code blocks are spoken as natural 1–2 sentence English study takeaways.
              </p>
            </div>
            <p className="mt-3 text-caption font-semibold text-blue-ink lg:text-label">
              🔊 Natural local Kokoro voice · Non-destructive muting
            </p>
          </div>

          {/* Quadrant 4 Revealed: OCR — RapidOCR + Layout Engine */}
          <div className="flex min-w-0 flex-col justify-between rounded-xl border-[1.5px] border-blue/35 bg-card/95 p-5 shadow-xs lg:p-7 xl:p-8 [@media(max-height:760px)]:p-4">
            <div>
              <span className="rounded-full bg-blue px-3 py-1 text-[11px] font-bold text-white lg:text-xs">
                OCR · INSTANT STRUCTURE RECOVERY
              </span>
              <p className="mt-3 text-label font-medium leading-relaxed text-ink sm:text-body lg:text-[1.1rem] xl:text-[1.2rem]">
                Drop any scanned PDF or image to automatically reconstruct selectable
                headings, tables, and fenced code blocks on your machine.
              </p>
            </div>
            <p className="mt-3 text-caption font-semibold text-blue-ink lg:text-label">
              ✓ Searchable, editable &amp; immediately ready for narration
            </p>
          </div>
        </div>

        {/* SVG Liquid Mask + Optical Border Overlay */}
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

      {/* Accessible reduced-motion fallback toggle */}
      {disabled && (
        <button
          type="button"
          onClick={() => setManualReveal((v) => !v)}
          className="absolute bottom-3 right-3 rounded-full border border-blue/40 bg-card px-3 py-1 text-caption font-semibold text-blue-ink shadow-xs"
        >
          {manualReveal ? 'Show questions' : 'Reveal VoxMind solutions'}
        </button>
      )}
    </div>
  );
}
