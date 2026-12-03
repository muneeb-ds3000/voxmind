/** @vitest-environment happy-dom */

import { describe, expect, it } from 'vitest';

import { computeRotatedResize, rotatedCursorForHandle } from './rotatedResize';

function rotatedCornerWorld(
  rect: { x: number; y: number; width: number; height: number },
  rotDeg: number,
  sx: -1 | 1,
  sy: -1 | 1,
) {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const lx = (sx * rect.width) / 2;
  const ly = (sy * rect.height) / 2;
  const rad = (rotDeg * Math.PI) / 180;
  return {
    x: cx + lx * Math.cos(rad) - ly * Math.sin(rad),
    y: cy + lx * Math.sin(rad) + ly * Math.cos(rad),
  };
}

describe('rotatedResize', () => {
  it('keeps the opposite corner stationary in world coordinates at 0, 45, 90, and 135 degrees', () => {
    const initial = { x: 100, y: 120, width: 160, height: 80 };

    for (const rotationDeg of [0, 45, 90, 135]) {
      const topLeftBefore = rotatedCornerWorld(initial, rotationDeg, -1, -1);
      const next = computeRotatedResize({
        ...initial,
        rotationDeg,
        handle: 'bottom-right',
        dxWorld: 36,
        dyWorld: -18,
        minWidth: 24,
        minHeight: 20,
      });
      const topLeftAfter = rotatedCornerWorld(next, rotationDeg, -1, -1);
      expect(Math.hypot(topLeftAfter.x - topLeftBefore.x, topLeftAfter.y - topLeftBefore.y)).toBeLessThan(0.2);
    }
  });

  it('clamps to minimum dimensions without drifting the opposite anchor', () => {
    const initial = { x: 200, y: 200, width: 100, height: 60 };
    const rightAnchorBefore = rotatedCornerWorld(initial, 90, 1, 1);
    const next = computeRotatedResize({
      ...initial,
      rotationDeg: 90,
      handle: 'top-left',
      dxWorld: 500,
      dyWorld: 500,
      minWidth: 32,
      minHeight: 24,
    });
    expect(next.width).toBeGreaterThanOrEqual(32);
    expect(next.height).toBeGreaterThanOrEqual(24);
    const rightAnchorAfter = rotatedCornerWorld(next, 90, 1, 1);
    expect(Math.hypot(rightAnchorAfter.x - rightAnchorBefore.x, rightAnchorAfter.y - rightAnchorBefore.y)).toBeLessThan(0.2);
  });

  it('computes accurate screen resize cursors after rotation', () => {
    expect(rotatedCursorForHandle('right', 0)).toBe('ew-resize');
    expect(rotatedCursorForHandle('right', 90)).toBe('ns-resize');
    expect(rotatedCursorForHandle('top-right', 0)).toBe('nesw-resize');
    expect(rotatedCursorForHandle('top-right', 45)).toBe('ew-resize');
  });
});
