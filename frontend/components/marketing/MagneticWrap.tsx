'use client';

/**
 * Magnetic spring attraction powered by GSAP `quickTo`.
 *
 * Uses zero React re-renders during pointer movement and disables itself cleanly
 * on coarse/touch pointers or when reduced motion is enabled.
 */

import gsap from 'gsap';
import { useEffect, useRef } from 'react';

import { useMotionDisabled } from '@/components/ui/Motion';
import { cn } from '@/lib/utils/cn';

export function MagneticWrap({
  children,
  strength = 0.28,
  maxOffset = 10,
  className,
}: {
  children: React.ReactNode;
  strength?: number;
  maxOffset?: number;
  className?: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const disabled = useMotionDisabled();

  useEffect(() => {
    const el = wrapRef.current;
    if (disabled || !el || typeof window === 'undefined') return;
    if (!window.matchMedia('(pointer: fine)').matches) return;

    const xTo = gsap.quickTo(el, 'x', { duration: 0.42, ease: 'power3.out' });
    const yTo = gsap.quickTo(el, 'y', { duration: 0.42, ease: 'power3.out' });

    const onMove = (e: MouseEvent) => {
      const rect = el.getBoundingClientRect();
      const relX = e.clientX - (rect.left + rect.width / 2);
      const relY = e.clientY - (rect.top + rect.height / 2);
      const clampedX = Math.max(-maxOffset, Math.min(maxOffset, relX * strength));
      const clampedY = Math.max(-maxOffset, Math.min(maxOffset, relY * strength));
      xTo(clampedX);
      yTo(clampedY);
    };

    const onLeave = () => {
      xTo(0);
      yTo(0);
    };

    el.addEventListener('mousemove', onMove);
    el.addEventListener('mouseleave', onLeave);

    return () => {
      el.removeEventListener('mousemove', onMove);
      el.removeEventListener('mouseleave', onLeave);
      gsap.set(el, { clearProps: 'x,y' });
    };
  }, [disabled, strength, maxOffset]);

  return (
    <div
      ref={wrapRef}
      data-cursor="magnetic"
      className={cn('inline-block', className)}
    >
      {children}
    </div>
  );
}
