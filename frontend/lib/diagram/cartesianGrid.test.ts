/** @vitest-environment happy-dom */

import { describe, expect, it } from 'vitest';

import { computeAdaptiveGridStep, ZOOM_PRESETS } from './cartesianGrid';

describe('cartesianGrid', () => {
  it('maintains crisp screen-space cell density from 5% to 16,000% zoom', () => {
    for (const zoom of [0.05, 0.25, 1, 4, 16, 80, 160]) {
      const { minorGap, majorGap } = computeAdaptiveGridStep(zoom);
      const screenPx = minorGap * zoom;
      expect(screenPx).toBeGreaterThanOrEqual(10);
      expect(screenPx).toBeLessThanOrEqual(60);
      expect(majorGap).toBeCloseTo(minorGap * 5, 6);
    }
  });

  it('includes full Draw.io range up to 16000% in presets', () => {
    expect(ZOOM_PRESETS[0]).toBe(0.05);
    expect(ZOOM_PRESETS[ZOOM_PRESETS.length - 1]).toBe(160);
  });
});
