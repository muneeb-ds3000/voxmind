'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowUp } from 'lucide-react';
import { cn } from '@/lib/utils/cn';

/**
 * Floating "Back to top" button shown once the user scrolls past `threshold` px.
 * Positioned neatly above the bottom-right FloatingCompanionCopilot orb so it
 * never overlaps the companion widget or the centered AudioDock.
 */
export function ScrollToTopButton({
  threshold = 420,
  hidden = false,
  className,
}: {
  threshold?: number;
  hidden?: boolean;
  className?: string;
}) {
  const [visible, setVisible] = useState(false);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => {
      rafRef.current = null;
      const next = window.scrollY > threshold;
      setVisible((prev) => (prev === next ? prev : next));
    };
    const onScroll = () => {
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(sync);
    };
    sync();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [threshold]);

  const show = visible && !hidden;

  return (
    <button
      type="button"
      onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
      aria-label="Scroll back to top of document"
      title="Back to top"
      aria-hidden={!show}
      tabIndex={show ? 0 : -1}
      className={cn(
        'fixed bottom-[112px] right-7 z-30 inline-flex items-center gap-1.5 rounded-full border-[1.5px] border-line bg-card/95 px-3 py-2 text-caption font-semibold text-ink shadow-md backdrop-blur-sm transition-all duration-200 hover:border-blue/50 hover:bg-blue-wash/50 hover:text-blue-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue',
        show
          ? 'translate-y-0 opacity-100'
          : 'pointer-events-none translate-y-2 opacity-0',
        className,
      )}
    >
      <ArrowUp className="size-3.5" aria-hidden="true" />
      <span>Top</span>
    </button>
  );
}
