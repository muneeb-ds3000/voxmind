'use client';

import type { DiagramEdgeMarkerKind } from '@/lib/api/endpoints';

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
      {kind === 'arrowclosed' && (
        <path d="M 3 2.5 L 14 7 L 3 11.5 z" fill={color} stroke="none" />
      )}
      {kind === 'arrow' && (
        <path
          d="M 4 2.5 L 14 7 L 4 11.5"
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
          cx="10.2"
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
          d="M 12 2 L 12 12"
          fill="none"
          stroke={color}
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      )}
      {kind === 'crow_zero_one' && (
        <g fill="none" stroke={color} strokeWidth="1.6">
          <circle cx="6.5" cy="7" r="2.8" fill="var(--card)" />
          <line x1="12.5" y1="2" x2="12.5" y2="12" strokeWidth="1.8" strokeLinecap="round" />
        </g>
      )}
      {(kind === 'crow_one_many' || kind === 'crowfoot') && (
        <g fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round">
          <line x1="6.5" y1="2" x2="6.5" y2="12" />
          <path d="M 6.5 7 L 14 2 M 6.5 7 L 14 7 M 6.5 7 L 14 12" />
        </g>
      )}
      {kind === 'crow_zero_many' && (
        <g fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round">
          <circle cx="4" cy="7" r="2.6" fill="var(--card)" />
          <path d="M 7 7 L 14 2 M 7 7 L 14 7 M 7 7 L 14 12" />
        </g>
      )}
    </marker>
  );
}
