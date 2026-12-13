'use client';

import {
  BaseEdge,
  EdgeLabelRenderer,
  type EdgeProps,
  getBezierPath,
  getSmoothStepPath,
  getStraightPath,
  useReactFlow,
} from '@xyflow/react';
import { X } from 'lucide-react';
import {
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { renderLineMarkerDef } from '@/components/files/diagram/lineMarkers';
import type {
  DiagramEdgeMarkerKind,
  DiagramEdgeRouting,
  DiagramEdgeStyleProps,
  DiagramFontFamily,
  DiagramLineBendMode,
} from '@/lib/api/endpoints';
import {
  buildLinePath,
  collapseWaypointsForMode,
  computePolylineLabelAnchor,
  computeSegmentMidpoints,
  type LinePoint,
} from '@/lib/diagram/lineGeometry';
import { strokeDashArrayFor } from '@/lib/diagram/strokePatterns';
import { cn } from '@/lib/utils/cn';
import type { DiagramRFEdge } from '@/lib/utils/diagramLayout';

function fontFamilyCss(family?: DiagramFontFamily): string {
  switch (family) {
    case 'serif':
      return 'Georgia, Cambria, "Times New Roman", serif';
    case 'mono':
      return 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
    case 'hand':
      return '"Comic Sans MS", "Segoe Print", cursive';
    case 'sans':
    default:
      return 'inherit';
  }
}

function DiagramEdgeInner({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  label,
  animated,
  selected,
  data,
  style,
}: EdgeProps<DiagramRFEdge>) {
  const { getZoom, screenToFlowPosition } = useReactFlow();
  const edgeData = useMemo(
    () =>
      (data ?? {}) as {
        routing?: DiagramEdgeRouting;
        style?: 'solid' | 'dashed';
        styleProps?: DiagramEdgeStyleProps;
        locked?: boolean;
        onRenameEdge?: (edgeId: string, label: string) => void;
        onUpdateEdgeStyle?: (edgeId: string, patch: Partial<DiagramEdgeStyleProps>) => void;
      },
    [data],
  );
  const sp: DiagramEdgeStyleProps = edgeData.styleProps ?? {};
  const routing: DiagramEdgeRouting = edgeData.routing ?? 'smoothstep';
  const locked = Boolean(edgeData.locked);

  const hasLegacyCurve =
    Math.abs(sp.curveOffsetX ?? 0) > 1 || Math.abs(sp.curveOffsetY ?? 0) > 1;
  const bendMode: DiagramLineBendMode =
    sp.bendMode ?? (hasLegacyCurve ? 'arc' : 'polyline');

  const rawWaypoints: LinePoint[] =
    Array.isArray(sp.waypoints) && sp.waypoints.length > 0
      ? sp.waypoints
      : hasLegacyCurve
        ? [
            {
              x: (sourceX + targetX) / 2 + (sp.curveOffsetX ?? 0),
              y: (sourceY + targetY) / 2 + (sp.curveOffsetY ?? 0),
            },
          ]
        : [];
  const activeWaypoints = collapseWaypointsForMode(rawWaypoints, bendMode);
  const roundedCorners = sp.roundedCorners ?? routing === 'smoothstep';
  const cornerRadius = sp.cornerRadius ?? 12;

  let edgePath = '';
  let baseAnchorX = 0;
  let baseAnchorY = 0;
  let segMidpoints: LinePoint[] = [];

  if (activeWaypoints.length > 0) {
    const fullPoints: LinePoint[] = [
      { x: sourceX, y: sourceY },
      ...activeWaypoints,
      { x: targetX, y: targetY },
    ];
    edgePath = buildLinePath(fullPoints, bendMode, roundedCorners ? cornerRadius : 0);
    const anchor = computePolylineLabelAnchor(fullPoints, bendMode);
    baseAnchorX = anchor.x;
    baseAnchorY = anchor.y;
    segMidpoints = computeSegmentMidpoints(fullPoints, bendMode);
  } else if (routing === 'straight') {
    [edgePath, baseAnchorX, baseAnchorY] = getStraightPath({
      sourceX,
      sourceY,
      targetX,
      targetY,
    });
    segMidpoints = [{ x: baseAnchorX, y: baseAnchorY }];
  } else if (routing === 'default') {
    [edgePath, baseAnchorX, baseAnchorY] = getBezierPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
    });
    segMidpoints = [{ x: baseAnchorX, y: baseAnchorY }];
  } else {
    const isSameSideLoop = sourcePosition === targetPosition;
    const stepOffset =
      typeof sp.stepOffset === 'number' && sp.stepOffset > 0
        ? sp.stepOffset
        : isSameSideLoop
          ? 52
          : 20;
    [edgePath, baseAnchorX, baseAnchorY] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      borderRadius: roundedCorners ? cornerRadius : 0,
      offset: stepOffset,
    });
    segMidpoints = [{ x: baseAnchorX, y: baseAnchorY }];
  }

  const currentLabel = typeof label === 'string' ? label : '';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(currentLabel);
  const labelDragMovedRef = useRef(false);

  // Allow Canvas double-click, context menu, or Enter/F2 to open inline label editing on ANY edge
  useEffect(() => {
    const onTriggerEdit = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{ edgeId?: string; flowPos?: { x: number; y: number } }>
      ).detail;
      if (detail?.edgeId !== id || locked) return;
      const hasOffset =
        Math.abs(sp.labelOffsetX ?? 0) > 0 || Math.abs(sp.labelOffsetY ?? 0) > 0;
      if (!currentLabel.trim() && !hasOffset && detail.flowPos) {
        edgeData.onUpdateEdgeStyle?.(id, {
          labelOffsetX: Math.round(detail.flowPos.x - baseAnchorX),
          labelOffsetY: Math.round(detail.flowPos.y - baseAnchorY),
        });
      }
      setDraft(currentLabel);
      setEditing(true);
    };
    window.addEventListener('voxmind:edit-diagram-edge', onTriggerEdit);
    return () => window.removeEventListener('voxmind:edit-diagram-edge', onTriggerEdit);
  }, [baseAnchorX, baseAnchorY, currentLabel, edgeData, id, locked, sp.labelOffsetX, sp.labelOffsetY]);

  const commitRename = () => {
    setEditing(false);
    const nextVal = draft.trim();
    if (nextVal !== currentLabel && edgeData.onRenameEdge) {
      edgeData.onRenameEdge(id, nextVal);
    }
  };

  const startWaypointDrag = (
    mode: { kind: 'waypoint'; idx: number } | { kind: 'mid'; segIdx: number },
    e: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    if (locked || e.button !== 0 || !edgeData.onUpdateEdgeStyle) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);

    const baseWaypoints = [...activeWaypoints];

    const onMove = (ev: PointerEvent) => {
      const flowPt = screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
      const roundedPt = {
        x: Math.round(flowPt.x * 10) / 10,
        y: Math.round(flowPt.y * 10) / 10,
      };
      const nextWaypoints =
        mode.kind === 'waypoint'
          ? baseWaypoints.map((wp, i) => (i === mode.idx ? roundedPt : wp))
          : bendMode === 'arc'
            ? [roundedPt]
            : (() => {
                const inserted = [...baseWaypoints];
                inserted.splice(mode.segIdx, 0, roundedPt);
                return inserted;
              })();

      edgeData.onUpdateEdgeStyle?.(id, {
        waypoints: nextWaypoints,
        bendMode,
        curveOffsetX: 0,
        curveOffsetY: 0,
      });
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

  const removeWaypoint = (idx: number) => {
    if (locked || !edgeData.onUpdateEdgeStyle) return;
    const nextWaypoints = activeWaypoints.filter((_, i) => i !== idx);
    edgeData.onUpdateEdgeStyle(id, {
      waypoints: nextWaypoints,
      curveOffsetX: 0,
      curveOffsetY: 0,
    });
  };

  const startLabelDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!selected || locked || editing || e.button !== 0 || !edgeData.onUpdateEdgeStyle) return;
    if ((e.target as HTMLElement).closest('button, input')) return;
    e.stopPropagation();
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const baseOX = sp.labelOffsetX ?? 0;
    const baseOY = sp.labelOffsetY ?? 0;
    labelDragMovedRef.current = false;

    const onMove = (ev: PointerEvent) => {
      const zoom = Math.max(0.05, getZoom());
      const dx = (ev.clientX - startClientX) / zoom;
      const dy = (ev.clientY - startClientY) / zoom;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        labelDragMovedRef.current = true;
        edgeData.onUpdateEdgeStyle?.(id, {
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

  const strokeColor =
    sp.strokeColor ||
    (selected ? '#3b82f6' : (style?.stroke as string) || 'var(--muted)');
  const strokeWidth = sp.strokeWidth ?? (typeof style?.strokeWidth === 'number' ? style.strokeWidth : 2);
  const pattern = sp.strokePattern ?? (edgeData.style === 'dashed' ? 'dashed' : 'solid');
  const strokeDasharray = strokeDashArrayFor(pattern);
  const opacity = typeof sp.opacity === 'number' ? sp.opacity / 100 : 1;

  const markerStartKind: DiagramEdgeMarkerKind = sp.markerStart ?? 'none';
  const markerEndKind: DiagramEdgeMarkerKind = sp.markerEnd ?? 'arrowclosed';
  const markerStartSize = sp.markerStartSize ?? 14;
  const markerEndSize = sp.markerEndSize ?? 14;

  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '');
  const markerStartId = `vm-ms-${safeId}`;
  const markerEndId = `vm-me-${safeId}`;

  const edgeStyle: CSSProperties = {
    stroke: strokeColor,
    strokeWidth: selected ? Math.max(strokeWidth, 2.5) : strokeWidth,
    strokeDasharray: animated ? '6 4' : strokeDasharray,
    opacity,
    ...(sp.shadow ? { filter: 'var(--vm-shape-shadow)' } : {}),
  };

  const userOffX = sp.labelOffsetX ?? 0;
  const userOffY = sp.labelOffsetY ?? 0;
  const isMostlyVertical = Math.abs(targetY - sourceY) > Math.abs(targetX - sourceX) * 1.4;
  const autoShiftX =
    selected && !editing && userOffX === 0 && userOffY === 0 && isMostlyVertical ? 34 : 0;
  const autoShiftY =
    selected && !editing && userOffX === 0 && userOffY === 0 && !isMostlyVertical ? -22 : 0;

  const labelStyle: CSSProperties = {
    transform: `translate(-50%, -50%) translate(${baseAnchorX + userOffX + autoShiftX}px, ${baseAnchorY + userOffY + autoShiftY}px)`,
    fontFamily: fontFamilyCss(sp.fontFamily),
    fontSize: sp.fontSize ? `${sp.fontSize}px` : '11px',
    fontWeight: sp.fontBold ? 700 : 500,
    fontStyle: sp.fontItalic ? 'italic' : undefined,
    textDecoration: sp.fontUnderline ? 'underline' : undefined,
    color: sp.fontColor || undefined,
    backgroundColor:
      sp.labelBgEnabled === false ? 'transparent' : sp.labelBgColor || undefined,
    borderColor: sp.labelBorderColor || undefined,
    opacity: typeof sp.textOpacity === 'number' ? sp.textOpacity / 100 : 1,
  };

  const startEndpointReconnect = (
    end: 'source' | 'target',
    e: ReactMouseEvent<HTMLButtonElement>,
  ) => {
    if (locked || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const safeSelectorId =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(id)
        : id.replace(/["\\]/g, '\\$&');
    const edgeUpdater = document.querySelector(
      `.react-flow__edge[data-id="${safeSelectorId}"] .react-flow__edgeupdater-${end}`,
    );
    if (!edgeUpdater) return;
    edgeUpdater.dispatchEvent(
      new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        view: window,
        button: e.button,
        buttons: e.buttons || 1,
        clientX: e.clientX,
        clientY: e.clientY,
        screenX: e.screenX,
        screenY: e.screenY,
      }),
    );
  };

  return (
    <>
      <defs>
        {markerStartKind !== 'none' &&
          renderLineMarkerDef(markerStartId, markerStartKind, markerStartSize, strokeColor)}
        {markerEndKind !== 'none' &&
          renderLineMarkerDef(markerEndId, markerEndKind, markerEndSize, strokeColor)}
      </defs>

      <BaseEdge
        id={id}
        path={edgePath}
        style={edgeStyle}
        interactionWidth={22}
        markerStart={markerStartKind !== 'none' ? `url(#${markerStartId})` : undefined}
        markerEnd={markerEndKind !== 'none' ? `url(#${markerEndId})` : undefined}
        className={animated ? 'react-flow__edge-path animated' : undefined}
      />

      {selected && !locked && (
        <EdgeLabelRenderer>
          <button
            type="button"
            onMouseDown={(e) => startEndpointReconnect('source', e)}
            style={{ left: sourceX, top: sourceY, transform: 'translate(-50%, -50%)' }}
            title="Drag start endpoint to reconnect"
            aria-label="Drag start endpoint to reconnect"
            className="nodrag nopan group/ep pointer-events-auto absolute z-40 flex size-6 cursor-grab items-center justify-center rounded-full bg-transparent active:cursor-grabbing"
          >
            <span className="size-3 rounded-full border-[1.5px] border-white bg-[#29b6f6] shadow-sm transition-transform group-hover/ep:scale-125 group-hover/ep:bg-emerald-400" />
          </button>

          {segMidpoints.map((mp, segIdx) => (
            <button
              key={`seg-mid-${segIdx}`}
              type="button"
              onPointerDown={(e) => startWaypointDrag({ kind: 'mid', segIdx }, e)}
              style={{ left: mp.x, top: mp.y, transform: 'translate(-50%, -50%)' }}
              title={
                bendMode === 'arc'
                  ? 'Drag to arc connector'
                  : bendMode === 'polyline'
                    ? 'Drag to bend & split segment'
                    : 'Drag to split & curve spline'
              }
              aria-label={`Bend connector segment ${segIdx + 1}`}
              className="nodrag nopan group/mid pointer-events-auto absolute z-30 flex size-5 cursor-grab items-center justify-center rounded-full bg-transparent active:cursor-grabbing"
            >
              <span className="size-3 rounded-full border-[1.5px] border-[#29b6f6] bg-[#29b6f6]/55 shadow-xs transition-transform group-hover/mid:scale-125 group-hover/mid:bg-[#29b6f6]/80" />
            </button>
          ))}

          {activeWaypoints.map((wp, wpIdx) => (
            <button
              key={`wp-${wpIdx}`}
              type="button"
              onPointerDown={(e) => startWaypointDrag({ kind: 'waypoint', idx: wpIdx }, e)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                removeWaypoint(wpIdx);
              }}
              style={{ left: wp.x, top: wp.y, transform: 'translate(-50%, -50%)' }}
              title="Drag bend point (double-click to remove)"
              aria-label={`Move bend point ${wpIdx + 1}`}
              className="nodrag nopan group/wp pointer-events-auto absolute z-40 flex size-5 cursor-move items-center justify-center rounded-full bg-transparent"
            >
              <span className="size-3 rounded-full border-[1.5px] border-white bg-[#29b6f6] shadow-sm transition-transform group-hover/wp:scale-125" />
            </button>
          ))}

          <button
            type="button"
            onMouseDown={(e) => startEndpointReconnect('target', e)}
            style={{ left: targetX, top: targetY, transform: 'translate(-50%, -50%)' }}
            title="Drag end endpoint to reconnect"
            aria-label="Drag end endpoint to reconnect"
            className="nodrag nopan group/ep pointer-events-auto absolute z-40 flex size-6 cursor-grab items-center justify-center rounded-full bg-transparent active:cursor-grabbing"
          >
            <span className="size-3 rounded-full border-[1.5px] border-white bg-[#29b6f6] shadow-sm transition-transform group-hover/ep:scale-125 group-hover/ep:bg-emerald-400" />
          </button>
        </EdgeLabelRenderer>
      )}

      {(currentLabel.trim().length > 0 || editing) && (
        <EdgeLabelRenderer>
          <div
            style={labelStyle}
            onPointerDown={startLabelDrag}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (!locked && !labelDragMovedRef.current) {
                setDraft(currentLabel);
                setEditing(true);
              }
              labelDragMovedRef.current = false;
            }}
            className={cn(
              'group/elbl nodrag nopan pointer-events-auto absolute z-50 flex items-center gap-1 rounded-md px-2 py-0.5 text-center transition-colors',
              sp.labelBgEnabled !== false &&
                'border border-line/80 bg-card/95 shadow-xs backdrop-blur-xs',
              !sp.fontColor && 'text-ink',
              selected && !editing && !locked && 'cursor-move ring-1 ring-blue',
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
                className="nodrag nopan w-24 rounded border border-blue bg-paper px-1 py-0.5 text-center text-[11px] font-medium text-ink focus:outline-none"
              />
            ) : (
              <>
                <span>{currentLabel}</span>
                {selected && !locked && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      edgeData.onRenameEdge?.(id, '');
                      edgeData.onUpdateEdgeStyle?.(id, { labelOffsetX: 0, labelOffsetY: 0 });
                    }}
                    title="Remove label"
                    aria-label="Remove label"
                    className="hidden shrink-0 rounded p-0.5 text-muted hover:bg-coral-wash/60 hover:text-coral group-hover/elbl:inline-flex"
                  >
                    <X className="size-2.5" aria-hidden="true" />
                  </button>
                )}
              </>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const DiagramEdge = memo(DiagramEdgeInner);
