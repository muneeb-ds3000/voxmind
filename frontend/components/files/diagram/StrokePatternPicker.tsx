'use client';

import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { DiagramStrokePattern } from '@/lib/api/endpoints';
import { STROKE_PATTERN_OPTIONS } from '@/lib/diagram/strokePatterns';
import { cn } from '@/lib/utils/cn';

interface StrokePatternPickerProps {
  value?: DiagramStrokePattern;
  ariaLabel?: string;
  onChange: (next: DiagramStrokePattern) => void;
}

/**
 * Draw.io-style visual 8-pattern stroke selector (solid, tight/medium/long dashes,
 * dash-dot, fine/standard/wide dots) with live SVG horizontal line previews.
 */
export function StrokePatternPicker({
  value = 'solid',
  ariaLabel = 'Line pattern',
  onChange,
}: StrokePatternPickerProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 170,
  });

  const active =
    STROKE_PATTERN_OPTIONS.find((opt) => opt.value === value) ??
    STROKE_PATTERN_OPTIONS[0];

  const openPopover = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      const popW = Math.max(176, rect.width);
      const popH = STROKE_PATTERN_OPTIONS.length * 32 + 12;
      const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.left));
      const top =
        rect.bottom + 4 + popH > window.innerHeight
          ? Math.max(8, rect.top - popH - 4)
          : rect.bottom + 4;
      setPos({ top, left, width: popW });
    }
    setOpen((v) => !v);
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (triggerRef.current?.contains(t) || popoverRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-expanded={open}
        title={active.label}
        onClick={openPopover}
        className="flex h-7 w-full items-center justify-between gap-1.5 rounded-md border border-line bg-card px-2 py-1 text-ink transition-colors hover:border-blue/50"
      >
        <svg viewBox="0 0 88 10" className="h-2.5 flex-1 text-ink" aria-hidden="true">
          <line
            x1="2"
            y1="5"
            x2="86"
            y2="5"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="butt"
            strokeDasharray={active.dashArray}
          />
        </svg>
        <ChevronDown className="size-3 shrink-0 text-muted" aria-hidden="true" />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            role="listbox"
            aria-label={ariaLabel}
            style={{ top: pos.top, left: pos.left, width: pos.width }}
            className="fixed z-[90] rounded-lg border border-line bg-card p-1 shadow-xl"
          >
            {STROKE_PATTERN_OPTIONS.map((opt) => {
              const isSelected = opt.value === active.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  title={opt.label}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors',
                    isSelected
                      ? 'bg-blue-wash/75 text-blue-ink'
                      : 'text-ink hover:bg-paper-alt',
                  )}
                >
                  <Check
                    className={cn(
                      'size-3.5 shrink-0',
                      isSelected ? 'text-blue-ink opacity-100' : 'opacity-0',
                    )}
                    aria-hidden="true"
                  />
                  <svg viewBox="0 0 110 10" className="h-2.5 flex-1" aria-hidden="true">
                    <line
                      x1="2"
                      y1="5"
                      x2="108"
                      y2="5"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="butt"
                      strokeDasharray={opt.dashArray}
                    />
                  </svg>
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
