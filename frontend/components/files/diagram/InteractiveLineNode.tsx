'use client';

import { useReactFlow } from '@xyflow/react';
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react';

import { renderLineMarkerDef } from '@/components/files/diagram/lineMarkers';
import type { DiagramNodeStyleProps } from '@/lib/api/endpoints';
import {
  type LinePoint,
  isInteractiveLineShape,
  normalizeLineBounds,
  quadraticControlFromMidpoint,
  resolveLineGeometry,
  snapAnglePoint,
} from '@/lib/diagram/lineGeometry';
import { getAbsoluteShapeContourPoints } from '@/lib/diagram/shapeBoundary';
import { getShapeDefinition } from '@/lib/diagram/shapeRegistry';
import { cn } from '@/lib/utils/cn';
import type { DiagramRFNode } from '@/lib/utils/diagramLayout';

interface InteractiveLineNodeProps {
  id: string;
  shapeId: string;
  width: number;
  height: number;
  selected: boolean;
  locked: boolean;
  eraserMarked: boolean;
  currentLabel: string;
  effectiveStroke: string;
  effectiveStrokeWidth: number;
  nodeOpacity: number;
  styleProps: DiagramNodeStyleProps;
  labelTextStyle: CSSProperties;
  onRename?: (nodeId: string, label: string) => void;
  onUpdateGeometry?: (
    nodeId: string,
    nextPosition: { x: number; y: number },
    nextSize: { width: number; height: number },
    stylePatch: Partial<DiagramNodeStyleProps>,
  ) => void;
  onUpdateStyle?: (nodeId: string, stylePatch: Partial<DiagramNodeStyleProps>) => void;
}

/**
 * Draw.io-style standalone directional line / arrow rendered inside a node
 * with 2 solid blue endpoint handles + 1 translucent middle curve handle.
 */
