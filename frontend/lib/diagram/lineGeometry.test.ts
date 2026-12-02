/** @vitest-environment happy-dom */

import { describe, expect, it } from 'vitest';

import {
  defaultLineGeometryForShape,
  isInteractiveLineShape,
  normalizeLineBounds,
  quadraticControlFromMidpoint,
  resolveLineGeometry,
  snapAnglePoint,
} from './lineGeometry';

describe('lineGeometry', () => {
  it('identifies 1D interactive line shapes separately from 2D block arrows', () => {
    expect(isInteractiveLineShape('arrow.line')).toBe(true);
    expect(isInteractiveLineShape('arrow.right')).toBe(true);
    expect(isInteractiveLineShape('arrow.dashed_right')).toBe(true);
    expect(isInteractiveLineShape('arrow.curved_right')).toBe(true);
    expect(isInteractiveLineShape('arrow.block_right')).toBe(false);
    expect(isInteractiveLineShape('basic.star')).toBe(false);
  });

  it('computes a quadratic Bézier control point whose midpoint passes exactly through mid', () => {
    const start = { x: 20, y: 80 };
    const end = { x: 180, y: 80 };
    const mid = { x: 110, y: 30 };
    const ctrl = quadraticControlFromMidpoint(start, end, mid);

    // Evaluate B(0.5) = 0.25*start + 0.5*ctrl + 0.25*end
    const bx = 0.25 * start.x + 0.5 * ctrl.x + 0.25 * end.x;
    const by = 0.25 * start.y + 0.5 * ctrl.y + 0.25 * end.y;
    expect(bx).toBeCloseTo(mid.x, 5);
    expect(by).toBeCloseTo(mid.y, 5);
  });

  it('normalizes diagonal and curved endpoints into a compact positive bounding box', () => {
    const absStart = { x: 300, y: 220 };
    const absEnd = { x: 140, y: 90 };
    const absMid = { x: 260, y: 110 };

    const norm = normalizeLineBounds(absStart, absEnd, absMid, 20);
    expect(norm.width).toBeGreaterThanOrEqual(44);
    expect(norm.height).toBeGreaterThanOrEqual(44);
    expect(norm.localStart.x).toBeCloseTo(absStart.x - norm.x, 0);
    expect(norm.localStart.y).toBeCloseTo(absStart.y - norm.y, 0);
    expect(norm.localEnd.x).toBeCloseTo(absEnd.x - norm.x, 0);
    expect(norm.localEnd.y).toBeCloseTo(absEnd.y - norm.y, 0);
    expect(norm.localMid).not.toBeNull();
    expect(norm.localMid!.y).toBeGreaterThanOrEqual(0);
    expect(norm.localMid!.y).toBeLessThanOrEqual(norm.height);
  });

  it('preserves default orientation markers and merges custom overrides', () => {
    const bidir = defaultLineGeometryForShape('arrow.bidirectional', 140, 60);
    expect(bidir.markerStart).toBe('arrow');
    expect(bidir.markerEnd).toBe('arrow');

    const overridden = resolveLineGeometry('arrow.right', 140, 60, {
      lineMarkerEnd: 'diamondfilled',
      lineControl: null,
    });
    expect(overridden.markerEnd).toBe('diamondfilled');
    expect(overridden.mid).toBeNull();
  });

  it('snaps angles cleanly to 15-degree steps when Shift is held', () => {
    const snapped = snapAnglePoint({ x: 0, y: 0 }, { x: 100, y: 3 }, 15);
    expect(snapped.x).toBeCloseTo(100, 0);
    expect(Math.abs(snapped.y)).toBeLessThan(1);
  });
});
