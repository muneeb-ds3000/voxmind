/** @vitest-environment happy-dom */

import { describe, expect, it } from 'vitest';

import {
  computeFixedGridLayers,
  MAJOR_GRID_GAP,
  MINOR_GRID_GAP,
  ZOOM_PRESETS,
} from './cartesianGrid';

describe('cartesianGrid', () => {
  it('uses a fixed Draw.io 4x4 minor/major grid that never rescales or subdivides on zoom-in', () => {
    expect(MINOR_GRID_GAP).toBe(10);
    expect(MAJOR_GRID_GAP).toBe(40);

    for (const zoom of [1, 5.12, 16, 160]) {
      const layers = computeFixedGridLayers(zoom);
      expect(layers).toHaveLength(2);
      const [minor, major] = layers;

      expect(minor.id).toBe('minor');
      expect(major.id).toBe('major');
      expect(minor.gap).toBe(10);
      expect(major.gap).toBe(40);
      expect(minor.opacity).toBe(1);
      expect(major.opacity).toBe(1);
    }

    const at512 = computeFixedGridLayers(5.12);
    expect(at512[0].gap * 5.12).toBeCloseTo(51.2, 6);
    expect(at512[1].gap * 5.12).toBeCloseTo(204.8, 6);
  });

  it('gracefully fades sub-pixel minor grid only on extreme zoom-out', () => {
    const at5pct = computeFixedGridLayers(0.05);
    expect(at5pct[0].opacity).toBe(0);
    expect(at5pct[1].opacity).toBe(0);

    const at25pct = computeFixedGridLayers(0.25);
    expect(at25pct[0].opacity).toBe(0);
    expect(at25pct[1].opacity).toBe(1);

    expect(ZOOM_PRESETS[0]).toBe(0.05);
    expect(ZOOM_PRESETS[ZOOM_PRESETS.length - 1]).toBe(160);
  });
});
