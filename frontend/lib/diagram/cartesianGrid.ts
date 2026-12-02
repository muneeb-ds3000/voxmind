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

/**
 * Compute world-space Cartesian minor & major grid intervals so screen spacing
 * remains visually crisp (~14px..50px per minor square) across 5%–16,000% zoom.
 */
export function computeAdaptiveGridStep(zoom: number): {
  minorGap: number;
  majorGap: number;
} {
  const safeZoom = Math.max(0.01, zoom);
  const rawStep = 22 / safeZoom;
  const pow10 = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / pow10;
  let nice: number;
  if (norm < 1.5) {
    nice = 1;
  } else if (norm < 3.5) {
    nice = 2;
  } else if (norm < 7.5) {
    nice = 5;
  } else {
    nice = 10;
  }
  const minorGap = pow10 * nice;
  return {
    minorGap,
    majorGap: minorGap * 5,
  };
}
