'use client';

/**
 * Public route entry curtain transition (Layer 6).
 *
 * Uses CSS clip-path + opacity via GSAP (clearing clipPath on completion and
 * avoiding residual transforms so `ScrollTrigger` pinning and `position: sticky`
 * headers work reliably across Next.js 16 App Router navigations).
 */

import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { usePathname } from 'next/navigation';
import { useRef } from 'react';

import { useMotionDisabled } from '@/components/ui/Motion';

gsap.registerPlugin(useGSAP);

export default function PublicTemplate({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const disabled = useMotionDisabled();

  useGSAP(
    () => {
      if (disabled || !wrapperRef.current) return;
      gsap.fromTo(
        wrapperRef.current,
        {
          opacity: 0.01,
          clipPath: 'inset(0% 0% 4% 0%)',
        },
        {
          opacity: 1,
          clipPath: 'inset(0% 0% 0% 0%)',
          duration: 0.45,
          ease: 'power3.out',
          clearProps: 'clipPath,opacity',
        },
      );
    },
    { scope: wrapperRef, dependencies: [pathname, disabled] },
  );

  return <div ref={wrapperRef}>{children}</div>;
}
