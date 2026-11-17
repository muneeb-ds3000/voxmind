'use client';

/**
 * Kinetic typography & scroll-storytelling primitives for Option A
 * (Warm Editorial Living Paper).
 *
 * Masked line reveals animate inner spans inside `overflow-hidden` wrappers
 * without leaving residual CSS transforms on ancestor layouts, preserving
 * `position: sticky` everywhere downstream.
 */

import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useEffect, useRef } from 'react';

import { useMotionDisabled } from '@/components/ui/Motion';
import { cn } from '@/lib/utils/cn';

gsap.registerPlugin(ScrollTrigger, useGSAP);

interface KineticHeadlineProps {
  lines: readonly string[];
  as?: 'h1' | 'h2' | 'p';
  className?: string;
  lineClassName?: string;
  delay?: number;
  scrollTrigger?: boolean;
}

export function KineticHeadline({
  lines,
  as: Tag = 'h1',
  className,
  lineClassName,
  delay = 0,
  scrollTrigger = false,
}: KineticHeadlineProps) {
  const containerRef = useRef<HTMLHeadingElement>(null);
  const disabled = useMotionDisabled();

  useGSAP(
    () => {
      if (disabled || !containerRef.current) return;
      const targets = containerRef.current.querySelectorAll<HTMLElement>(
        '[data-kinetic-line]',
      );
      if (targets.length === 0) return;

      gsap.fromTo(
        targets,
        { yPercent: 108 },
        {
          yPercent: 0,
          duration: 0.72,
          stagger: 0.085,
          delay,
          ease: 'power4.out',
          clearProps: 'transform',
          ...(scrollTrigger
            ? {
                scrollTrigger: {
                  trigger: containerRef.current,
                  start: 'top 95%',
                  once: true,
                },
              }
            : {}),
        },
      );
    },
    { scope: containerRef, dependencies: [disabled, delay, scrollTrigger] },
  );

  return (
    <Tag ref={containerRef} className={className}>
      {lines.map((line, i) => (
        <span
          key={`${i}-${line}`}
          className={cn('block overflow-hidden pb-[0.06em] -mb-[0.06em]', lineClassName)}
        >
          <span data-kinetic-line className="block will-change-transform">
            {line}
          </span>
        </span>
      ))}
    </Tag>
  );
}

/**
 * Subtle editorial hairline progress bar across the top of `(public)` pages,
 * scrubbed directly on GPU `scaleX` with zero React state updates.
 */
export function ScrollProgressBar() {
  const barRef = useRef<HTMLDivElement>(null);
  const disabled = useMotionDisabled();

  useEffect(() => {
    if (disabled || !barRef.current || typeof window === 'undefined') return;

    const bar = barRef.current;
    const tween = gsap.to(bar, {
      scaleX: 1,
      ease: 'none',
      scrollTrigger: {
        trigger: document.documentElement,
        start: 'top top',
        end: 'bottom bottom',
        scrub: 0.15,
      },
    });

    return () => {
      tween.scrollTrigger?.kill();
      tween.kill();
    };
  }, [disabled]);

  if (disabled) return null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed left-0 right-0 top-0 z-50 h-[2.5px] bg-transparent"
    >
      <div
        ref={barRef}
        className="h-full w-full origin-left scale-x-0 bg-gradient-to-r from-blue via-mint to-sunny"
      />
    </div>
  );
}