export function InteractiveLineNode({
  id,
  shapeId,
  width,
  height,
  selected,
  locked,
  eraserMarked,
  currentLabel,
  effectiveStroke,
  effectiveStrokeWidth,
  nodeOpacity,
  styleProps,
  labelTextStyle,
  onRename,
  onUpdateGeometry,
  onUpdateStyle,
}: InteractiveLineNodeProps) {
  const { getNode, getNodes, screenToFlowPosition } = useReactFlow<DiagramRFNode>();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(currentLabel);
  const [snappedEnd, setSnappedEnd] = useState<'start' | 'end' | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onOpenEdit = (ev: Event) => {
      const detail = (ev as CustomEvent<{ nodeId?: string }>).detail;
      if (detail?.nodeId === id && !locked) {
        setDraft(currentLabel);
        setEditing(true);
      }
    };
    window.addEventListener('voxmind:edit-diagram-node', onOpenEdit);
    return () => window.removeEventListener('voxmind:edit-diagram-node', onOpenEdit);
  }, [currentLabel, id, locked]);

  const geom = resolveLineGeometry(shapeId, width, height, styleProps);
  const midPt: LinePoint = geom.mid ?? {
    x: (geom.start.x + geom.end.x) / 2,
    y: (geom.start.y + geom.end.y) / 2,
  };
  const ctrlPt = geom.mid
    ? quadraticControlFromMidpoint(geom.start, geom.end, geom.mid)
    : null;

  const pathD = ctrlPt
    ? `M ${geom.start.x} ${geom.start.y} Q ${ctrlPt.x} ${ctrlPt.y} ${geom.end.x} ${geom.end.y}`
    : `M ${geom.start.x} ${geom.start.y} L ${geom.end.x} ${geom.end.y}`;

  const strokeDash =
    geom.strokePattern === 'dotted'
      ? '2 4'
      : geom.strokePattern === 'dashed'
        ? '7 5'
        : undefined;
  const strokeColor =
    effectiveStroke === 'none'
      ? 'var(--ink)'
      : selected && !styleProps.strokeColor
        ? '#3b82f6'
        : effectiveStroke;
  const strokeW = Math.max(2, effectiveStrokeWidth);

  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '');
  const markerStartId = `vm-ln-ms-${safeId}`;
  const markerEndId = `vm-ln-me-${safeId}`;

  const commitRename = () => {
    setEditing(false);
    const nextVal = draft.trim();
    if (nextVal !== currentLabel && onRename) {
      onRename(id, nextVal);
    }
  };

  const getNodeAbsoluteOrigin = (): LinePoint => {
    const rfNode = getNode(id);
    if (!rfNode) return { x: 0, y: 0 };
    let ox = rfNode.position.x;
    let oy = rfNode.position.y;
    let pid = rfNode.parentId;
    let guard = 0;
    while (pid && guard < 6) {
      const parent = getNode(pid);
      if (!parent) break;
      ox += parent.position.x;
      oy += parent.position.y;
      pid = parent.parentId;
      guard++;
    }
    return { x: ox, y: oy };
  };

  const getParentOrigin = (): LinePoint => {
    const rfNode = getNode(id);
    if (!rfNode?.parentId) return { x: 0, y: 0 };
    const abs = getNodeAbsoluteOrigin();
    return { x: abs.x - rfNode.position.x, y: abs.y - rfNode.position.y };
  };

  const startHandleDrag = (
    kind: 'start' | 'end' | 'mid',
    e: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    if (locked || e.button !== 0 || !onUpdateGeometry) return;
    e.stopPropagation();
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);

    const origin = getNodeAbsoluteOrigin();
    const parentOrigin = getParentOrigin();
    const fixedAbsStart: LinePoint = { x: origin.x + geom.start.x, y: origin.y + geom.start.y };
    const fixedAbsEnd: LinePoint = { x: origin.x + geom.end.x, y: origin.y + geom.end.y };
    const fixedAbsMid: LinePoint | null = geom.mid
      ? { x: origin.x + geom.mid.x, y: origin.y + geom.mid.y }
      : null;

    const canvasRoot = containerRef.current?.closest('.vm-canvas-root') ?? null;
    if (kind !== 'mid' && canvasRoot) {
      canvasRoot.classList.add('vm-canvas-connecting');
    }

    const resolveAbsOrigin = (rfNode: DiagramRFNode, byId: Map<string, DiagramRFNode>): LinePoint => {
      let ox = rfNode.position.x;
      let oy = rfNode.position.y;
      let pid = rfNode.parentId;
      let guard = 0;
      while (pid && guard < 6) {
        const parent = byId.get(pid);
        if (!parent) break;
        ox += parent.position.x;
        oy += parent.position.y;
        pid = parent.parentId;
        guard++;
      }
      return { x: ox, y: oy };
    };

    const snapToNearbyContour = (pt: LinePoint): { point: LinePoint; snapped: boolean } => {
      const allNodes = getNodes();
      const byId = new Map(allNodes.map((n) => [n.id, n]));
      let bestDist = 14;
      let bestPt: LinePoint = pt;
      let matched = false;

      for (const candidate of allNodes) {
        if (candidate.id === id) continue;
        const cShapeId = candidate.data.shapeId || '';
        if (
          isInteractiveLineShape(cShapeId) ||
          cShapeId === 'core.freehand' ||
          cShapeId === 'core.frame'
        ) {
          continue;
        }
        const cDef = getShapeDefinition(cShapeId);
        const cWidth =
          candidate.measured?.width ??
          candidate.width ??
          (typeof candidate.style?.width === 'number' ? candidate.style.width : undefined) ??
          cDef?.defaultWidth ??
          140;
        const cHeight =
          candidate.measured?.height ??
          candidate.height ??
          (typeof candidate.style?.height === 'number' ? candidate.style.height : undefined) ??
          cDef?.defaultHeight ??
          80;
        const abs = resolveAbsOrigin(candidate, byId);
        const pts = getAbsoluteShapeContourPoints(
          { shapeId: cShapeId, x: abs.x, y: abs.y, width: cWidth, height: cHeight },
          cDef,
        );
        for (const cp of pts) {
          const d = Math.hypot(pt.x - cp.x, pt.y - cp.y);
          if (d < bestDist) {
            bestDist = d;
            bestPt = { x: cp.x, y: cp.y };
            matched = true;
          }
        }
      }
      return { point: bestPt, snapped: matched };
    };

    const onMove = (ev: PointerEvent) => {
      const cursorFlow = screenToFlowPosition({ x: ev.clientX, y: ev.clientY });

      let nextAbsStart = fixedAbsStart;
      let nextAbsEnd = fixedAbsEnd;
      let nextAbsMid = fixedAbsMid;

      if (kind === 'start') {
        const angled = ev.shiftKey
          ? snapAnglePoint(fixedAbsEnd, cursorFlow, 15)
          : cursorFlow;
        const snap = ev.altKey ? { point: angled, snapped: false } : snapToNearbyContour(angled);
        nextAbsStart = snap.point;
        setSnappedEnd(snap.snapped ? 'start' : null);
      } else if (kind === 'end') {
        const angled = ev.shiftKey
          ? snapAnglePoint(fixedAbsStart, cursorFlow, 15)
          : cursorFlow;
        const snap = ev.altKey ? { point: angled, snapped: false } : snapToNearbyContour(angled);
        nextAbsEnd = snap.point;
        setSnappedEnd(snap.snapped ? 'end' : null);
      } else {
        // Snap nearly straight back to straight midpoint if within 4px of chord
        const straightX = (fixedAbsStart.x + fixedAbsEnd.x) / 2;
        const straightY = (fixedAbsStart.y + fixedAbsEnd.y) / 2;
        const distFromStraight = Math.hypot(
          cursorFlow.x - straightX,
          cursorFlow.y - straightY,
        );
        nextAbsMid = distFromStraight < 4 ? null : cursorFlow;
        setSnappedEnd(null);
      }

      const norm = normalizeLineBounds(nextAbsStart, nextAbsEnd, nextAbsMid);
      onUpdateGeometry(
        id,
        {
          x: Math.round(norm.x - parentOrigin.x),
          y: Math.round(norm.y - parentOrigin.y),
        },
        { width: norm.width, height: norm.height },
        {
          lineStart: norm.localStart,
          lineEnd: norm.localEnd,
          lineControl: norm.localMid,
        },
      );
    };

    const onUp = () => {
      if (canvasRoot) {
        canvasRoot.classList.remove('vm-canvas-connecting');
      }
      setSnappedEnd(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <div
      ref={containerRef}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (!locked) {
          setDraft(currentLabel);
          setEditing(true);
        }
      }}
      style={{ opacity: eraserMarked ? 0.25 : nodeOpacity }}
      className={cn(
        'vm-node-host relative h-full w-full select-none',
        eraserMarked && 'grayscale',
      )}
    >
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="pointer-events-none h-full w-full overflow-visible"
        aria-hidden="true"
      >
        <defs>
          {geom.markerStart !== 'none' &&
            renderLineMarkerDef(markerStartId, geom.markerStart, 14, strokeColor)}
          {geom.markerEnd !== 'none' &&
            renderLineMarkerDef(markerEndId, geom.markerEnd, 14, strokeColor)}
        </defs>

        {/* Generous invisible hit target so clicking/dragging the line itself feels effortless */}
        <path
          d={pathD}
          fill="none"
          stroke="transparent"
          strokeWidth={18}
          strokeLinecap="round"
          style={{ pointerEvents: 'stroke' }}
        />

        {/* Visible directional line / curve */}
        <path
          d={pathD}
          fill="none"
          stroke={strokeColor}
          strokeWidth={strokeW}
          strokeDasharray={strokeDash}
          strokeLinecap="round"
          strokeLinejoin="round"
          markerStart={geom.markerStart !== 'none' ? `url(#${markerStartId})` : undefined}
          markerEnd={geom.markerEnd !== 'none' ? `url(#${markerEndId})` : undefined}
          style={
            styleProps.shadow
              ? { filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.35))' }
              : undefined
          }
        />
      </svg>

      {/* Midpoint text label on the line */}
      {(editing || currentLabel.trim().length > 0) && (
        <div
          style={{
            left: `${midPt.x}px`,
            top: `${midPt.y}px`,
            transform: 'translate(-50%, -50%)',
          }}
          className={cn(
            'pointer-events-auto absolute z-20 rounded px-1.5 py-0.5 text-center text-[11px]',
            styleProps.labelBgEnabled !== false &&
              'border border-line/70 bg-card/90 shadow-xs backdrop-blur-xs',
          )}
        >
          {editing ? (
            <input
              type="text"
              value={draft}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitRename();
                } else if (e.key === 'Escape') {
                  setDraft(currentLabel);
                  setEditing(false);
                }
              }}
              placeholder="Label…"
              className="nodrag nopan w-28 border-b border-blue bg-transparent text-center text-[11px] font-medium text-ink focus:outline-none"
            />
          ) : (
            <span style={labelTextStyle} className="whitespace-nowrap text-[11px] font-medium text-ink">
              {currentLabel}
            </span>
          )}
        </div>
      )}

      {/* Draw.io 3-Point Handles when selected: Start Dot, Mid Curve Dot, End Dot */}
      {selected && !locked && (
        <>
          <button
            type="button"
            onPointerDown={(e) => startHandleDrag('start', e)}
            style={{
              left: `${geom.start.x}px`,
              top: `${geom.start.y}px`,
              transform: 'translate(-50%, -50%)',
            }}
            title="Drag start endpoint (snaps to shape contour; Alt bypasses; Shift snaps 15°)"
            aria-label="Drag line start point"
            className={cn(
              'nodrag nopan pointer-events-auto absolute z-40 size-3 cursor-crosshair rounded-full border-[1.5px] shadow-sm transition-transform hover:scale-125',
              snappedEnd === 'start'
                ? 'border-white bg-emerald-400 ring-2 ring-emerald-400/50 scale-125'
                : 'border-white bg-[#29b6f6]',
            )}
          />

          <button
            type="button"
            onPointerDown={(e) => startHandleDrag('mid', e)}
            onDoubleClick={(e) => {
              e.stopPropagation();
              onUpdateStyle?.(id, { lineControl: null });
            }}
            style={{
              left: `${midPt.x}px`,
              top: `${midPt.y}px`,
              transform: 'translate(-50%, -50%)',
            }}
            title="Drag to curve line (double-click to straighten)"
            aria-label="Drag to curve line"
            className="nodrag nopan pointer-events-auto absolute z-30 size-3 cursor-grab rounded-full border-[1.5px] border-[#29b6f6] bg-[#29b6f6]/55 shadow-xs transition-transform hover:scale-125 active:cursor-grabbing"
          />

          <button
            type="button"
            onPointerDown={(e) => startHandleDrag('end', e)}
            style={{
              left: `${geom.end.x}px`,
              top: `${geom.end.y}px`,
              transform: 'translate(-50%, -50%)',
            }}
            title="Drag end endpoint (snaps to shape contour; Alt bypasses; Shift snaps 15°)"
            aria-label="Drag line end point"
            className={cn(
              'nodrag nopan pointer-events-auto absolute z-40 size-3 cursor-crosshair rounded-full border-[1.5px] shadow-sm transition-transform hover:scale-125',
              snappedEnd === 'end'
                ? 'border-white bg-emerald-400 ring-2 ring-emerald-400/50 scale-125'
                : 'border-white bg-[#29b6f6]',
            )}
          />
        </>
      )}
    </div>
  );
}
