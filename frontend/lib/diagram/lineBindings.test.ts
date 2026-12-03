/** @vitest-environment happy-dom */

import { describe, expect, it } from 'vitest';

import type { DiagramRFNode } from '../utils/diagramLayout';
import { syncBoundInteractiveLines } from './lineBindings';

function makeShapeNode(
  id: string,
  shapeId: string,
  x: number,
  y: number,
  width: number,
  height: number,
  rotation = 0,
): DiagramRFNode {
  return {
    id,
    type: 'diagram',
    position: { x, y },
    width,
    height,
    data: {
      label: 'Test',
      subtitle: '',
      shape: 'terminal',
      shapeId,
      color: 'slate',
      styleProps: rotation ? { rotation } : {},
    },
  };
}

function makeLineNode(
  id: string,
  startAbs: { x: number; y: number },
  endAbs: { x: number; y: number },
  startAnchor: { nodeId: string; portId: string } | null,
  endAnchor: { nodeId: string; portId: string } | null,
): DiagramRFNode {
  const minX = Math.min(startAbs.x, endAbs.x) - 22;
  const minY = Math.min(startAbs.y, endAbs.y) - 22;
  const w = Math.abs(endAbs.x - startAbs.x) + 44;
  const h = Math.abs(endAbs.y - startAbs.y) + 44;
  return {
    id,
    type: 'diagram',
    position: { x: minX, y: minY },
    width: w,
    height: h,
    data: {
      label: '',
      subtitle: '',
      shape: 'process',
      shapeId: 'arrow.right',
      color: 'slate',
      styleProps: {
        lineStart: { x: startAbs.x - minX, y: startAbs.y - minY },
        lineEnd: { x: endAbs.x - minX, y: endAbs.y - minY },
        lineWaypoints: [],
        lineBendMode: 'polyline',
        lineStartAnchor: startAnchor,
        lineEndAnchor: endAnchor,
      },
    },
  };
}

describe('lineBindings', () => {
  it('keeps anchored standalone line endpoints glued when the attached shape rotates or moves', () => {
    const target = makeShapeNode('shape-1', 'basic.square_rect', 100, 100, 100, 60, 0);
    const line = makeLineNode(
      'line-1',
      { x: 20, y: 130 },
      { x: 150, y: 102 }, // docked to 'n-0' top-center of shape-1
      null,
      { nodeId: 'shape-1', portId: 'n-0' },
    );

    // Rotate target 90° clockwise around center (150, 130)
    const rotatedTarget: DiagramRFNode = {
      ...target,
      data: {
        ...target.data,
        styleProps: { rotation: 90 },
      },
    };

    const synced = syncBoundInteractiveLines([rotatedTarget, line], new Set(['shape-1']));
    const nextLine = synced.find((n) => n.id === 'line-1')!;
    const sp = nextLine.data.styleProps!;
    const absEndX = nextLine.position.x + sp.lineEnd!.x;
    const absEndY = nextLine.position.y + sp.lineEnd!.y;
    // Top port rotated +90° around (150, 130): dy = -(30 - 2) = -28 -> dx' = +28 -> x=178, y=130
    expect(absEndX).toBeCloseTo(178, 0);
    expect(absEndY).toBeCloseTo(130, 0);
  });

  it('detaches anchors when the line is moved independently and clears broken anchors on deletion', () => {
    const target = makeShapeNode('shape-1', 'basic.square_rect', 100, 100, 100, 60);
    const line = makeLineNode(
      'line-1',
      { x: 20, y: 130 },
      { x: 150, y: 102 },
      null,
      { nodeId: 'shape-1', portId: 'n-0' },
    );

    const detached = syncBoundInteractiveLines([target, line], new Set(), {
      detachedLineIds: new Set(['line-1']),
    });
    expect(detached[1].data.styleProps?.lineEndAnchor).toBeNull();

    const cleared = syncBoundInteractiveLines([line], new Set(), {
      removedNodeIds: new Set(['shape-1']),
    });
    expect(cleared[0].data.styleProps?.lineEndAnchor).toBeNull();
  });
});
