'use client';

import { useReactFlow } from '@xyflow/react';
import { X } from 'lucide-react';
import {
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react';

import { renderLineMarkerDef } from '@/components/files/diagram/lineMarkers';
import type { DiagramLineEndpointAnchor, DiagramNodeStyleProps } from '@/lib/api/endpoints';
import {
  buildLinePath,
  computePolylineLabelAnchor,
  computeSegmentMidpoints,
  isInteractiveLineShape,
  type LinePoint,
  normalizeMultiPointLineBounds,
  resolveLineGeometry,
  snapAnglePoint,
} from '@/lib/diagram/lineGeometry';
import { getAbsoluteShapeContourPoints } from '@/lib/diagram/shapeBoundary';
import { getShapeDefinition } from '@/lib/diagram/shapeRegistry';
import { strokeDashArrayFor } from '@/lib/diagram/strokePatterns';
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

type LineHandleTarget =
  | { kind: 'start' }
  | { kind: 'end' }
  | { kind: 'waypoint'; idx: number }
  | { kind: 'mid'; segIdx: number };

/**
 * Draw.io-style standalone directional line / arrow supporting:
 * - Solid endpoint handles with magnetic shape-contour snapping
 * - Recursive polyline segment-splitting midpoints (3 -> 5 -> 7+ points)
 * - Smooth spline Curve mode toggle & double-click waypoint removal
 * - Double-click-anywhere inline text placement + free label dragging & removal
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
  const { getNode, getNodes, getZoom, screenToFlowPosition } = useReactFlow<DiagramRFNode>();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(currentLabel);
  const [snappedEnd, setSnappedEnd] = useState<'start' | 'end' | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const labelDragMovedRef = useRef(false);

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
  const fullPoints: LinePoint[] = [geom.start, ...geom.waypoints, geom.end];
  const segMidpoints = computeSegmentMidpoints(fullPoints, geom.bendMode);
  const labelAnchor = computePolylineLabelAnchor(fullPoints, geom.bendMode);

  const pathD = buildLinePath(
    fullPoints,
    geom.bendMode,
    geom.roundedCorners ? geom.cornerRadius : 0,
  );
  const strokeDash = strokeDashArrayFor(geom.strokePattern);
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

  const handleSvgDoubleClick = (e: ReactMouseEvent<SVGPathElement>) => {
    if (locked) return;
    e.stopPropagation();
    const hasCustomOffset =
      Math.abs(styleProps.labelOffsetX ?? 0) > 0 || Math.abs(styleProps.labelOffsetY ?? 0) > 0;
    if (!currentLabel.trim() && !hasCustomOffset && onUpdateStyle) {
      const origin = getNodeAbsoluteOrigin();
      const clickFlow = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      onUpdateStyle(id, {
        labelOffsetX: Math.round(clickFlow.x - (origin.x + labelAnchor.x)),
        labelOffsetY: Math.round(clickFlow.y - (origin.y + labelAnchor.y)),
      });
    }
    setDraft(currentLabel);
    setEditing(true);
  };

  const removeWaypoint = (idx: number) => {
    if (locked || !onUpdateGeometry) return;
    const origin = getNodeAbsoluteOrigin();
    const parentOrigin = getParentOrigin();
    const absStart = { x: origin.x + geom.start.x, y: origin.y + geom.start.y };
    const absEnd = { x: origin.x + geom.end.x, y: origin.y + geom.end.y };
    const nextAbsWps = geom.waypoints
      .filter((_, i) => i !== idx)
      .map((wp) => ({ x: origin.x + wp.x, y: origin.y + wp.y }));
    const norm = normalizeMultiPointLineBounds(absStart, absEnd, nextAbsWps, geom.bendMode);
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
        lineWaypoints: norm.localWaypoints,
        lineControl: null,
        lineBendMode: geom.bendMode,
      },
    );
  };

  const startHandleDrag = (
    targetHandle: LineHandleTarget,
    e: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    if (locked || e.button !== 0 || !onUpdateGeometry) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);

    const origin = getNodeAbsoluteOrigin();
    const parentOrigin = getParentOrigin();
    const fixedAbsStart: LinePoint = { x: origin.x + geom.start.x, y: origin.y + geom.start.y };
    const fixedAbsEnd: LinePoint = { x: origin.x + geom.end.x, y: origin.y + geom.end.y };
    const fixedAbsWaypoints: LinePoint[] = geom.waypoints.map((wp) => ({
      x: origin.x + wp.x,
      y: origin.y + wp.y,
    }));

    const isEndpoint = targetHandle.kind === 'start' || targetHandle.kind === 'end';
    const canvasRoot = containerRef.current?.closest('.vm-canvas-root') ?? null;
    if (isEndpoint && canvasRoot) {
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

    const snapToNearbyContour = (
      pt: LinePoint,
    ): {
      point: LinePoint;
      snapped: boolean;
      anchor: DiagramLineEndpointAnchor | null;
    } => {
      const allNodes = getNodes();
      const byId = new Map(allNodes.map((n) => [n.id, n]));
      let bestDist = 14;
      let bestPt: LinePoint = pt;
      let bestAnchor: DiagramLineEndpointAnchor | null = null;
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
        const csp = candidate.data.styleProps;
        const pts = getAbsoluteShapeContourPoints(
          {
            shapeId: cShapeId,
            x: abs.x,
            y: abs.y,
            width: cWidth,
            height: cHeight,
            rotation: csp?.rotation ?? 0,
            flipH: Boolean(csp?.flipH),
            flipV: Boolean(csp?.flipV),
            aspectLocked: Boolean(csp?.aspectLocked),
            customViewBox: candidate.data.customViewBox,
          },
          cDef,
        );
        for (const cp of pts) {
          const d = Math.hypot(pt.x - cp.x, pt.y - cp.y);
          if (d < bestDist) {
            bestDist = d;
            bestPt = { x: cp.x, y: cp.y };
            bestAnchor = { nodeId: candidate.id, portId: cp.id };
            matched = true;
          }
        }
      }
      return { point: bestPt, snapped: matched, anchor: bestAnchor };
    };

    const onMove = (ev: PointerEvent) => {
      const cursorFlow = screenToFlowPosition({ x: ev.clientX, y: ev.clientY });

      let nextAbsStart = fixedAbsStart;
      let nextAbsEnd = fixedAbsEnd;
      let nextAbsWaypoints = fixedAbsWaypoints;
      let nextStartAnchor = styleProps.lineStartAnchor ?? null;
      let nextEndAnchor = styleProps.lineEndAnchor ?? null;

      if (targetHandle.kind === 'start') {
        const anchor = fixedAbsWaypoints[0] ?? fixedAbsEnd;
        const angled = ev.shiftKey ? snapAnglePoint(anchor, cursorFlow, 15) : cursorFlow;
        const snap = ev.altKey
          ? { point: angled, snapped: false, anchor: null }
          : snapToNearbyContour(angled);
        nextAbsStart = snap.point;
        nextStartAnchor = snap.anchor;
        setSnappedEnd(snap.snapped ? 'start' : null);
      } else if (targetHandle.kind === 'end') {
        const anchor = fixedAbsWaypoints[fixedAbsWaypoints.length - 1] ?? fixedAbsStart;
        const angled = ev.shiftKey ? snapAnglePoint(anchor, cursorFlow, 15) : cursorFlow;
        const snap = ev.altKey
          ? { point: angled, snapped: false, anchor: null }
          : snapToNearbyContour(angled);
        nextAbsEnd = snap.point;
        nextEndAnchor = snap.anchor;
        setSnappedEnd(snap.snapped ? 'end' : null);
      } else if (targetHandle.kind === 'waypoint') {
        nextAbsWaypoints = fixedAbsWaypoints.map((wp, idx) =>
          idx === targetHandle.idx ? cursorFlow : wp,
        );
        setSnappedEnd(null);
      } else if (geom.bendMode === 'arc') {
        nextAbsWaypoints = [cursorFlow];
        setSnappedEnd(null);
      } else {
        // Segment midpoint drag splits segment `segIdx` cleanly by inserting a new waypoint
        nextAbsWaypoints = [...fixedAbsWaypoints];
        nextAbsWaypoints.splice(targetHandle.segIdx, 0, cursorFlow);
        setSnappedEnd(null);
      }

      const norm = normalizeMultiPointLineBounds(
        nextAbsStart,
        nextAbsEnd,
        nextAbsWaypoints,
        geom.bendMode,
      );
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
          lineWaypoints: norm.localWaypoints,
          lineControl: null,
          lineBendMode: geom.bendMode,
          ...(targetHandle.kind === 'start' ? { lineStartAnchor: nextStartAnchor } : {}),
          ...(targetHandle.kind === 'end' ? { lineEndAnchor: nextEndAnchor } : {}),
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

  const startLabelDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!selected || locked || editing || e.button !== 0 || !onUpdateStyle) return;
    if ((e.target as HTMLElement).closest('button, input')) return;
    e.stopPropagation();
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const baseOX = styleProps.labelOffsetX ?? 0;
    const baseOY = styleProps.labelOffsetY ?? 0;
    labelDragMovedRef.current = false;

    const onMove = (ev: PointerEvent) => {
      const zoom = Math.max(0.05, getZoom());
      const dx = (ev.clientX - startClientX) / zoom;
      const dy = (ev.clientY - startClientY) / zoom;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        labelDragMovedRef.current = true;
        onUpdateStyle(id, {
          labelOffsetX: Math.round(baseOX + dx),
          labelOffsetY: Math.round(baseOY + dy),
        });
      }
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

  const userOffX = styleProps.labelOffsetX ?? 0;
  const userOffY = styleProps.labelOffsetY ?? 0;
  const autoLiftY =
    selected && !editing && userOffX === 0 && userOffY === 0 ? -20 : 0;

  return (
    <div
      ref={containerRef}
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

        {/* Generous hit target so clicking/double-clicking anywhere on the line works */}
        <path
          d={pathD}
          fill="none"
          stroke="transparent"
          strokeWidth={20}
          strokeLinecap="round"
          strokeLinejoin="round"
          onDoubleClick={handleSvgDoubleClick}
          style={{ pointerEvents: 'stroke' }}
        />

        {/* Visible directional polyline / smooth curve */}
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
          style={styleProps.shadow ? { filter: 'var(--vm-shape-shadow)' } : undefined}
        />
      </svg>

      {/* Movable & Removable Midpoint / Custom Text Label */}
      {(editing || currentLabel.trim().length > 0) && (
        <div
          onPointerDown={startLabelDrag}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (!locked && !labelDragMovedRef.current) {
              setDraft(currentLabel);
              setEditing(true);
            }
            labelDragMovedRef.current = false;
          }}
          style={{
            left: `${labelAnchor.x + userOffX}px`,
            top: `${labelAnchor.y + userOffY + autoLiftY}px`,
            transform: 'translate(-50%, -50%)',
          }}
          className={cn(
            'group/llbl nodrag nopan pointer-events-auto absolute z-50 flex items-center gap-1 rounded-md px-1.5 py-0.5 text-center text-[11px]',
            styleProps.labelBgEnabled !== false &&
              'border border-line/70 bg-card/95 shadow-xs backdrop-blur-xs',
            selected && !editing && !locked && 'cursor-move ring-1 ring-blue/65',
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
            <>
              <span style={labelTextStyle} className="whitespace-nowrap text-[11px] font-medium text-ink">
                {currentLabel}
              </span>
              {selected && !locked && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRename?.(id, '');
                    onUpdateStyle?.(id, { labelOffsetX: 0, labelOffsetY: 0 });
                  }}
                  title="Remove label"
                  aria-label="Remove label"
                  className="hidden shrink-0 rounded p-0.5 text-muted hover:bg-coral-wash/60 hover:text-coral group-hover/llbl:inline-flex"
                >
                  <X className="size-2.5" aria-hidden="true" />
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* Draw.io Multi-Point Line Handles: Start, Interior Waypoints, Split Midpoints, End */}
      {selected && !locked && (
        <>
          <button
            type="button"
            onPointerDown={(e) => startHandleDrag({ kind: 'start' }, e)}
            style={{
              left: `${geom.start.x}px`,
              top: `${geom.start.y}px`,
              transform: 'translate(-50%, -50%)',
            }}
            title="Drag start endpoint (snaps to shape contour; Alt bypasses; Shift snaps 15°)"
            aria-label="Drag line start point"
            className="nodrag nopan group/lh pointer-events-auto absolute z-40 flex size-5 cursor-crosshair items-center justify-center rounded-full bg-transparent"
          >
            <span
              className={cn(
                'size-3 rounded-full border-[1.5px] shadow-sm transition-transform group-hover/lh:scale-125',
                snappedEnd === 'start'
                  ? 'scale-125 border-white bg-emerald-400 ring-2 ring-emerald-400/50'
                  : 'border-white bg-[#29b6f6]',
              )}
            />
          </button>

          {segMidpoints.map((mp, segIdx) => (
            <button
              key={`mid-${segIdx}`}
              type="button"
              onPointerDown={(e) => startHandleDrag({ kind: 'mid', segIdx }, e)}
              onDoubleClick={(e) => {
                if (
                  segIdx === 0 &&
                  geom.waypoints.length === 1 &&
                  (geom.bendMode === 'curve' || geom.bendMode === 'arc')
                ) {
                  e.stopPropagation();
                  onUpdateStyle?.(id, { lineWaypoints: [], lineControl: null });
                }
              }}
              style={{
                left: `${mp.x}px`,
                top: `${mp.y}px`,
                transform: 'translate(-50%, -50%)',
              }}
              title={
                geom.bendMode === 'arc'
                  ? 'Drag midpoint to arc line'
                  : geom.bendMode === 'polyline'
                    ? 'Drag midpoint to bend & split segment'
                    : 'Drag midpoint to split & curve spline'
              }
              aria-label={`Bend segment ${segIdx + 1}`}
              className="nodrag nopan group/lmid pointer-events-auto absolute z-30 flex size-5 cursor-grab items-center justify-center rounded-full bg-transparent active:cursor-grabbing"
            >
              <span className="size-3 rounded-full border-[1.5px] border-[#29b6f6] bg-[#29b6f6]/55 shadow-xs transition-transform group-hover/lmid:scale-125 group-hover/lmid:bg-[#29b6f6]/80" />
            </button>
          ))}

          {geom.waypoints.map((wp, wpIdx) => (
            <button
              key={`wp-${wpIdx}`}
              type="button"
              onPointerDown={(e) => startHandleDrag({ kind: 'waypoint', idx: wpIdx }, e)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                removeWaypoint(wpIdx);
              }}
              style={{
                left: `${wp.x}px`,
                top: `${wp.y}px`,
                transform: 'translate(-50%, -50%)',
              }}
              title="Drag bend point (double-click to remove)"
              aria-label={`Move bend point ${wpIdx + 1}`}
              className="nodrag nopan group/lwp pointer-events-auto absolute z-40 flex size-5 cursor-move items-center justify-center rounded-full bg-transparent"
            >
              <span className="size-3 rounded-full border-[1.5px] border-white bg-[#29b6f6] shadow-sm transition-transform group-hover/lwp:scale-125" />
            </button>
          ))}

          <button
            type="button"
            onPointerDown={(e) => startHandleDrag({ kind: 'end' }, e)}
            style={{
              left: `${geom.end.x}px`,
              top: `${geom.end.y}px`,
              transform: 'translate(-50%, -50%)',
            }}
            title="Drag end endpoint (snaps to shape contour; Alt bypasses; Shift snaps 15°)"
            aria-label="Drag line end point"
            className="nodrag nopan group/lh pointer-events-auto absolute z-40 flex size-5 cursor-crosshair items-center justify-center rounded-full bg-transparent"
          >
            <span
              className={cn(
                'size-3 rounded-full border-[1.5px] shadow-sm transition-transform group-hover/lh:scale-125',
                snappedEnd === 'end'
                  ? 'scale-125 border-white bg-emerald-400 ring-2 ring-emerald-400/50'
                  : 'border-white bg-[#29b6f6]',
              )}
            />
          </button>
        </>
      )}
    </div>
  );
}
