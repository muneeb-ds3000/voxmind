/** @vitest-environment happy-dom */

import { describe, expect, it } from 'vitest';

import { computeNestedGridLayers, ZOOM_PRESETS } from './cartesianGrid';

describe('cartesianGrid', () => {
  it('uses fixed power-of-5 nested world boxes whose screen size grows on zoom', () => {
    const at1 = computeNestedGridLayers(1);
    const at2 = computeNestedGridLayers(1.2);
    const [inner1, mid1, outer1] = at1;
    const [, mid2] = at2;

    expect(outer1.gap).toBeCloseTo(mid1.gap * 5, 6);
    expect(mid1.gap).toBeCloseTo(inner1.gap * 5, 6);
    // Same world box grows physically on screen as user zooms in from 100% -> 120%
    expect(mid2.gap).toBeCloseTo(mid1.gap, 6);
    expect(mid2.gap * 1.2).toBeGreaterThan(mid1.gap * 1);
    expect(mid2.opacity).toBeGreaterThan(mid1.opacity);
  });

  it('hands off opacity seamlessly with C0 continuity across the 125px subdivision boundary', () => {
    const below = computeNestedGridLayers(1.249);
    const above = computeNestedGridLayers(1.251);

    // Just below 125px: mid (~1.0 opacity) becomes outer (1.0), inner (~0.42) becomes mid (~0.42)
    expect(below[1].opacity).toBeGreaterThan(0.95);
    expect(above[2].opacity).toBe(1);
    expect(Math.abs(below[0].opacity - above[1].opacity)).toBeLessThan(0.03);
    expect(above[0].opacity).toBe(0);
  });

  it('supports the full 5% to 16,000% zoom range cleanly', () => {
    for (const zoom of [0.05, 0.25, 1, 4, 16, 80, 160]) {
      const layers = computeNestedGridLayers(zoom);
      expect(layers).toHaveLength(3);
      const midPx = layers[1].gap * zoom;
      expect(midPx).toBeGreaterThanOrEqual(24.9);
      expect(midPx).toBeLessThan(125.1);
    }
    expect(ZOOM_PRESETS[0]).toBe(0.05);
    expect(ZOOM_PRESETS[ZOOM_PRESETS.length - 1]).toBe(160);
  });
});
