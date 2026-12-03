'use client';

import type { ReactNode } from 'react';

import type { DiagramEdgeMarkerKind } from '@/lib/api/endpoints';

export interface MarkerCatalogItem {
  value: DiagramEdgeMarkerKind;
  label: string;
}

/**
 * Draw.io-inspired 35 endpoint markers ordered cleanly across 6 columns x 6 rows
 * (None + Classic/Block/Open/Half/Dot/Diamond/Circle/UML/ERD/Socket/Multi-head).
 */
export const MARKER_CATALOG: readonly MarkerCatalogItem[] = [
  // Row 1
  { value: 'none', label: 'None (Plain Line)' },
  { value: 'arrowclosed', label: 'Classic Arrow (Filled)' },
  { value: 'arrowclosed_thin', label: 'Classic Thin Arrow (Filled)' },
  { value: 'arrow', label: 'Open Arrow (Wide)' },
  { value: 'arrow_thin', label: 'Open Arrow (Narrow)' },
  { value: 'open_half', label: 'Open Half Arrow' },
  // Row 2
  { value: 'trianglefilled', label: 'Block Triangle (Wide)' },
  { value: 'trianglefilled_thin', label: 'Block Triangle (Thin)' },
  { value: 'half_filled', label: 'Half Filled Triangle' },
  { value: 'circlefilled', label: 'Filled Circle (Dot)' },
  { value: 'diamondfilled', label: 'Filled Diamond (Wide)' },
  { value: 'diamondfilled_thin', label: 'Filled Diamond (Thin)' },
  // Row 3
  { value: 'classic_open', label: 'Classic Arrow (Open)' },
  { value: 'arrow_barbed', label: 'Barbed Async Arrow' },
  { value: 'triangle', label: 'Hollow Triangle (UML Generalization)' },
  { value: 'triangle_thin', label: 'Hollow Thin Triangle' },
  { value: 'half_hollow', label: 'Hollow Half Triangle' },
  { value: 'circle', label: 'Hollow Circle' },
  // Row 4
  { value: 'diamond', label: 'Hollow Diamond (UML Aggregation)' },
  { value: 'diamond_thin', label: 'Hollow Thin Diamond' },
  { value: 'box', label: 'Hollow Box (Square)' },
  { value: 'box_filled', label: 'Filled Box (Square)' },
  { value: 'socket', label: 'Socket Arc (Required Interface)' },
  { value: 'slash', label: 'Diagonal Slash' },
  // Row 5
  { value: 'circle_plus', label: 'Circle Plus (Sub-flow)' },
  { value: 'circle_small', label: 'Small Hollow Circle' },
  { value: 'tee', label: 'Flat T-Bar (Perpendicular)' },
  { value: 'cross', label: 'Destruction Cross (X)' },
  { value: 'crow_one', label: 'ERD: One ( | )' },
  { value: 'crow_only_one', label: 'ERD: Only One ( || )' },
  // Row 6
  { value: 'crow_many', label: 'ERD: Many ( < )' },
  { value: 'crow_one_many', label: 'ERD: One or Many ( |< )' },
  { value: 'crow_zero_one', label: 'ERD: Zero or One ( O| )' },
  { value: 'crow_zero_many', label: 'ERD: Zero or Many ( O< )' },
  { value: 'double_triangle', label: 'Double Hollow Triangle' },
  { value: 'double_trianglefilled', label: 'Double Filled Triangle' },
] as const;

export function getMarkerLabel(kind: DiagramEdgeMarkerKind): string {
  if (kind === 'crowfoot') return 'ERD: One or Many ( |< )';
  return MARKER_CATALOG.find((item) => item.value === kind)?.label ?? kind;
}

