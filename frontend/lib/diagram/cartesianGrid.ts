export const ZOOM_PRESETS = [
  0.05,
  0.1,
  0.25,
  0.5,
  0.75,
  1,
  1.5,
  2,
  4,
  8,
  16,
  40,
  80,
  160,
] as const;

export interface NestedGridLayer {
  id: 'outer' | 'mid' | 'inner';
  gap: number;
  lineWidth: number;
  /** Relative opacity in `[0, 1]` before theme color alpha scaling. */
  opacity: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/**
 * Fixed world-anchored power-of-5 Cartesian grid hierarchy (`100 * 5^k`).
 * Each box physically grows from 25px -> 125px on screen as you zoom in, while
 * a 5x5 nested sub-grid smoothly fades in inside each box with C0 continuity.
 */
export function computeNestedGridLayers(zoom: number): NestedGridLayer[] {
  const safeZoom = Math.max(0.01, zoom);
  // Choose integer k so `midGap * zoom` falls inside [25, 125) screen px.
  const k = Math.floor(Math.log(125 / (100 * safeZoom)) / Math.log(5));
  const midGap = 100 * Math.pow(5, k);
  const outerGap = midGap * 5;
  const innerGap = midGap / 5;

  const midPx = midGap * safeZoom;
  const innerPx = innerGap * safeZoom;

  const tMid = clamp01((midPx - 25) / 100);
  const midOpacity = 0.42 + 0.58 * tMid;
  const innerOpacity =
    innerPx <= 8 ? 0 : clamp01((innerPx - 8) / 17) * 0.42;

  return [
    { id: 'inner', gap: innerGap, lineWidth: 0.9, opacity: innerOpacity },
    { id: 'mid', gap: midGap, lineWidth: 1.1, opacity: midOpacity },
    { id: 'outer', gap: outerGap, lineWidth: 1.35, opacity: 1 },
  ];
}
