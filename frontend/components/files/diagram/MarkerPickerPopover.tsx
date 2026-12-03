'use client';

import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  getMarkerLabel,
  MARKER_CATALOG,
  renderMarkerGlyphSvg,
} from '@/components/files/diagram/lineMarkers';
import type { DiagramEdgeMarkerKind } from '@/lib/api/endpoints';
import { cn } from '@/lib/utils/cn';

interface MarkerPickerPopoverProps {
  value: DiagramEdgeMarkerKind;
  direction: 'start' | 'end';
  ariaLabel: string;
  onChange: (next: DiagramEdgeMarkerKind) => void;
}

/**
 * Draw.io-style compact visual Start/End line marker picker:
 * trigger displays only the crisp endpoint glyph (name on hover); clicking opens
 * a 6-column x 6-row icon grid portal with live hover name preview.
 */
export function MarkerPickerPopover({
  value,
  direction,
  ariaLabel,
  onChange,
}: MarkerPickerPopoverProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [hoveredLabel, setHoveredLabel] = useState<string | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  const normalizedValue: DiagramEdgeMarkerKind =
    value === 'crowfoot' ? 'crow_one_many' : value;
  const activeLabel = getMarkerLabel(normalizedValue);

  const openPopover = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      const popW = 248;
      const popH = 264;
      const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.right - popW));
      const top =
        rect.bottom + 4 + popH > window.innerHeight
          ? Math.max(8, rect.top - popH - 4)
          : rect.bottom + 4;
      setPos({ top, left });
    }
    setHoveredLabel(null);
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
        title={activeLabel}
        onClick={openPopover}
        className="flex h-7 w-full items-center justify-between gap-1.5 rounded-md border border-line bg-card px-2 py-1 text-ink transition-colors hover:border-blue/50"
      >
        <span className="flex items-center text-ink">
          {renderMarkerGlyphSvg(normalizedValue, direction, 'h-4 w-8')}
        </span>
        <ChevronDown className="size-3 shrink-0 text-muted" aria-hidden="true" />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            role="listbox"
            aria-label={ariaLabel}
            style={{ top: pos.top, left: pos.left }}
            className="fixed z-[90] w-[248px] rounded-xl border border-line bg-card p-2 shadow-2xl"
          >
            <div className="grid grid-cols-6 gap-1">
              {MARKER_CATALOG.map((item) => {
                const selected = item.value === normalizedValue;
                return (
                  <button
                    key={item.value}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    title={item.label}
                    aria-label={item.label}
                    onMouseEnter={() => setHoveredLabel(item.label)}
                    onMouseLeave={() => setHoveredLabel(null)}
                    onFocus={() => setHoveredLabel(item.label)}
                    onClick={() => {
                      onChange(item.value);
                      setOpen(false);
                    }}
                    className={cn(
                      'flex h-8 w-full items-center justify-center rounded-md border transition-colors',
                      selected
                        ? 'border-blue bg-blue-wash/80 text-blue-ink'
                        : 'border-transparent text-ink hover:border-line hover:bg-paper-alt',
                    )}
                  >
                    {renderMarkerGlyphSvg(item.value, direction, 'h-4 w-7')}
                  </button>
                );
              })}
            </div>
            <div className="mt-1.5 truncate border-t border-line/70 pt-1.5 text-center text-[10.5px] font-medium text-muted">
              {hoveredLabel ?? activeLabel}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
