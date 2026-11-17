'use client';

/**
 * Landing feature carousel (brief §5.1 §2, §10.3 A).
 *
 * Embla, autoplay 5s with pause on hover/focus/off-screen, a 12% peek so it's
 * obvious there's more, and dots. Under reduced motion the autoplay stops and
 * slides just cross-fade — enforced by checking the OS setting before arming
 * the interval.
 */

import useEmblaCarousel from 'embla-carousel-react';
import { useReducedMotion } from 'motion/react';
import { BookOpen, Lock, Sparkles, Volume2, Wand2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Chip } from '@/components/ui/Card';
import { SpotlightCard } from '@/components/ui/Motion';
import { cn } from '@/lib/utils/cn';

const SLIDES = [
  {
    icon: BookOpen,
    tone: 'blue' as const,
    badge: '13 supported formats',
    title: 'Reads what you give it',
    lines: ['PDFs, Word, PowerPoint, EPUB, Markdown — or a photo of a page.', 'Even scanned documents, read with OCR.'],
    hoverDetail: 'Layout parser fences code blocks, preserves tables, and runs RapidOCR on scans.',
  },
  {
    icon: Wand2,
    tone: 'mint' as const,
    badge: 'Summarize · Explain · Refine',
    title: 'Understands it',
    lines: ['Summarize down to the key points, or explain it in plain language.', 'It describes the pictures inside your documents, too.'],
    hoverDetail: 'Local LLM + VLM pass generates study summaries & diagram captions offline.',
  },
  {
    icon: Volume2,
    tone: 'amber' as const,
    badge: 'Neural TTS + Per-line mute',
    title: 'Says it out loud',
    lines: ['Natural spoken audio you can play back or download.', 'Full text, a summary, or an explanation — your choice.'],
    hoverDetail: 'Highlight any phrase to mute audio-only while keeping raw exports intact.',
  },
  {
    icon: Sparkles,
    tone: 'blue' as const,
    badge: 'Tier A · Tier B · Tier C',
    title: 'Adapts to your computer',
    lines: ['Runs the right models for your hardware, from high-end to budget.', 'It figures this out for you on first run.'],
    hoverDetail: 'CUDA GPU acceleration on Tier A; lightweight deterministic mode on Tier C.',
  },
  {
    icon: Lock,
    tone: 'mint' as const,
    badge: '100% local document pipeline',
    title: 'Keeps it private',
    lines: ['Your documents are processed on your own computer.', 'Nothing you upload leaves the device.'],
    hoverDetail: 'Zero cloud document uploads — files, audio & Copilot chats stay local.',
  },
];

const TONE_BG: Record<'blue' | 'mint' | 'amber', string> = {
  blue: 'bg-blue-wash text-blue-ink',
  mint: 'bg-mint-wash text-mint-ink',
  amber: 'bg-sunny-wash text-amber-ink',
};

export function FeatureCarousel() {
  const reduceMotion = useReducedMotion();
  const [emblaRef, emblaApi] = useEmblaCarousel({
    loop: true,
    align: 'start',
    // The peek: slides sit at 88% so the next one is 12% visible.
    containScroll: 'trimSnaps',
  });
  const [selected, setSelected] = useState(0);
  const paused = useRef(false);

  const onSelect = useCallback(() => {
    if (emblaApi) setSelected(emblaApi.selectedScrollSnap());
  }, [emblaApi]);

  useEffect(() => {
    if (!emblaApi) return;
    // Only subscribe. Embla starts at index 0, which matches the initial state,
    // so there's nothing to sync synchronously here; the event keeps it current.
    emblaApi.on('select', onSelect);
    emblaApi.on('reInit', onSelect);
    return () => {
      emblaApi.off('select', onSelect);
      emblaApi.off('reInit', onSelect);
    };
  }, [emblaApi, onSelect]);

  // Autoplay — off under reduced motion, and paused on hover/focus/off-screen.
  useEffect(() => {
    if (!emblaApi || reduceMotion) return;

    const container = emblaApi.rootNode();
    const observer = new IntersectionObserver(
      ([entry]) => {
        paused.current = !entry.isIntersecting;
      },
      { threshold: 0.4 },
    );
    observer.observe(container);

    const id = window.setInterval(() => {
      if (!paused.current) emblaApi.scrollNext();
    }, 5000);

    return () => {
      window.clearInterval(id);
      observer.disconnect();
    };
  }, [emblaApi, reduceMotion]);

  return (
    <div
      onMouseEnter={() => (paused.current = true)}
      onMouseLeave={() => (paused.current = false)}
      onFocusCapture={() => (paused.current = true)}
      onBlurCapture={() => (paused.current = false)}
    >
      <div className="overflow-hidden" ref={emblaRef}>
        <div className="flex gap-4">
          {SLIDES.map((slide, i) => {
            const Icon = slide.icon;
            return (
              <div
                key={slide.title}
                className="min-w-0 flex-[0_0_88%] sm:flex-[0_0_58%] lg:flex-[0_0_38%] xl:flex-[0_0_31%]"
                aria-roledescription="slide"
                aria-label={`${i + 1} of ${SLIDES.length}`}
              >
                <SpotlightCard tone={slide.tone} className="h-full rounded-xl p-6">
                  <div className="flex items-center justify-between gap-3">
                    <span
                      className={cn(
                        'flex size-12 items-center justify-center rounded-lg',
                        TONE_BG[slide.tone],
                      )}
                    >
                      <Icon className="size-6" aria-hidden="true" />
                    </span>
                    <Chip tone={slide.tone}>{slide.badge}</Chip>
                  </div>
                  <h3 className="mt-4 font-display text-h2 font-bold text-ink">
                    {slide.title}
                  </h3>
                  <div className="relative mt-2 min-h-[5.5rem]">
                    <div className="transition-all duration-300 ease-[var(--ease-out)] group-hover:opacity-0 group-hover:-translate-y-1.5">
                      {slide.lines.map((line) => (
                        <p key={line} className="mt-1.5 first:mt-0 text-body text-muted">
                          {line}
                        </p>
                      ))}
                    </div>
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 flex items-center opacity-0 translate-y-2 transition-all duration-300 ease-[var(--ease-out)] group-hover:opacity-100 group-hover:translate-y-0"
                    >
                      <p className="rounded-md border border-line bg-paper-alt px-3.5 py-2.5 text-caption font-medium text-ink">
                        <span className="mr-1.5 font-bold text-blue-ink">Inside VoxMind →</span>
                        {slide.hoverDetail}
                      </p>
                    </div>
                  </div>
                </SpotlightCard>
              </div>
            );
          })}
        </div>
      </div>

      {/* Dots only. The prev/next arrows were removed as redundant: the track is
          already draggable with a mouse and swipeable on touch, and the dots
          remain a full keyboard- and screen-reader-accessible way to reach any
          slide directly — so nothing was lost by dropping them. */}
      <div className="mt-5 flex items-center">
        <div className="flex gap-1.5" role="tablist" aria-label="Choose slide">
          {SLIDES.map((slide, i) => (
            <button
              key={slide.title}
              type="button"
              role="tab"
              aria-selected={selected === i}
              aria-label={`Go to slide ${i + 1}`}
              onClick={() => emblaApi?.scrollTo(i)}
              className={cn(
                'h-2 rounded-full transition-all duration-[240ms]',
                selected === i ? 'w-6 bg-blue' : 'w-2 bg-line hover:bg-muted',
              )}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
