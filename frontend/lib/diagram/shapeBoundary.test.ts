/** @vitest-environment happy-dom */

import { describe, expect, it } from 'vitest';

import {
  buildShapeContourPorts,
  getAbsoluteShapeContourPoints,
  mapMeetViewport,
  resolveShapeBoundary,
  transformPortForNode,
} from './shapeBoundary';
import type { DiagramShapeDefinition } from './types';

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

  it('places flowchart terminator pill ports strictly on the curved pill caps instead of an inscribed ellipse', () => {
    const profile = resolveShapeBoundary('flowchart.terminator', {
      id: 'flowchart.terminator',
      name: 'Terminator',
      category: 'Flowchart (ISO 5807)',
      tags: '',
      source: 'drawio',
      defaultWidth: 184,
      defaultHeight: 68,
      resizable: true,
      labelPlacement: 'inside',
      renderKind: 'parametric',
      colorMode: 'theme-tokens',
      ports: [],
      legacyShape: 'terminal',
      excalidrawHint: 'ellipse',
    });
    expect(profile.kind).toBe('pill');

    const { mainPorts, perimeterPorts } = buildShapeContourPorts('flowchart.terminator', undefined, {
      width: 184,
      height: 68,
    });
    expect(mainPorts.find((p) => p.id === 'w')?.x).toBeCloseTo(2 / 120, 4);
    expect(mainPorts.find((p) => p.id === 'e')?.x).toBeCloseTo(118 / 120, 4);

    // Top/bottom flat ports sit flush on iy = 2/50 and 1 - 2/50
    const topPorts = perimeterPorts.filter((p) => p.side === 'top');
    expect(topPorts.length).toBeGreaterThanOrEqual(2);
    for (const tp of topPorts) {
      expect(tp.y).toBeCloseTo(2 / 50, 4);
    }
  });

  it('maps meet-aspect shapes cleanly inside tall boxes and filters crowded sub-ports', () => {
    const mockAlertDef: DiagramShapeDefinition = {
      id: 'drawio.mockup_form_elements.alert_textbox',
      name: 'Alert Textbox',
      category: 'UI Wireframes & Mockups',
      tags: '',
      source: 'drawio',
      defaultWidth: 110,
      defaultHeight: 40,
      resizable: true,
      labelPlacement: 'below',
      renderKind: 'stencil-svg',
      viewBox: '0 0 713 70',
      svgBody: '<rect />',
      colorMode: 'theme-tokens',
      ports: [
        { id: 'n', x: 0.5, y: 0, side: 'top' },
        { id: 'e', x: 1, y: 0.5, side: 'right' },
        { id: 's', x: 0.5, y: 1, side: 'bottom' },
        { id: 'w', x: 0, y: 0.5, side: 'left' },
      ],
      legacyShape: 'process',
    };

    // Default unlocked mode stretches shapes edge-to-edge (preserveAspectRatio="none")
    const stretched = buildShapeContourPorts(mockAlertDef.id, mockAlertDef, {
      width: 110,
      height: 40,
      aspectLocked: false,
    });
    expect(stretched.mainPorts.find((p) => p.id === 'n')?.y).toBeCloseTo(0, 3);
    expect(stretched.mainPorts.find((p) => p.id === 's')?.y).toBeCloseTo(1, 3);

    // Aspect-locked mode preserves `xMidYMid meet` letterboxing inside tall boxes
    const { mainPorts, perimeterPorts } = buildShapeContourPorts(mockAlertDef.id, mockAlertDef, {
      width: 110,
      height: 40,
      aspectLocked: true,
    });
    const renH = 110 * (70 / 713);
    const expectedTopY = (40 - renH) / 2 / 40;
    const expectedBotY = 1 - expectedTopY;
    expect(mainPorts.find((p) => p.id === 'n')?.y).toBeCloseTo(expectedTopY, 3);
    expect(mainPorts.find((p) => p.id === 's')?.y).toBeCloseTo(expectedBotY, 3);
    // 10.8px tall side edges are < 11px from e/w main ports -> vertical sub-ports pruned cleanly
    expect(perimeterPorts.filter((p) => p.side === 'left' || p.side === 'right')).toHaveLength(0);
    expect(mapMeetViewport({ x: 0, y: 0 }, 713, 70, 110, 40).y).toBeCloseTo(expectedTopY, 3);
  });

  it('rotates shape ports in world pixel aspect ratio and updates side orientation', () => {
    const transformed = transformPortForNode(
      { id: 'n', x: 0.5, y: 0, side: 'top' },
      200,
      100,
      90,
    );
    expect(transformed.x).toBeCloseTo(0.75, 4);
    expect(transformed.y).toBeCloseTo(0.5, 4);
    expect(transformed.side).toBe('right');
  });
});
