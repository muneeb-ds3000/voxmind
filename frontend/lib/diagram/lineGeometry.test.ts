/** @vitest-environment happy-dom */

import { describe, expect, it } from 'vitest';

import {
  buildLinePath,
  collapseWaypointsForMode,
  computePolylineLabelAnchor,
  computeSegmentMidpoints,
  defaultLineGeometryForShape,
  insertWaypointOnNearestSegment,
  isInteractiveLineShape,
  normalizeLineBounds,
  normalizeMultiPointLineBounds,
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
    expect(isInteractiveLineShape('arrow.bent_right')).toBe(true);
    expect(isInteractiveLineShape('arrow.uturn')).toBe(true);
    expect(isInteractiveLineShape('arrow.block_right')).toBe(false);
    expect(isInteractiveLineShape('basic.star')).toBe(false);

    const bent = defaultLineGeometryForShape('arrow.bent_right', 140, 100);
    expect(bent.waypoints).toHaveLength(1);
    expect(bent.markerEnd).toBe('arrow');

    const uturn = defaultLineGeometryForShape('arrow.uturn', 140, 100);
    expect(uturn.waypoints).toHaveLength(2);
    expect(uturn.roundedCorners).toBe(true);
    expect(uturn.markerEnd).toBe('arrow');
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

  it('supports recursive polyline splitting and smooth spline curving across multiple waypoints', () => {
    const pts3 = [
      { x: 0, y: 0 },
      { x: 50, y: 80 },
      { x: 100, y: 0 },
    ];
    expect(buildLinePath(pts3, 'polyline')).toBe('M 0 0 L 50 80 L 100 0');
    expect(buildLinePath(pts3, 'curve')).toContain('Q ');

    const mids = computeSegmentMidpoints(pts3);
    expect(mids).toEqual([
      { x: 25, y: 40 },
      { x: 75, y: 40 },
    ]);

    const nextInterior = insertWaypointOnNearestSegment(pts3, { x: 80, y: 20 });
    expect(nextInterior).toHaveLength(2);
    expect(nextInterior[0]).toEqual({ x: 50, y: 80 });
    expect(nextInterior[1]).toEqual({ x: 80, y: 20 });

    const pts4 = [pts3[0], ...nextInterior, pts3[2]];
    expect(buildLinePath(pts4, 'curve')).toContain('C ');
    const anchor = computePolylineLabelAnchor([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
    ]);
    expect(anchor.x).toBeCloseTo(100, 4);
    expect(anchor.y).toBeCloseTo(0, 4);

    const multiNorm = normalizeMultiPointLineBounds(
      { x: 10, y: 20 },
      { x: 210, y: 120 },
      [
        { x: 80, y: -10 },
        { x: 160, y: 160 },
      ],
      'polyline',
    );
    expect(multiNorm.localWaypoints).toHaveLength(2);
    expect(multiNorm.localWaypoints[0].y).toBeGreaterThan(0);
    expect(multiNorm.localWaypoints[1].y).toBeLessThan(multiNorm.height);
  });

  it('preserves default orientation markers and merges custom overrides', () => {
    const bidir = defaultLineGeometryForShape('arrow.bidirectional', 140, 60);
    expect(bidir.markerStart).toBe('arrow');
    expect(bidir.markerEnd).toBe('arrow');
    expect(bidir.bendMode).toBe('polyline');

    const overridden = resolveLineGeometry('arrow.right', 140, 60, {
      lineMarkerEnd: 'diamondfilled',
      lineControl: null,
    });
    expect(overridden.markerEnd).toBe('diamondfilled');
    expect(overridden.mid).toBeNull();
    expect(overridden.waypoints).toEqual([]);
  });

  it('snaps angles cleanly to 15-degree steps when Shift is held', () => {
    const snapped = snapAnglePoint({ x: 0, y: 0 }, { x: 100, y: 3 }, 15);
    expect(snapped.x).toBeCloseTo(100, 0);
    expect(Math.abs(snapped.y)).toBeLessThan(1);
  });

  it('rounds polyline bend corners cleanly and keeps curve split dots directly on the spline', () => {
    const cornerPts = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
    ];
    const sharp = buildLinePath(cornerPts, 'polyline', 0);
    const rounded = buildLinePath(cornerPts, 'polyline', 14);
    expect(sharp).toBe('M 0 0 L 100 0 L 100 100');
    expect(rounded).toBe('M 0 0 L 86 0 Q 100 0 100 14 L 100 100');

    // Clamp radius on short segments (length 20 -> max rad = 9)
    const clamped = buildLinePath(
      [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 20 },
      ],
      'polyline',
      30,
    );
    expect(clamped).toBe('M 0 0 L 11 0 Q 20 0 20 9 L 20 20');

    // In 3-point curve mode, midpoints must lie ON quadratic Bezier B(0.25) & B(0.75)
    const pts3 = [
      { x: 0, y: 0 },
      { x: 50, y: 80 },
      { x: 100, y: 0 },
    ];
    const ctrl = quadraticControlFromMidpoint(pts3[0], pts3[2], pts3[1]);
    const curveMids = computeSegmentMidpoints(pts3, 'curve');
    expect(curveMids).toHaveLength(2);
    const b25x = 0.5625 * pts3[0].x + 0.375 * ctrl.x + 0.0625 * pts3[2].x;
    const b25y = 0.5625 * pts3[0].y + 0.375 * ctrl.y + 0.0625 * pts3[2].y;
    const b75x = 0.0625 * pts3[0].x + 0.375 * ctrl.x + 0.5625 * pts3[2].x;
    const b75y = 0.0625 * pts3[0].y + 0.375 * ctrl.y + 0.5625 * pts3[2].y;
    expect(curveMids[0].x).toBeCloseTo(b25x, 5);
    expect(curveMids[0].y).toBeCloseTo(b25y, 5);
    expect(curveMids[1].x).toBeCloseTo(b75x, 5);
    expect(curveMids[1].y).toBeCloseTo(b75y, 5);

    // Arc (1-dot curve) mode shows 1 midpoint when straight, 0 split dots when bent, and collapses multi-waypoints
    expect(computeSegmentMidpoints([pts3[0], pts3[2]], 'arc')).toEqual([{ x: 50, y: 0 }]);
    expect(computeSegmentMidpoints(pts3, 'arc')).toEqual([]);
    expect(
      collapseWaypointsForMode(
        [
          { x: 20, y: 40 },
          { x: 50, y: 90 },
          { x: 80, y: 40 },
        ],
        'arc',
      ),
    ).toEqual([{ x: 50, y: 90 }]);
  });
});
