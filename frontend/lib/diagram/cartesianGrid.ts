export const MIN_CANVAS_ZOOM = 0.05;
export const MAX_CANVAS_ZOOM = 10;

export const ZOOM_PRESETS = [
  0.05,
  0.1,
  0.25,
  0.5,
  0.75,
  1,
  1.5,
  2,
  3,
  4,
  6,
  8,
  10,
] as const;

export const MINOR_GRID_GAP = 10;
export const MAJOR_GRID_GAP = 40;

export interface FixedGridLayer {
  id: 'minor' | 'major';
  gap: number;
  lineWidth: number;
  /** Relative opacity in `[0, 1]` before theme color alpha scaling. */
  opacity: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/**
 * Draw.io-style fixed 4x4 Cartesian grid hierarchy (`gap = 10` minor, `gap = 40` major).
 * Never rescales or spawns nested inner grids when zooming in (100% -> 512% -> 16,000%):
 * each grid cell simply scales proportionally on screen. Only fades gracefully when
 * zoomed far out so sub-4px cells do not moiré into a solid sheet.
 */
export function computeFixedGridLayers(zoom: number): FixedGridLayer[] {
  const safeZoom = Math.max(0.01, zoom);
  const minorPx = MINOR_GRID_GAP * safeZoom;
  const majorPx = MAJOR_GRID_GAP * safeZoom;

  const minorOpacity = minorPx >= 6 ? 1 : clamp01((minorPx - 3) / 3);
  const majorOpacity = majorPx >= 6 ? 1 : clamp01((majorPx - 2) / 4);

  return [
    {
      id: 'minor',
      gap: MINOR_GRID_GAP,
      lineWidth: 0.85,
      opacity: minorOpacity,
    },
    {
      id: 'major',
      gap: MAJOR_GRID_GAP,
      lineWidth: 1.15,
      opacity: majorOpacity,
    },
  ];
}
