'use client';

import { NodeResizeControl, ResizeControlVariant, useReactFlow } from '@xyflow/react';
import { RotateCw } from 'lucide-react';
import { type CSSProperties, type PointerEvent as ReactPointerEvent, useState } from 'react';

import {
  computeRotatedResize,
  RESIZE_HANDLE_POSITIONS,
  type ResizeHandlePos,
  rotatedCursorForHandle,
} from '@/lib/diagram/rotatedResize';
import type { DiagramRFNode } from '@/lib/utils/diagramLayout';

const LINE_POSITIONS = ['top', 'right', 'bottom', 'left'] as const;

const HANDLE_COORDS: Record<ResizeHandlePos, { left: string; top: string }> = {
  'top-left': { left: '0%', top: '0%' },
  top: { left: '50%', top: '0%' },
  'top-right': { left: '100%', top: '0%' },
  left: { left: '0%', top: '50%' },
  right: { left: '100%', top: '50%' },
  'bottom-left': { left: '0%', top: '100%' },
  bottom: { left: '50%', top: '100%' },
  'bottom-right': { left: '100%', top: '100%' },
};

interface ShapeTransformControlsProps {
  nodeId?: string;
  width?: number;
  height?: number;
  isVisible: boolean;
  minWidth?: number;
  minHeight?: number;
  keepAspectRatio?: boolean;
  allowRotate?: boolean;
  rotation?: number;
  onRotate?: (nextDeg: number) => void;
  onResizeRotated?: (
    nextPos: { x: number; y: number },
    nextSize: { width: number; height: number },
  ) => void;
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
 * with a spaced-out circular top-right rotation handle (`↻`). When `rotation !== 0`,
 * the entire dashed bounding outline, stretch handles, and rotate button rotate
 * identically with the shape while preserving anchored world resizing.
 */
export function ShapeTransformControls({
  nodeId,
  width,
  height,
  isVisible,
  minWidth = 24,
  minHeight = 20,
  keepAspectRatio = false,
  allowRotate = false,
  rotation = 0,
  onRotate,
  onResizeRotated,
}: ShapeTransformControlsProps) {
  const { getNode, getZoom } = useReactFlow<DiagramRFNode>();
  const [rotatingDeg, setRotatingDeg] = useState<number | null>(null);

  if (!isVisible) return null;

  const normalizedRot = ((rotation % 360) + 360) % 360;
  const isRotatedMode = normalizedRot !== 0 && Boolean(nodeId) && Boolean(onResizeRotated);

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

  const startRotatedHandleDrag = (
    handle: ResizeHandlePos,
    e: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    if (!nodeId || !onResizeRotated || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);

    const rfNode = getNode(nodeId);
    const startX = rfNode?.position.x ?? 0;
    const startY = rfNode?.position.y ?? 0;
    const startW = rfNode?.measured?.width ?? rfNode?.width ?? width ?? 140;
    const startH = rfNode?.measured?.height ?? rfNode?.height ?? height ?? 80;
    const startClientX = e.clientX;
    const startClientY = e.clientY;

    const onMove = (ev: PointerEvent) => {
      const zoom = Math.max(0.05, getZoom());
      const dxWorld = (ev.clientX - startClientX) / zoom;
      const dyWorld = (ev.clientY - startClientY) / zoom;
      const next = computeRotatedResize({
        x: startX,
        y: startY,
        width: startW,
        height: startH,
        rotationDeg: rotation,
        handle,
        dxWorld,
        dyWorld,
        minWidth,
        minHeight,
        keepAspectRatio: keepAspectRatio || ev.shiftKey,
      });
      onResizeRotated(
        { x: next.x, y: next.y },
        { width: next.width, height: next.height },
      );
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const rotateButton = allowRotate && onRotate && (
    <div className="nodrag nopan pointer-events-auto absolute -right-9 -top-9 z-40 flex items-center gap-1">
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
        <span
          style={rotation !== 0 ? { transform: `rotate(${-rotation}deg)` } : undefined}
          className="pointer-events-none rounded bg-card/95 px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-blue-ink shadow-xs ring-1 ring-blue/40"
        >
          {rotatingDeg}°
        </span>
      )}
    </div>
  );

  if (isRotatedMode) {
    return (
      <div
        style={{
          transform: `rotate(${rotation}deg)`,
          transformOrigin: 'center center',
        }}
        className="pointer-events-none absolute inset-0 z-30 border border-dashed border-[#3b82f6]"
      >
        {RESIZE_HANDLE_POSITIONS.map((pos) => (
          <button
            key={pos}
            type="button"
            aria-label={`Resize ${pos}`}
            onPointerDown={(e) => startRotatedHandleDrag(pos, e)}
            style={{
              ...HANDLE_STYLE,
              position: 'absolute',
              left: HANDLE_COORDS[pos].left,
              top: HANDLE_COORDS[pos].top,
              transform: 'translate(-50%, -50%)',
              cursor: rotatedCursorForHandle(pos, rotation),
            }}
            className="nodrag nopan pointer-events-auto"
          />
        ))}
        {rotateButton}
      </div>
    );
  }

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

      {RESIZE_HANDLE_POSITIONS.map((pos) => (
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

      {rotateButton}
    </>
  );
}
