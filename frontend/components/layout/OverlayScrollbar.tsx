'use client';

import { useEffect, useRef, useState } from 'react';

import { cn } from '@/lib/utils/cn';

const EDGE_MARGIN_PX = 12;
const MIN_THUMB_PX = 92; // ~1 inch at 96 DPI
const MAX_THUMB_PX = 140; // ~1.46 inches at 96 DPI
const IDLE_HIDE_MS = 2500;
const RIGHT_EDGE_REVEAL_PX = 18;

/**
 * Floating auto-hiding vertical overlay scrollbar (~1–1.5 in tall pill) that
 * replaces the clunky native full-height browser scrollbar chrome. Appears
 * when scrolling or approaching the right window edge and fades out cleanly
 * after ~2.5s of inactivity.
 */
export function OverlayScrollbar() {
  const [thumb, setThumb] = useState({
    top: EDGE_MARGIN_PX,
    height: 112,
    visible: false,
    active: false,
  });

  const rafRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const hoveringRef = useRef(false);
  const draggingRef = useRef(false);
  const dragStartYRef = useRef(0);
  const dragStartScrollTopRef = useRef(0);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const scheduleHide = () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
      hideTimerRef.current = window.setTimeout(() => {
        if (hoveringRef.current || draggingRef.current) return;
        setThumb((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      }, IDLE_HIDE_MS);
    };

    const scheduleMeasure = (reveal: boolean) => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        const doc = document.documentElement;
        const scrollH = Math.max(doc.scrollHeight, document.body?.scrollHeight ?? 0);
        const winH = window.innerHeight;
        const maxScroll = scrollH - winH;

        if (maxScroll <= 4) {
          setThumb((prev) =>
            prev.visible || prev.active ? { ...prev, visible: false, active: false } : prev,
          );
          return;
        }

        const tbOffset = doc.dataset.desktopTitlebar === '1' ? 32 : 0;
        const topMargin = tbOffset + EDGE_MARGIN_PX;
        const trackH = Math.max(120, winH - topMargin - EDGE_MARGIN_PX);
        const rawHeight = (winH / scrollH) * trackH;
        const height = Math.round(Math.max(MIN_THUMB_PX, Math.min(MAX_THUMB_PX, rawHeight)));
        const progress = Math.max(0, Math.min(1, window.scrollY / maxScroll));
        const top = Math.round(topMargin + progress * (trackH - height));

        setThumb((prev) => ({
          top,
          height,
          active: prev.active,
          visible: reveal || hoveringRef.current || draggingRef.current || prev.visible,
        }));
      });
    };

    const onScroll = () => {
      scheduleMeasure(true);
      scheduleHide();
    };

    const onResize = () => {
      scheduleMeasure(false);
    };

    const onPointerMoveWindow = (e: PointerEvent) => {
      if (draggingRef.current) return;
      if (window.innerWidth - e.clientX <= RIGHT_EDGE_REVEAL_PX) {
        scheduleMeasure(true);
        scheduleHide();
      }
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('pointermove', onPointerMoveWindow, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && document.body) {
      resizeObserver = new ResizeObserver(() => scheduleMeasure(false));
      resizeObserver.observe(document.body);
    }

    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointerMoveWindow);
      resizeObserver?.disconnect();
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    dragStartYRef.current = e.clientY;
    dragStartScrollTopRef.current = window.scrollY;
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    setThumb((prev) => ({ ...prev, active: true, visible: true }));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const doc = document.documentElement;
    const scrollH = Math.max(doc.scrollHeight, document.body?.scrollHeight ?? 0);
    const maxScroll = Math.max(1, scrollH - window.innerHeight);
    const tbOffset = doc.dataset.desktopTitlebar === '1' ? 32 : 0;
    const trackRange = Math.max(
      1,
      window.innerHeight - (tbOffset + EDGE_MARGIN_PX) - EDGE_MARGIN_PX - thumb.height,
    );
    const deltaRatio = (e.clientY - dragStartYRef.current) / trackRange;
    window.scrollTo({
      top: Math.max(0, Math.min(maxScroll, dragStartScrollTopRef.current + deltaRatio * maxScroll)),
      behavior: 'instant' as ScrollBehavior,
    });
  };

  const endDrag = () => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setThumb((prev) => ({ ...prev, active: false }));
    if (!hoveringRef.current) {
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = window.setTimeout(() => {
        if (!hoveringRef.current && !draggingRef.current) {
          setThumb((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        }
      }, IDLE_HIDE_MS);
    }
  };

  return (
    <div
      aria-hidden="true"
      onPointerEnter={() => {
        hoveringRef.current = true;
        if (hideTimerRef.current !== null) {
          window.clearTimeout(hideTimerRef.current);
          hideTimerRef.current = null;
        }
        setThumb((prev) => (prev.visible ? prev : { ...prev, visible: true }));
      }}
      onPointerLeave={() => {
        hoveringRef.current = false;
        if (!draggingRef.current) {
          if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
          hideTimerRef.current = window.setTimeout(() => {
            if (!hoveringRef.current && !draggingRef.current) {
              setThumb((prev) => (prev.visible ? { ...prev, visible: false } : prev));
            }
          }, IDLE_HIDE_MS);
        }
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      style={{
        top: `${thumb.top}px`,
        height: `${thumb.height}px`,
      }}
      className={cn(
        'fixed right-1.5 z-50 select-none touch-none rounded-full transition-[opacity,width,background-color] duration-300',
        'cursor-grab active:cursor-grabbing shadow-xs',
        thumb.active
          ? 'w-[9px] bg-blue/85'
          : 'w-[6px] bg-muted/55 hover:w-[9px] hover:bg-blue/80',
        thumb.visible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none',
      )}
    />
  );
}
