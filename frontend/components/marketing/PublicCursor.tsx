'use client';

/**
 * Subtle editorial trailing pointer ring for `(public)` desktop routes.
 *
 * Never hides the native OS cursor so precision & accessibility remain intact,
 * runs purely via `gsap.quickTo` with zero React re-renders, and collapses on
 * touch screens or reduced-motion settings.
 */

import gsap from 'gsap';
import { useEffect, useRef } from 'react';

import { useMotionDisabled } from '@/components/ui/Motion';

export function PublicCursor() {
  const ringRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const disabled = useMotionDisabled();

  useEffect(() => {
    const ring = ringRef.current;
    if (disabled || !ring || typeof window === 'undefined') return;
    if (!window.matchMedia('(pointer: fine)').matches) return;

    const xTo = gsap.quickTo(ring, 'x', { duration: 0.34, ease: 'power3.out' });
    const yTo = gsap.quickTo(ring, 'y', { duration: 0.34, ease: 'power3.out' });
    let visible = false;
    let activeMode: 'default' | 'interactive' | 'xray' = 'default';
    const lastPointer = { x: -100, y: -100 };

    const applyMode = (mode: 'default' | 'interactive' | 'xray') => {
      if (activeMode === mode) return;
      activeMode = mode;
      if (mode === 'xray') {
        gsap.to(ring, {
          scale: 2.05,
          borderColor: 'rgba(77, 150, 255, 0.72)',
          backgroundColor: 'rgba(77, 150, 255, 0.12)',
          duration: 0.24,
          ease: 'power2.out',
        });
        if (labelRef.current) {
          labelRef.current.textContent = 'INSPECT';
          gsap.to(labelRef.current, { opacity: 1, duration: 0.18 });
        }
      } else if (mode === 'interactive') {
        gsap.to(ring, {
          scale: 1.45,
          borderColor: 'rgba(77, 150, 255, 0.58)',
          backgroundColor: 'rgba(77, 150, 255, 0.08)',
          duration: 0.2,
          ease: 'power2.out',
        });
        if (labelRef.current) {
          gsap.to(labelRef.current, { opacity: 0, duration: 0.12 });
        }
      } else {
        gsap.to(ring, {
          scale: 1,
          borderColor: 'rgba(42, 42, 50, 0.26)',
          backgroundColor: 'rgba(255, 253, 247, 0)',
          duration: 0.22,
          ease: 'power2.out',
        });
        if (labelRef.current) {
          gsap.to(labelRef.current, { opacity: 0, duration: 0.12 });
        }
      }
    };

    const evaluateTarget = (target: HTMLElement | null) => {
      if (!target) {
        applyMode('default');
        return;
      }
      if (target.closest('[data-cursor="xray"]')) {
        applyMode('xray');
      } else if (
        target.closest('a, button, [role="tab"], [data-cursor="magnetic"]')
      ) {
        applyMode('interactive');
      } else {
        applyMode('default');
      }
    };

    const onMove = (e: MouseEvent) => {
      lastPointer.x = e.clientX;
      lastPointer.y = e.clientY;
      if (!visible) {
        visible = true;
        gsap.set(ring, { x: e.clientX, y: e.clientY });
        gsap.to(ring, { opacity: 1, duration: 0.2 });
      }
      xTo(e.clientX);
      yTo(e.clientY);
      evaluateTarget(e.target as HTMLElement | null);
    };

    const onScroll = () => {
      if (!visible) return;
      const el = document.elementFromPoint(
        lastPointer.x,
        lastPointer.y,
      ) as HTMLElement | null;
      evaluateTarget(el);
    };

    const onLeave = () => {
      visible = false;
      gsap.to(ring, { opacity: 0, duration: 0.2 });
    };

    window.addEventListener('mousemove', onMove, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    document.documentElement.addEventListener('mouseleave', onLeave);

    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('scroll', onScroll);
      document.documentElement.removeEventListener('mouseleave', onLeave);
    };
  }, [disabled]);

  if (disabled) return null;

  return (
    <div
      ref={ringRef}
      aria-hidden="true"
      className="pointer-events-none fixed left-0 top-0 z-[60] hidden -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-[1.5px] opacity-0 md:flex"
      style={{
        width: 28,
        height: 28,
        borderColor: 'rgba(42, 42, 50, 0.26)',
      }}
    >
      <span
        ref={labelRef}
        className="font-mono text-[6px] font-bold tracking-wider text-blue-ink opacity-0"
      />
    </div>
  );
}
