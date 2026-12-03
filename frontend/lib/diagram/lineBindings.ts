import type { DiagramLineEndpointAnchor, DiagramNodeStyleProps } from '../api/endpoints';
import {
  isInteractiveLineShape,
  type LinePoint,
  normalizeMultiPointLineBounds,
  resolveLineGeometry,
} from './lineGeometry';
import { getAbsoluteShapeContourPoints } from './shapeBoundary';
import { getShapeDefinition } from './shapeRegistry';
import type { DiagramRFNode } from '../utils/diagramLayout';

function resolveNodeAbsOrigin(
  node: DiagramRFNode,
  byId: Map<string, DiagramRFNode>,
): LinePoint {
  let ox = node.position.x;
  let oy = node.position.y;
  let pid = node.parentId;
  let guard = 0;
  while (pid && guard < 6) {
    const parent = byId.get(pid);
    if (!parent) break;
    ox += parent.position.x;
    oy += parent.position.y;
    pid = parent.parentId;
    guard++;
  }
  return { x: ox, y: oy };
}

function resolveNodeDimensions(node: DiagramRFNode): { width: number; height: number } {
  const def = getShapeDefinition(node.data.shapeId);
  const w =
    node.measured?.width ??
    node.width ??
    (typeof node.style?.width === 'number' ? node.style.width : undefined) ??
    def?.defaultWidth ??
    140;
  const h =
    node.measured?.height ??
    node.height ??
    (typeof node.style?.height === 'number' ? node.style.height : undefined) ??
    def?.defaultHeight ??
    80;
  return { width: w, height: h };
}

function resolveAnchoredWorldPoint(
  anchor: DiagramLineEndpointAnchor,
  fallbackAbs: LinePoint,
  byId: Map<string, DiagramRFNode>,
): LinePoint | null {
  const target = byId.get(anchor.nodeId);
  if (!target) return null;
  const absOrigin = resolveNodeAbsOrigin(target, byId);
  const { width, height } = resolveNodeDimensions(target);
  const def = getShapeDefinition(target.data.shapeId);
  const tsp = target.data.styleProps;
  const pts = getAbsoluteShapeContourPoints(
    {
      shapeId: target.data.shapeId,
      x: absOrigin.x,
      y: absOrigin.y,
      width,
      height,
      rotation: tsp?.rotation ?? 0,
      flipH: Boolean(tsp?.flipH),
      flipV: Boolean(tsp?.flipV),
      customViewBox: target.data.customViewBox,
    },
    def,
  );
  if (pts.length === 0) return null;

  const exact = pts.find((p) => p.id === anchor.portId);
  if (exact) return { x: exact.x, y: exact.y };

  let best = pts[0];
  let bestD = Infinity;
  for (const p of pts) {
    const d = Math.hypot(p.x - fallbackAbs.x, p.y - fallbackAbs.y);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return { x: best.x, y: best.y };
}

/**
 * Keep standalone interactive lines glued to attached shape contour ports whenever
 * a bound target shape rotates, flips, resizes, or moves; detach anchors if the
 * line itself was dragged independently, and clear broken anchors if deleted.
 */
export function syncBoundInteractiveLines(
  nodes: DiagramRFNode[],
  changedNodeIds: Set<string>,
  options?: {
    detachedLineIds?: Set<string>;
    removedNodeIds?: Set<string>;
  },
): DiagramRFNode[] {
  const detachedIds = options?.detachedLineIds;
  const removedIds = options?.removedNodeIds;
  if (
    changedNodeIds.size === 0 &&
    (!detachedIds || detachedIds.size === 0) &&
    (!removedIds || removedIds.size === 0)
  ) {
    return nodes;
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  let anyChanged = false;

  const nextNodes = nodes.map((node) => {
    if (!isInteractiveLineShape(node.data.shapeId)) return node;
    const sp: DiagramNodeStyleProps = node.data.styleProps ?? {};
    let startAnchor = sp.lineStartAnchor ?? null;
    let endAnchor = sp.lineEndAnchor ?? null;

    if (!startAnchor && !endAnchor) return node;

    if (detachedIds?.has(node.id)) {
      anyChanged = true;
      return {
        ...node,
        data: {
          ...node.data,
          styleProps: {
            ...sp,
            lineStartAnchor: null,
            lineEndAnchor: null,
          },
        },
      };
    }

    let anchorCleared = false;
    if (startAnchor && removedIds?.has(startAnchor.nodeId)) {
      startAnchor = null;
      anchorCleared = true;
    }
    if (endAnchor && removedIds?.has(endAnchor.nodeId)) {
      endAnchor = null;
      anchorCleared = true;
    }

    const startAffected = Boolean(startAnchor && changedNodeIds.has(startAnchor.nodeId));
    const endAffected = Boolean(endAnchor && changedNodeIds.has(endAnchor.nodeId));

    if (!startAffected && !endAffected) {
      if (!anchorCleared) return node;
      anyChanged = true;
      return {
        ...node,
        data: {
          ...node.data,
          styleProps: {
            ...sp,
            lineStartAnchor: startAnchor,
            lineEndAnchor: endAnchor,
          },
        },
      };
    }

    const { width, height } = resolveNodeDimensions(node);
    const geom = resolveLineGeometry(node.data.shapeId, width, height, sp);
    const absOrigin = resolveNodeAbsOrigin(node, byId);
    const parentOrigin: LinePoint = {
      x: absOrigin.x - node.position.x,
      y: absOrigin.y - node.position.y,
    };

    let absStart: LinePoint = { x: absOrigin.x + geom.start.x, y: absOrigin.y + geom.start.y };
    let absEnd: LinePoint = { x: absOrigin.x + geom.end.x, y: absOrigin.y + geom.end.y };
    const absWaypoints: LinePoint[] = geom.waypoints.map((wp) => ({
      x: absOrigin.x + wp.x,
      y: absOrigin.y + wp.y,
    }));

    if (startAffected && startAnchor) {
      const nextPt = resolveAnchoredWorldPoint(startAnchor, absStart, byId);
      if (nextPt) absStart = nextPt;
      else {
        startAnchor = null;
        anchorCleared = true;
      }
    }
    if (endAffected && endAnchor) {
      const nextPt = resolveAnchoredWorldPoint(endAnchor, absEnd, byId);
      if (nextPt) absEnd = nextPt;
      else {
        endAnchor = null;
        anchorCleared = true;
      }
    }

    const norm = normalizeMultiPointLineBounds(absStart, absEnd, absWaypoints, geom.bendMode);
    anyChanged = true;

    return {
      ...node,
      position: {
        x: Math.round(norm.x - parentOrigin.x),
        y: Math.round(norm.y - parentOrigin.y),
      },
      width: norm.width,
      height: norm.height,
      style: {
        ...(node.style ?? {}),
        width: norm.width,
        height: norm.height,
      },
      data: {
        ...node.data,
        styleProps: {
          ...sp,
          lineStart: norm.localStart,
          lineEnd: norm.localEnd,
          lineWaypoints: norm.localWaypoints,
          lineControl: null,
          lineBendMode: geom.bendMode,
          lineStartAnchor: startAnchor,
          lineEndAnchor: endAnchor,
        },
      },
    };
  });

  return anyChanged ? nextNodes : nodes;
}
