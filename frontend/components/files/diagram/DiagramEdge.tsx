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
import {
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  memo,
  useState,
} from 'react';

import { renderLineMarkerDef } from '@/components/files/diagram/lineMarkers';
import type {
  DiagramEdgeMarkerKind,
  DiagramEdgeRouting,
  DiagramEdgeStyleProps,
  DiagramFontFamily,
} from '@/lib/api/endpoints';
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
  const { getZoom } = useReactFlow();
  const edgeData = (data ?? {}) as {
    routing?: DiagramEdgeRouting;
    style?: 'solid' | 'dashed';
    styleProps?: DiagramEdgeStyleProps;
    locked?: boolean;
    onRenameEdge?: (edgeId: string, label: string) => void;
    onUpdateEdgeStyle?: (edgeId: string, patch: Partial<DiagramEdgeStyleProps>) => void;
  };
  const sp: DiagramEdgeStyleProps = edgeData.styleProps ?? {};
  const routing: DiagramEdgeRouting = edgeData.routing ?? 'smoothstep';
  const locked = Boolean(edgeData.locked);

  let edgePath = '';
  let labelX = 0;
  let labelY = 0;

  const hasCurveOffset =
    Math.abs(sp.curveOffsetX ?? 0) > 1 || Math.abs(sp.curveOffsetY ?? 0) > 1;

  if (hasCurveOffset) {
    const midX = (sourceX + targetX) / 2 + (sp.curveOffsetX ?? 0);
    const midY = (sourceY + targetY) / 2 + (sp.curveOffsetY ?? 0);
    const cx = 2 * midX - 0.5 * (sourceX + targetX);
    const cy = 2 * midY - 0.5 * (sourceY + targetY);
    edgePath = `M ${sourceX} ${sourceY} Q ${cx} ${cy} ${targetX} ${targetY}`;
    labelX = midX;
    labelY = midY;
  } else if (routing === 'straight') {
    [edgePath, labelX, labelY] = getStraightPath({
      sourceX,
      sourceY,
      targetX,
      targetY,
    });
  } else if (routing === 'default') {
    [edgePath, labelX, labelY] = getBezierPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
    });
  } else {
    [edgePath, labelX, labelY] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      borderRadius: routing === 'step' ? 0 : 10,
    });
  }

  const startCurveDrag = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (locked || e.button !== 0 || !edgeData.onUpdateEdgeStyle) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const baseOX = sp.curveOffsetX ?? 0;
    const baseOY = sp.curveOffsetY ?? 0;

    const onMove = (ev: PointerEvent) => {
      const zoom = Math.max(0.1, getZoom());
      const dx = (ev.clientX - startClientX) / zoom;
      const dy = (ev.clientY - startClientY) / zoom;
      edgeData.onUpdateEdgeStyle?.(id, {
        curveOffsetX: Math.round(baseOX + dx),
        curveOffsetY: Math.round(baseOY + dy),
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

  const currentLabel = typeof label === 'string' ? label : '';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(currentLabel);

  const commitRename = () => {
    setEditing(false);
    const nextVal = draft.trim();
    if (nextVal !== currentLabel && edgeData.onRenameEdge) {
      edgeData.onRenameEdge(id, nextVal);
    }
  };

  const strokeColor =
    sp.strokeColor ||
    (selected ? '#3b82f6' : (style?.stroke as string) || 'var(--muted)');
  const strokeWidth = sp.strokeWidth ?? (typeof style?.strokeWidth === 'number' ? style.strokeWidth : 2);
  const pattern = sp.strokePattern ?? (edgeData.style === 'dashed' ? 'dashed' : 'solid');
  const strokeDasharray =
    pattern === 'dotted' ? '2 4' : pattern === 'dashed' ? '7 5' : undefined;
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
    ...(sp.shadow ? { filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.35))' } : {}),
  };

  const labelStyle: CSSProperties = {
    transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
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
            style={{ transform: `translate(-50%, -50%) translate(${sourceX}px, ${sourceY}px)` }}
            title="Drag start endpoint to reconnect"
            aria-label="Drag start endpoint to reconnect"
            className="nodrag nopan group/ep pointer-events-auto absolute z-40 flex size-6 cursor-grab items-center justify-center rounded-full bg-transparent active:cursor-grabbing"
          >
            <span className="size-3 rounded-full border-[1.5px] border-white bg-[#29b6f6] shadow-sm transition-transform group-hover/ep:scale-125 group-hover/ep:bg-emerald-400" />
          </button>
          <button
            type="button"
            onMouseDown={(e) => startEndpointReconnect('target', e)}
            style={{ transform: `translate(-50%, -50%) translate(${targetX}px, ${targetY}px)` }}
            title="Drag end endpoint to reconnect"
            aria-label="Drag end endpoint to reconnect"
            className="nodrag nopan group/ep pointer-events-auto absolute z-40 flex size-6 cursor-grab items-center justify-center rounded-full bg-transparent active:cursor-grabbing"
          >
            <span className="size-3 rounded-full border-[1.5px] border-white bg-[#29b6f6] shadow-sm transition-transform group-hover/ep:scale-125 group-hover/ep:bg-emerald-400" />
          </button>
          <button
            type="button"
            onPointerDown={startCurveDrag}
            onDoubleClick={(e) => {
              e.stopPropagation();
              edgeData.onUpdateEdgeStyle?.(id, { curveOffsetX: 0, curveOffsetY: 0 });
            }}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            title="Drag to curve connector (double-click to reset)"
            aria-label="Drag to curve connector"
            className="nodrag nopan pointer-events-auto absolute z-30 size-3 cursor-grab rounded-full border-[1.5px] border-[#29b6f6] bg-[#29b6f6]/55 shadow-xs transition-transform hover:scale-125 active:cursor-grabbing"
          />
        </EdgeLabelRenderer>
      )}

      {(currentLabel.trim().length > 0 || editing) && (
        <EdgeLabelRenderer>
          <div
            style={labelStyle}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (!locked) {
                setDraft(currentLabel);
                setEditing(true);
              }
            }}
            className={cn(
              'nodrag nopan pointer-events-auto absolute z-10 rounded-md px-2 py-0.5 text-center transition-colors',
              sp.labelBgEnabled !== false &&
                'border border-line/80 bg-card/95 shadow-xs backdrop-blur-xs',
              !sp.fontColor && 'text-ink',
              selected && 'ring-1 ring-blue',
            )}
          >
            {editing ? (
              <input
                type="text"
                value={draft}
                autoFocus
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
                className="w-24 rounded border border-blue bg-paper px-1 py-0.5 text-center text-[11px] font-medium text-ink focus:outline-none"
              />
            ) : (
              <span>{currentLabel}</span>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const DiagramEdge = memo(DiagramEdgeInner);
