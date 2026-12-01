'use client';

import {
  BaseEdge,
  EdgeLabelRenderer,
  type EdgeProps,
  getBezierPath,
  getSmoothStepPath,
  getStraightPath,
} from '@xyflow/react';
import { type CSSProperties, memo, useState } from 'react';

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

function renderMarkerDef(
  markerId: string,
  kind: DiagramEdgeMarkerKind,
  size: number,
  color: string,
) {
  if (kind === 'none') return null;

  return (
    <marker
      id={markerId}
      viewBox="0 0 16 14"
      markerWidth={size + 4}
      markerHeight={size + 2}
      refX="14"
      refY="7"
      orient="auto-start-reverse"
      markerUnits="userSpaceOnUse"
    >
      {kind === 'arrowclosed' && (
        <path d="M 3 2.5 L 14 7 L 3 11.5 z" fill={color} stroke="none" />
      )}
      {kind === 'arrow' && (
        <path
          d="M 4 2.5 L 13 7 L 4 11.5"
          fill="none"
          stroke={color}
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {kind === 'triangle' && (
        <path
          d="M 3 2 L 14 7 L 3 12 z"
          fill="var(--card)"
          stroke={color}
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      )}
      {kind === 'trianglefilled' && (
        <path d="M 3 2 L 14 7 L 3 12 z" fill={color} stroke="none" />
      )}
      {kind === 'diamond' && (
        <path
          d="M 2 7 L 8 2.5 L 14 7 L 8 11.5 z"
          fill="var(--card)"
          stroke={color}
          strokeWidth="1.5"
        />
      )}
      {kind === 'diamondfilled' && (
        <path d="M 2 7 L 8 2.5 L 14 7 L 8 11.5 z" fill={color} stroke="none" />
      )}
      {kind === 'circle' && (
        <circle
          cx="8"
          cy="7"
          r="3.8"
          fill="var(--card)"
          stroke={color}
          strokeWidth="1.6"
        />
      )}
      {kind === 'cross' && (
        <path
          d="M 4 3 L 12 11 M 12 3 L 4 11"
          fill="none"
          stroke={color}
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      )}
      {kind === 'crow_one' && (
        <path
          d="M 10 2 L 10 12"
          fill="none"
          stroke={color}
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      )}
      {kind === 'crow_zero_one' && (
        <g fill="none" stroke={color} strokeWidth="1.6">
          <circle cx="5.5" cy="7" r="2.8" fill="var(--card)" />
          <line x1="11.5" y1="2" x2="11.5" y2="12" strokeWidth="1.8" strokeLinecap="round" />
        </g>
      )}
      {(kind === 'crow_one_many' || kind === 'crowfoot') && (
        <g fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round">
          <line x1="6.5" y1="2" x2="6.5" y2="12" />
          <path d="M 6.5 7 L 14.5 2 M 6.5 7 L 14.5 7 M 6.5 7 L 14.5 12" />
        </g>
      )}
      {kind === 'crow_zero_many' && (
        <g fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round">
          <circle cx="4" cy="7" r="2.6" fill="var(--card)" />
          <path d="M 7 7 L 14.5 2 M 7 7 L 14.5 7 M 7 7 L 14.5 12" />
        </g>
      )}
    </marker>
  );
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
  const edgeData = (data ?? {}) as {
    routing?: DiagramEdgeRouting;
    style?: 'solid' | 'dashed';
    styleProps?: DiagramEdgeStyleProps;
    locked?: boolean;
    onRenameEdge?: (edgeId: string, label: string) => void;
  };
  const sp: DiagramEdgeStyleProps = edgeData.styleProps ?? {};
  const routing: DiagramEdgeRouting = edgeData.routing ?? 'smoothstep';
  const locked = Boolean(edgeData.locked);

  let edgePath = '';
  let labelX = 0;
  let labelY = 0;

  if (routing === 'straight') {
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

  return (
    <>
      <defs>
        {markerStartKind !== 'none' &&
          renderMarkerDef(markerStartId, markerStartKind, markerStartSize, strokeColor)}
        {markerEndKind !== 'none' &&
          renderMarkerDef(markerEndId, markerEndKind, markerEndSize, strokeColor)}
      </defs>

      <BaseEdge
        id={id}
        path={edgePath}
        style={edgeStyle}
        markerStart={markerStartKind !== 'none' ? `url(#${markerStartId})` : undefined}
        markerEnd={markerEndKind !== 'none' ? `url(#${markerEndId})` : undefined}
        className={animated ? 'react-flow__edge-path animated' : undefined}
      />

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
