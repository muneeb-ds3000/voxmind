'use client';

/**
 * Floating Moveable AI Companion Copilot Widget (§12.26).
 *
 * Replaces static toolbar triggers with an interactive, moveable on-screen Companion avatar.
 * Users can freely drag and place it anywhere on screen.
 * Clicking the Companion opens or toggles the floating Ask & Refine Copilot studio.
 */

import { useState, useRef, useEffect, useSyncExternalStore } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Sparkles } from 'lucide-react';
import { Companion, type CompanionMood } from '@/components/companion/Companion';
import { cn } from '@/lib/utils/cn';

const subscribeEmpty = () => () => {};

export interface FloatingCompanionCopilotProps {
  isOpen: boolean;
  onClick: () => void;
  mood?: CompanionMood;
  hasRevisions?: boolean;
  className?: string;
}

const DRAG_THRESHOLD_PX = 6;
const WIDGET_SIZE = 64;

export function FloatingCompanionCopilot({
  isOpen,
  onClick,
  mood = 'idle',
  hasRevisions = false,
  className,
}: FloatingCompanionCopilotProps) {
  const [pos, setPos] = useState<{ x: number; y: number }>(() => {
    if (typeof window === 'undefined') return { x: 0, y: 0 };
    return {
      x: Math.max(16, window.innerWidth - WIDGET_SIZE - 28),
      y: Math.max(80, window.innerHeight - WIDGET_SIZE - 36),
    };
  });
  const mounted = useSyncExternalStore(
    subscribeEmpty,
    () => true,
    () => false,
  );
  const [isHovered, setIsHovered] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const dragStartRef = useRef<{
    startX: number;
    startY: number;
    initialPosX: number;
    initialPosY: number;
    hasMoved: boolean;
  } | null>(null);

  // Keep position clamped within viewport bounds on resize
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const clampToViewport = () => {
      setPos((prev) => {
        const maxX = Math.max(16, window.innerWidth - WIDGET_SIZE - 16);
        const maxY = Math.max(76, window.innerHeight - WIDGET_SIZE - 16);
        return {
          x: Math.min(prev.x, maxX),
          y: Math.min(prev.y, maxY),
        };
      });
    };

    const rafId = window.requestAnimationFrame(clampToViewport);
    window.addEventListener('resize', clampToViewport);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', clampToViewport);
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Only primary button
    if (e.button !== 0) return;

    dragStartRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      initialPosX: pos.x,
      initialPosY: pos.y,
      hasMoved: false,
    };

    const handlePointerMove = (moveEvent: PointerEvent) => {
      if (!dragStartRef.current) return;

      const dx = moveEvent.clientX - dragStartRef.current.startX;
      const dy = moveEvent.clientY - dragStartRef.current.startY;
      const distance = Math.hypot(dx, dy);

      if (distance > DRAG_THRESHOLD_PX) {
        dragStartRef.current.hasMoved = true;
        setIsDragging(true);

        const maxX = Math.max(12, window.innerWidth - WIDGET_SIZE - 12);
        const maxY = Math.max(72, window.innerHeight - WIDGET_SIZE - 16);

        const nextX = Math.max(
          12,
          Math.min(maxX, dragStartRef.current.initialPosX + dx),
        );
        const nextY = Math.max(
          72,
          Math.min(maxY, dragStartRef.current.initialPosY + dy),
        );

        setPos({ x: nextX, y: nextY });
      }
    };

    const handlePointerUp = () => {
      const moved = dragStartRef.current?.hasMoved ?? false;
      dragStartRef.current = null;
      setIsDragging(false);

      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);

      // If user barely moved cursor, it counts as a click
      if (!moved) {
        onClick();
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

  if (!mounted) return null;

  return (
    <div
      style={{
        transform: `translate3d(${pos.x}px, ${pos.y}px, 0)`,
      }}
      className={cn(
        'fixed top-0 left-0 z-30 select-none touch-none',
        className,
      )}
    >
      <div
        onPointerDown={handlePointerDown}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        className={cn(
          'group relative flex size-16 items-center justify-center rounded-full transition-shadow duration-200',
          isDragging ? 'cursor-grabbing scale-105' : 'cursor-grab hover:scale-105',
        )}
        title="VoxMind AI Companion · Drag anywhere or click to Ask & Refine"
      >
        {/* Ambient Halo & Active Status Ring */}
        <div
          className={cn(
            'absolute inset-0 rounded-full transition-all duration-300',
            isOpen
              ? 'ring-4 ring-blue/30 bg-blue-wash/40 shadow-lg shadow-blue/20'
              : 'border-[2px] border-blue/30 bg-card/95 shadow-xl backdrop-blur-md hover:border-blue hover:shadow-2xl',
          )}
        />

        {/* The Animated Companion Avatar */}
        <div className="relative z-10 flex items-center justify-center pointer-events-none">
          <Companion mood={mood} size="sm" />
        </div>

        {/* Small Active Badge indicator */}
        {hasRevisions && (
          <span className="absolute top-0 right-0 z-20 flex size-3.5 items-center justify-center rounded-full bg-blue text-white shadow-xs">
            <span className="size-1.5 rounded-full bg-white animate-pulse" />
          </span>
        )}

        {/* Hover / Tooltip Pill that follows the avatar */}
        <AnimatePresence>
          {(isHovered || isDragging) && (
            <motion.div
              initial={{ opacity: 0, y: 6, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.92 }}
              transition={{ duration: 0.14 }}
              className="pointer-events-none absolute -top-8 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full border border-line bg-card/95 px-2.5 py-0.5 text-[10px] font-semibold text-ink shadow-md backdrop-blur-sm"
            >
              <div className="flex items-center gap-1 text-blue-ink">
                <Sparkles className="size-3 text-sunny" />
                <span>{isOpen ? 'Close Copilot' : 'Ask & Refine'}</span>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