function renderMarkerShapePrimitives(
  kind: DiagramEdgeMarkerKind,
  strokeColor: string,
  hollowFill: string,
): ReactNode {
  switch (kind) {
    case 'none':
      return null;
    case 'arrowclosed':
      return <path d="M 3 2.5 L 14 7 L 3 11.5 L 6 7 z" fill={strokeColor} stroke="none" />;
    case 'arrowclosed_thin':
      return <path d="M 5 3.8 L 14 7 L 5 10.2 L 7.5 7 z" fill={strokeColor} stroke="none" />;
    case 'arrow':
      return (
        <path
          d="M 4 2.5 L 14 7 L 4 11.5"
          fill="none"
          stroke={strokeColor}
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    case 'arrow_thin':
      return (
        <path
          d="M 5.5 3.6 L 14 7 L 5.5 10.4"
          fill="none"
          stroke={strokeColor}
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    case 'open_half':
      return (
        <path
          d="M 4.5 2.5 L 14 7"
          fill="none"
          stroke={strokeColor}
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    case 'trianglefilled':
      return <path d="M 3 2 L 14 7 L 3 12 z" fill={strokeColor} stroke="none" />;
    case 'trianglefilled_thin':
      return <path d="M 4.5 3.6 L 14 7 L 4.5 10.4 z" fill={strokeColor} stroke="none" />;
    case 'half_filled':
      return <path d="M 3.5 2.5 L 14 7 L 3.5 7 z" fill={strokeColor} stroke="none" />;
    case 'circlefilled':
      return <circle cx="10.2" cy="7" r="3.8" fill={strokeColor} stroke="none" />;
    case 'diamondfilled':
      return <path d="M 2 7 L 8 2.5 L 14 7 L 8 11.5 z" fill={strokeColor} stroke="none" />;
    case 'diamondfilled_thin':
      return <path d="M 3.5 7 L 8.75 3.6 L 14 7 L 8.75 10.4 z" fill={strokeColor} stroke="none" />;
    case 'classic_open':
      return (
        <path
          d="M 3.5 2.5 L 14 7 L 3.5 11.5 L 6.5 7 z"
          fill={hollowFill}
          stroke={strokeColor}
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      );
    case 'arrow_barbed':
      return (
        <path
          d="M 3.5 2.5 L 14 7 L 3.5 11.5 L 7 7 z"
          fill="none"
          stroke={strokeColor}
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      );
    case 'triangle':
      return (
        <path
          d="M 3 2 L 14 7 L 3 12 z"
          fill={hollowFill}
          stroke={strokeColor}
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      );
    case 'triangle_thin':
      return (
        <path
          d="M 4.5 3.6 L 14 7 L 4.5 10.4 z"
          fill={hollowFill}
          stroke={strokeColor}
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      );
    case 'half_hollow':
      return (
        <path
          d="M 3.5 2.5 L 14 7 L 3.5 7 z"
          fill={hollowFill}
          stroke={strokeColor}
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      );
    case 'circle':
      return (
        <circle
          cx="10.2"
          cy="7"
          r="3.8"
          fill={hollowFill}
          stroke={strokeColor}
          strokeWidth="1.6"
        />
      );
    case 'diamond':
      return (
        <path
          d="M 2 7 L 8 2.5 L 14 7 L 8 11.5 z"
          fill={hollowFill}
          stroke={strokeColor}
          strokeWidth="1.5"
        />
      );
    case 'diamond_thin':
      return (
        <path
          d="M 3.5 7 L 8.75 3.6 L 14 7 L 8.75 10.4 z"
          fill={hollowFill}
          stroke={strokeColor}
          strokeWidth="1.4"
        />
      );
    case 'box':
      return (
        <rect
          x="6.4"
          y="3.2"
          width="7.6"
          height="7.6"
          fill={hollowFill}
          stroke={strokeColor}
          strokeWidth="1.5"
        />
      );
    case 'box_filled':
      return <rect x="6.4" y="3.2" width="7.6" height="7.6" fill={strokeColor} stroke="none" />;
    case 'socket':
      return (
        <path
          d="M 14 2 A 5 5 0 0 0 14 12"
          fill="none"
          stroke={strokeColor}
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      );
    case 'slash':
      return (
        <path
          d="M 13.2 2.5 L 6.8 11.5"
          fill="none"
          stroke={strokeColor}
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      );
    case 'cross':
      return (
        <path
          d="M 5.5 3 L 13.5 11 M 13.5 3 L 5.5 11"
          fill="none"
          stroke={strokeColor}
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      );
    case 'circle_plus':
      return (
        <g fill="none" stroke={strokeColor} strokeWidth="1.5">
          <circle cx="9.8" cy="7" r="4.1" fill={hollowFill} />
          <line x1="9.8" y1="4.4" x2="9.8" y2="9.6" strokeLinecap="round" />
          <line x1="7.2" y1="7" x2="12.4" y2="7" strokeLinecap="round" />
        </g>
      );
    case 'circle_small':
      return (
        <circle
          cx="11.2"
          cy="7"
          r="2.6"
          fill={hollowFill}
          stroke={strokeColor}
          strokeWidth="1.5"
        />
      );
    case 'tee':
      return (
        <path
          d="M 13.2 2.2 L 13.2 11.8"
          fill="none"
          stroke={strokeColor}
          strokeWidth="2.1"
          strokeLinecap="round"
        />
      );
    case 'crow_one':
      return (
        <path
          d="M 11.5 2 L 11.5 12"
          fill="none"
          stroke={strokeColor}
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      );
    case 'crow_only_one':
      return (
        <g fill="none" stroke={strokeColor} strokeWidth="1.7" strokeLinecap="round">
          <line x1="9.2" y1="2" x2="9.2" y2="12" />
          <line x1="12.8" y1="2" x2="12.8" y2="12" />
        </g>
      );
    case 'crow_many':
      return (
        <path
          d="M 6 7 L 14 2 M 6 7 L 14 7 M 6 7 L 14 12"
          fill="none"
          stroke={strokeColor}
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      );
    case 'crow_one_many':
    case 'crowfoot':
      return (
        <g fill="none" stroke={strokeColor} strokeWidth="1.6" strokeLinecap="round">
          <line x1="6.5" y1="2" x2="6.5" y2="12" />
          <path d="M 6.5 7 L 14 2 M 6.5 7 L 14 7 M 6.5 7 L 14 12" />
        </g>
      );
    case 'crow_zero_one':
      return (
        <g fill="none" stroke={strokeColor} strokeWidth="1.6">
          <circle cx="6.5" cy="7" r="2.8" fill={hollowFill} />
          <line x1="12.5" y1="2" x2="12.5" y2="12" strokeWidth="1.8" strokeLinecap="round" />
        </g>
      );
    case 'crow_zero_many':
      return (
        <g fill="none" stroke={strokeColor} strokeWidth="1.6" strokeLinecap="round">
          <circle cx="4" cy="7" r="2.6" fill={hollowFill} />
          <path d="M 7 7 L 14 2 M 7 7 L 14 7 M 7 7 L 14 12" />
        </g>
      );
    case 'double_triangle':
      return (
        <g fill={hollowFill} stroke={strokeColor} strokeWidth="1.3" strokeLinejoin="round">
          <path d="M 2 3 L 8.5 7 L 2 11 z" />
          <path d="M 7.5 3 L 14 7 L 7.5 11 z" />
        </g>
      );
    case 'double_trianglefilled':
      return (
        <g fill={strokeColor} stroke="none">
          <path d="M 2 3 L 8.5 7 L 2 11 z" />
          <path d="M 7.5 3 L 14 7 L 7.5 11 z" />
        </g>
      );
  }
}

/**
 * Shared SVG `<marker>` definitions used by both `DiagramEdge` connectors and
 * standalone `InteractiveLineNode` arrows/lines. All marker tips align flush at `x=14` (`refX=14`).
 */
export function renderLineMarkerDef(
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
      {renderMarkerShapePrimitives(kind, color, 'var(--card)')}
    </marker>
  );
}

/**
 * Visual endpoint glyph icon for dropdown buttons & 6-column picker popovers
 * (rendered facing left when `direction="start"` and right when `direction="end"`).
 */
export function renderMarkerGlyphSvg(
  kind: DiagramEdgeMarkerKind,
  direction: 'start' | 'end',
  className = 'h-4 w-7',
) {
  const shaftEnd =
    kind === 'none'
      ? 24
      : kind === 'socket'
        ? 19
        : kind === 'crow_many' ||
            kind === 'crow_one_many' ||
            kind === 'crow_zero_many' ||
            kind === 'double_triangle' ||
            kind === 'double_trianglefilled'
          ? 14
          : 18;

  return (
    <svg
      viewBox="0 0 28 16"
      className={className}
      aria-hidden="true"
    >
      <g transform={direction === 'start' ? 'translate(28, 0) scale(-1, 1)' : undefined}>
        <line
          x1="3"
          y1="8"
          x2={shaftEnd}
          y2="8"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
        {kind !== 'none' && (
          <g transform="translate(11, 1)">
            {renderMarkerShapePrimitives(kind, 'currentColor', 'var(--card)')}
          </g>
        )}
      </g>
    </svg>
  );
}
