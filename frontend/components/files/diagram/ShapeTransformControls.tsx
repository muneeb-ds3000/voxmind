'use client';

import { NodeResizeControl, ResizeControlVariant } from '@xyflow/react';
import { RotateCw } from 'lucide-react';
import { type CSSProperties, type PointerEvent as ReactPointerEvent, useState } from 'react';

const LINE_POSITIONS = ['top', 'right', 'bottom', 'left'] as const;

const HANDLE_POSITIONS = [
  'top-left',
  'top',
  'top-right',
  'left',
  'right',
  'bottom-left',
  'bottom',
  'bottom-right',
] as const;

interface ShapeTransformControlsProps {
  isVisible: boolean;
  minWidth?: number;
  minHeight?: number;
  keepAspectRatio?: boolean;
  allowRotate?: boolean;
  rotation?: number;
  onRotate?: (nextDeg: number) => void;
}

const HANDLE_STYLE: CSSProperties = {
  width: 9,
  height: 9,
  borderRadius: '9999px',
  backgroundColor: '#29b6f6',
  border: '1.5px solid #ffffff',
  boxShadow: '0 1px 3px rgba(0, 0, 0, 0.35)',
  zIndex: 35,
};

const LINE_STYLE: CSSProperties = {
  borderColor: '#3b82f6',
  borderStyle: 'dashed',
};

/**
 * Draw.io-style 8-point stretch handles (4 corners + 4 mid-edge points) paired
 * with an interactive circular top-right rotation handle (`↻`).
 */
export function ShapeTransformControls({
  isVisible,
  minWidth = 24,
  minHeight = 20,
  keepAspectRatio = false,
  allowRotate = false,
  rotation = 0,
  onRotate,
}: ShapeTransformControlsProps) {
  const [rotatingDeg, setRotatingDeg] = useState<number | null>(null);

  if (!isVisible) return null;

  const startRotateDrag = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!onRotate || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);

    const nodeEl = target.closest('.react-flow__node') as HTMLElement | null;
    const rect = nodeEl?.getBoundingClientRect();
    const cx = rect ? rect.left + rect.width / 2 : e.clientX;
    const cy = rect ? rect.top + rect.height / 2 : e.clientY;
    const startAngle = Math.atan2(e.clientY - cy, e.clientX - cx);
    const baseRotation = rotation || 0;
    setRotatingDeg(Math.round(baseRotation));

    const normalizeAngle = (deg: number) => {
      let d = Math.round(deg) % 360;
      if (d > 180) d -= 360;
      if (d <= -180) d += 360;
      return d;
    };

    const onMove = (ev: PointerEvent) => {
      const currAngle = Math.atan2(ev.clientY - cy, ev.clientX - cx);
      let deltaDeg = ((currAngle - startAngle) * 180) / Math.PI;
      let nextDeg = normalizeAngle(baseRotation + deltaDeg);
      if (ev.shiftKey) {
        nextDeg = normalizeAngle(Math.round(nextDeg / 15) * 15);
      } else if (Math.abs(deltaDeg) > 360) {
        deltaDeg = deltaDeg % 360;
        nextDeg = normalizeAngle(baseRotation + deltaDeg);
      }
      setRotatingDeg(nextDeg);
      onRotate(nextDeg);
    };

    const onUp = () => {
      setRotatingDeg(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <>
      {LINE_POSITIONS.map((pos) => (
        <NodeResizeControl
          key={`line-${pos}`}
          variant={ResizeControlVariant.Line}
          position={pos}
          minWidth={minWidth}
          minHeight={minHeight}
          keepAspectRatio={keepAspectRatio}
          style={LINE_STYLE}
          className="vm-resize-line"
        />
      ))}

      {HANDLE_POSITIONS.map((pos) => (
        <NodeResizeControl
          key={`handle-${pos}`}
          variant={ResizeControlVariant.Handle}
          position={pos}
          minWidth={minWidth}
          minHeight={minHeight}
          keepAspectRatio={keepAspectRatio}
          style={HANDLE_STYLE}
          className="vm-resize-handle"
        />
      ))}

      {allowRotate && onRotate && (
        <div className="nodrag nopan pointer-events-auto absolute -right-5 -top-5 z-40 flex items-center gap-1">
          <button
            type="button"
            onPointerDown={startRotateDrag}
            onDoubleClick={(e) => {
              e.stopPropagation();
              onRotate(0);
            }}
            title="Drag to rotate (Shift snaps 15° · Double-click to reset)"
            aria-label="Rotate shape"
            className="flex size-5 cursor-grab items-center justify-center rounded-full border border-blue/50 bg-card text-blue-ink shadow-sm transition-transform hover:scale-110 active:cursor-grabbing"
          >
            <RotateCw className="size-3" aria-hidden="true" />
          </button>
          {rotatingDeg !== null && (
            <span className="pointer-events-none rounded bg-card/95 px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-blue-ink shadow-xs ring-1 ring-blue/40">
              {rotatingDeg}°
            </span>
          )}
        </div>
      )}
    </>
  );
}
