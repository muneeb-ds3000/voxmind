/** @vitest-environment happy-dom */

import { describe, expect, it } from 'vitest';

import {
  buildShapeContourPorts,
  getAbsoluteShapeContourPoints,
  resolveShapeBoundary,
} from './shapeBoundary';

describe('shapeBoundary', () => {
  it('places cylinder ports directly on the curved ellipses and vertical walls', () => {
    const profile = resolveShapeBoundary('db.cylinder');
    expect(profile.kind).toBe('cylinder');

    const { mainPorts, perimeterPorts } = buildShapeContourPorts('db.cylinder');
    const byId = new Map(mainPorts.map((p) => [p.id, p]));

    expect(byId.get('n')?.x).toBeCloseTo(0.5, 6);
    expect(byId.get('n')?.y).toBeCloseTo(0.07, 6);
    expect(byId.get('s')?.x).toBeCloseTo(0.5, 6);
    expect(byId.get('s')?.y).toBeCloseTo(0.93, 6);
    expect(byId.get('w')?.x).toBeCloseTo(0.04, 6);
    expect(byId.get('w')?.y).toBeCloseTo(0.5, 6);
    expect(byId.get('e')?.x).toBeCloseTo(0.96, 6);
    expect(byId.get('e')?.y).toBeCloseTo(0.5, 6);

    for (const port of perimeterPorts) {
      if (port.side === 'top') {
        const eq = Math.pow((port.x - 0.5) / 0.46, 2) + Math.pow((port.y - 0.16) / 0.09, 2);
        expect(eq).toBeCloseTo(1, 4);
      } else if (port.side === 'bottom') {
        const eq = Math.pow((port.x - 0.5) / 0.46, 2) + Math.pow((port.y - 0.84) / 0.09, 2);
        expect(eq).toBeCloseTo(1, 4);
      } else if (port.side === 'left') {
        expect(port.x).toBeCloseTo(0.04, 6);
      } else if (port.side === 'right') {
        expect(port.x).toBeCloseTo(0.96, 6);
      }
    }
  });

  it('places circle and ellipse ports on exact SVG stroke radii without outer air gap', () => {
    const { mainPorts, perimeterPorts } = buildShapeContourPorts('basic.circle');
    for (const port of [...mainPorts, ...perimeterPorts]) {
      const r = Math.hypot(port.x - 0.5, port.y - 0.5);
      expect(r).toBeCloseTo(0.45, 4);
    }
  });

  it('places diamond ports strictly along the inset polygon edges', () => {
    const { mainPorts, perimeterPorts } = buildShapeContourPorts('flowchart.decision');
    for (const port of [...mainPorts, ...perimeterPorts]) {
      const l1 = Math.abs(port.x - 0.5) / 0.47 + Math.abs(port.y - 0.5) / 0.47;
      expect(l1).toBeCloseTo(1, 4);
    }
  });

  it('projects triangle east/west ports onto slanted triangle sides', () => {
    const { mainPorts } = buildShapeContourPorts('basic.triangle');
    const byId = new Map(mainPorts.map((p) => [p.id, p]));
    expect(byId.get('n')?.x).toBeCloseTo(0.5, 4);
    expect(byId.get('n')?.y).toBeCloseTo(4 / 90, 4);
    expect(byId.get('w')?.x).toBeCloseTo(0.27, 4);
    expect(byId.get('w')?.y).toBeCloseTo(0.5, 4);
    expect(byId.get('e')?.x).toBeCloseTo(0.73, 4);
    expect(byId.get('e')?.y).toBeCloseTo(0.5, 4);
    expect(byId.get('s')?.x).toBeCloseTo(0.5, 4);
    expect(byId.get('s')?.y).toBeCloseTo(86 / 90, 4);
  });

  it('keeps card borders flush at [0, 1] and scales absolute world snap points accurately', () => {
    const pts = getAbsoluteShapeContourPoints({
      shapeId: 'db.cylinder',
      x: 100,
      y: 200,
      width: 100,
      height: 100,
    });
    const west = pts.find((p) => p.id.startsWith('w-'));
    expect(west).toEqual({ id: 'w-3', side: 'left', x: 104, y: 250 });

    const frame = resolveShapeBoundary('core.frame');
    expect(frame).toEqual({ kind: 'card-rect', ix: 0, iy: 0 });
  });
});
