'use client';

/**
 * Landing feature carousel (brief §5.1 §2, §10.3 A).
 *
 * Embla, autoplay 5s with pause on hover/focus/off-screen, a 12% peek so it's
 * obvious there's more, dots + arrows. Under reduced motion the autoplay stops
 * and slides just cross-fade — enforced by checking the OS setting before
 * arming the interval.
 */

import useEmblaCarousel from 'embla-carousel-react';
import { useReducedMotion } from 'motion/react';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Lock,
  Sparkles,
  Volume2,
  Wand2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { cn } from '@/lib/utils/cn';

const SLIDES = [
  {
    icon: BookOpen,
    tone: 'blue' as const,
    title: 'Reads what you give it',
    lines: ['PDFs, Word, PowerPoint, EPUB, Markdown — or a photo of a page.', 'Even scanned documents, read with OCR.'],
  },
  {
    icon: Wand2,
    tone: 'mint' as const,
    title: 'Understands it',
    lines: ['Summarize down to the key points, or explain it in plain language.', 'It describes the pictures inside your documents, too.'],
  },
  {
    icon: Volume2,
    tone: 'amber' as const,
    title: 'Says it out loud',
    lines: ['Natural spoken audio you can play back or download.', 'Full text, a summary, or an explanation — your choice.'],
  },
  {
    icon: Sparkles,
    tone: 'blue' as const,
    title: 'Adapts to your computer',
    lines: ['Runs the right models for your hardware, from high-end to budget.', 'It figures this out for you on first run.'],
  },
  {
    icon: Lock,
    tone: 'mint' as const,
    title: 'Keeps it private',
    lines: ['Your documents are processed on your own computer.', 'Nothing you upload leaves the device.'],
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
                className="min-w-0 flex-[0_0_88%] sm:flex-[0_0_60%] lg:flex-[0_0_42%]"
                aria-roledescription="slide"
                aria-label={`${i + 1} of ${SLIDES.length}`}
              >
                <div className="h-full rounded-xl border-[1.5px] border-line bg-card p-6">
                  <span
                    className={cn(
                      'flex size-12 items-center justify-center rounded-lg',
                      TONE_BG[slide.tone],
                    )}
                  >
                    <Icon className="size-6" aria-hidden="true" />
                  </span>
                  <h3 className="mt-4 font-display text-h2 font-bold text-ink">
                    {slide.title}
                  </h3>
                  {slide.lines.map((line) => (
                    <p key={line} className="mt-2 text-body text-muted">
                      {line}
                    </p>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="mt-5 flex items-center justify-between">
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

        {/* Arrows hidden on touch (no hover, and swipe already works). */}
        <div className="hidden items-center gap-2 sm:flex">
          <CarouselArrow direction="prev" onClick={() => emblaApi?.scrollPrev()} />
          <CarouselArrow direction="next" onClick={() => emblaApi?.scrollNext()} />
        </div>
      </div>
    </div>
  );
}

function CarouselArrow({
  direction,
  onClick,
}: {
  direction: 'prev' | 'next';
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={direction === 'prev' ? 'Previous slide' : 'Next slide'}
      className="flex size-9 items-center justify-center rounded-full border-[1.5px] border-line bg-card text-muted transition-colors hover:border-blue hover:text-blue-ink"
    >
      {direction === 'prev' ? (
        <ChevronLeft className="size-4" aria-hidden="true" />
      ) : (
        <ChevronRight className="size-4" aria-hidden="true" />
      )}
    </button>
  );
}
