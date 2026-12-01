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
      viewBox="0 0 12 12"
      markerWidth={size}
      markerHeight={size}
      refX="10"
      refY="6"
      orient="auto-start-reverse"
      markerUnits="userSpaceOnUse"
    >
      {kind === 'arrowclosed' && (
        <path d="M 1 2 L 11 6 L 1 10 z" fill={color} stroke="none" />
      )}
      {kind === 'arrow' && (
        <path
          d="M 2 2 L 10 6 L 2 10"
          fill="none"
          stroke={color}
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {kind === 'diamond' && (
        <path
          d="M 1 6 L 6 2 L 11 6 L 6 10 z"
          fill="var(--card)"
          stroke={color}
          strokeWidth="1.5"
        />
      )}
      {kind === 'diamondfilled' && (
        <path d="M 1 6 L 6 2 L 11 6 L 6 10 z" fill={color} stroke="none" />
      )}
      {kind === 'circle' && (
        <circle
          cx="6"
          cy="6"
          r="3.5"
          fill="var(--card)"
          stroke={color}
          strokeWidth="1.6"
        />
      )}
      {kind === 'crowfoot' && (
        <path
          d="M 1 2 L 10 6 M 1 6 L 10 6 M 1 10 L 10 6"
          fill="none"
          stroke={color}
          strokeWidth="1.5"
          strokeLinecap="round"
        />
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
