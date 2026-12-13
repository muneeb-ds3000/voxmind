import dagre from '@dagrejs/dagre';
import type { Edge, Node } from '@xyflow/react';

import type {
  DiagramEdgeRouting,
  DiagramEdgeSpec,
  DiagramEdgeStyleProps,
  DiagramNodeColor,
  DiagramNodeShape,
  DiagramNodeSpec,
  DiagramNodeStyleProps,
} from '../api/endpoints';
import { CARDINAL_PORTS, legacyShapeToCoreId } from '../diagram/coreShapes';
import { getShapeDefinition, resolveShapeId } from '../diagram/shapeRegistry';
import { strokeDashArrayFor } from '../diagram/strokePatterns';

export interface DiagramFlowNodeData extends Record<string, unknown> {
  label: string;
  subtitle: string;
  shape: DiagramNodeShape;
  shapeId: string;
  color: DiagramNodeColor;
  styleProps?: DiagramNodeStyleProps;
  locked?: boolean;
  customSvg?: string;
  customViewBox?: string;
  imageData?: string;
  autoFocus?: boolean;
  eraserMarked?: boolean;
}

export type DiagramRFNode = Node<DiagramFlowNodeData, 'diagram'>;
export type DiagramRFEdge = Edge;

/** Ensure parent container/frame nodes precede their children for React Flow hierarchy invariance. */
export function sortNodesParentsFirst<
  T extends { id: string; parentId?: string; parent_id?: string | null },
>(items: T[]): T[] {
  const byId = new Map(items.map((n) => [n.id, n]));
  const result: T[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();

  const visit = (item: T) => {
    if (visited.has(item.id) || visiting.has(item.id)) return;
    visiting.add(item.id);
    const pid = item.parentId ?? item.parent_id ?? undefined;
    if (pid && byId.has(pid) && pid !== item.id) {
      visit(byId.get(pid)!);
    }
    visiting.delete(item.id);
    if (!visited.has(item.id)) {
      visited.add(item.id);
      result.push(item);
    }
  };

  for (const item of items) {
    visit(item);
  }
  return result;
}

export const SHAPE_DIMENSIONS: Record<
  DiagramNodeShape,
  { width: number; height: number }
> = {
  process: { width: 208, height: 86 },
  decision: { width: 176, height: 114 },
  database: { width: 174, height: 112 },
  terminal: { width: 184, height: 68 },
  class: { width: 232, height: 136 },
  note: { width: 208, height: 104 },
};

export const NODE_COLOR_HEX: Record<
  DiagramNodeColor,
  { stroke: string; fill: string; fillDark: string }
> = {
  blue: { stroke: '#2563eb', fill: '#dbeafe', fillDark: '#1e3a8a' },
  mint: { stroke: '#059669', fill: '#d1fae5', fillDark: '#064e3b' },
  amber: { stroke: '#d97706', fill: '#fef3c7', fillDark: '#78350f' },
  coral: { stroke: '#dc2626', fill: '#fee2e2', fillDark: '#7f1d1d' },
  purple: { stroke: '#7c3aed', fill: '#ede9fe', fillDark: '#4c1d95' },
  slate: { stroke: '#475569', fill: '#f1f5f9', fillDark: '#1e293b' },
};

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function resolveNodeDimensions(node: DiagramNodeSpec): {
  width: number;
  height: number;
} {
  if (
    typeof node.width === 'number' &&
    node.width > 0.1 &&
    typeof node.height === 'number' &&
    node.height > 0.1
  ) {
    return { width: round3(node.width), height: round3(node.height) };
  }
  const resolvedId = node.shape_id || legacyShapeToCoreId(node.shape);
  const def = getShapeDefinition(resolvedId);
  if (def) {
    return { width: def.defaultWidth, height: def.defaultHeight };
  }
  return SHAPE_DIMENSIONS[node.shape] ?? SHAPE_DIMENSIONS.process;
}

/**
 * Resolve any residual bounding-box overlaps among sibling nodes so no two
 * shapes or frames can ever visually stack on top of each other.
 */
function resolveSiblingOverlaps(
  ids: string[],
  posById: Map<string, { x: number; y: number }>,
  dimsById: Map<string, { width: number; height: number }>,
  direction: 'TB' | 'LR',
  minGap = 36,
): void {
  if (ids.length < 2) return;
  const maxPasses = 12;
  for (let pass = 0; pass < maxPasses; pass++) {
    let moved = false;
    for (let i = 0; i < ids.length; i++) {
      const idA = ids[i];
      const posA = posById.get(idA);
      const dimA = dimsById.get(idA);
      if (!posA || !dimA) continue;
      for (let j = i + 1; j < ids.length; j++) {
        const idB = ids[j];
        const posB = posById.get(idB);
        const dimB = dimsById.get(idB);
        if (!posB || !dimB) continue;

        const aCx = posA.x + dimA.width / 2;
        const aCy = posA.y + dimA.height / 2;
        const bCx = posB.x + dimB.width / 2;
        const bCy = posB.y + dimB.height / 2;

        const needX = (dimA.width + dimB.width) / 2 + minGap;
        const needY = (dimA.height + dimB.height) / 2 + minGap;
        const dx = bCx - aCx;
        const dy = bCy - aCy;
        const penX = needX - Math.abs(dx);
        const penY = needY - Math.abs(dy);

        if (penX > 0.5 && penY > 0.5) {
          moved = true;
          // Push along axis of smallest penetration (tie-break perpendicular to primary flow)
          const pushHoriz =
            Math.abs(penX - penY) > 4
              ? penX < penY
              : direction === 'TB';
          if (pushHoriz) {
            const sign = dx >= 0 ? 1 : -1;
            const shift = Math.ceil(penX / 2);
            posA.x -= sign * shift;
            posB.x += sign * shift;
          } else {
            const sign = dy >= 0 ? 1 : -1;
            const shift = Math.ceil(penY / 2);
            posA.y -= sign * shift;
            posB.y += sign * shift;
          }
        }
      }
    }
    if (!moved) break;
  }
}

/**
 * Compute crisp non-overlapping layout coordinates via Dagre for connected
 * nodes and hierarchical container frames (`parent_id`), stacking
 * unconnected/isolated nodes cleanly along the chosen axis (`TB` = vertical
 * column, `LR` = horizontal row).
 */
export function layoutFlowGraph(
  nodes: DiagramNodeSpec[],
  edges: DiagramEdgeSpec[],
  direction: 'TB' | 'LR' = 'TB',
): DiagramNodeSpec[] {
  if (nodes.length === 0) return [];

  const allIds = new Set(nodes.map((n) => n.id));
  const topLevelNodes = nodes.filter(
    (n) => !n.parent_id || !allIds.has(n.parent_id),
  );
  const topLevelIds = new Set(topLevelNodes.map((n) => n.id));
  const childrenByParent = new Map<string, DiagramNodeSpec[]>();
  const parentOf = new Map<string, string>();
  for (const node of nodes) {
    if (node.parent_id && allIds.has(node.parent_id) && node.parent_id !== node.id) {
      parentOf.set(node.id, node.parent_id);
      const list = childrenByParent.get(node.parent_id) ?? [];
      list.push(node);
      childrenByParent.set(node.parent_id, list);
    }
  }

  // First lay out children inside each frame so each frame gets exact fitted dimensions
  const childPosById = new Map<string, { x: number; y: number }>();
  const frameSizeById = new Map<string, { width: number; height: number }>();
  const padX = 40;
  const padTop = 48;
  const padBottom = 36;
  const childGap = 44;

  for (const [frameId, children] of childrenByParent.entries()) {
    if (children.length === 0) continue;
    const childIdSet = new Set(children.map((c) => c.id));
    const internalEdges = edges.filter(
      (e) =>
        childIdSet.has(e.source) &&
        childIdSet.has(e.target) &&
        e.source !== e.target,
    );

    if (internalEdges.length > 0) {
      const laidChildren = layoutFlowGraph(children, internalEdges, direction);
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const lc of laidChildren) {
        const d = resolveNodeDimensions(lc);
        const cx = lc.position?.x ?? 0;
        const cy = lc.position?.y ?? 0;
        minX = Math.min(minX, cx);
        minY = Math.min(minY, cy);
        maxX = Math.max(maxX, cx + d.width);
        maxY = Math.max(maxY, cy + d.height);
      }
      for (const lc of laidChildren) {
        const cx = lc.position?.x ?? 0;
        const cy = lc.position?.y ?? 0;
        childPosById.set(lc.id, {
          x: Math.round(cx - minX + padX),
          y: Math.round(cy - minY + padTop),
        });
      }
      frameSizeById.set(frameId, {
        width: Math.max(260, Math.round(maxX - minX + padX * 2)),
        height: Math.max(150, Math.round(maxY - minY + padTop + padBottom)),
      });
    } else {
      // Peer layer children without internal edges arrange perpendicular to main axis
      // TB stacks layers vertically -> siblings sit side-by-side horizontally inside frame
      // LR flows layers left-to-right -> siblings stack vertically inside frame
      if (direction === 'TB') {
        const maxH = Math.max(...children.map((c) => resolveNodeDimensions(c).height), 68);
        let cursorX = padX;
        for (const c of children) {
          const d = resolveNodeDimensions(c);
          childPosById.set(c.id, {
            x: cursorX,
            y: Math.round(padTop + (maxH - d.height) / 2),
          });
          cursorX += d.width + childGap;
        }
        const totalW = cursorX - childGap + padX;
        frameSizeById.set(frameId, {
          width: Math.max(260, Math.round(totalW)),
          height: Math.max(150, Math.round(padTop + maxH + padBottom)),
        });
      } else {
        const maxW = Math.max(...children.map((c) => resolveNodeDimensions(c).width), 140);
        let cursorY = padTop;
        for (const c of children) {
          const d = resolveNodeDimensions(c);
          childPosById.set(c.id, {
            x: Math.round(padX + (maxW - d.width) / 2),
            y: cursorY,
          });
          cursorY += d.height + childGap;
        }
        const totalH = cursorY - childGap + padBottom;
        frameSizeById.set(frameId, {
          width: Math.max(260, Math.round(maxW + padX * 2)),
          height: Math.max(150, Math.round(totalH)),
        });
      }
    }
  }

  const dimsById = new Map<string, { width: number; height: number }>();
  for (const node of topLevelNodes) {
    dimsById.set(
      node.id,
      frameSizeById.get(node.id) ?? resolveNodeDimensions(node),
    );
  }

  const liftToTop = (id: string): string => {
    let curr = id;
    let guard = 0;
    while (parentOf.has(curr) && guard < 6) {
      curr = parentOf.get(curr)!;
      guard++;
    }
    return curr;
  };

  const liftedEdges: Array<{ source: string; target: string }> = [];
  const liftedSeen = new Set<string>();
  for (const e of edges) {
    const sTop = liftToTop(e.source);
    const tTop = liftToTop(e.target);
    if (!topLevelIds.has(sTop) || !topLevelIds.has(tTop) || sTop === tTop) continue;
    const key = `${sTop}->${tTop}`;
    const revKey = `${tTop}->${sTop}`;
    // Skip direct reverse back-edges in Dagre ranking so forward execution flow stays top-down / left-right
    if (!liftedSeen.has(key) && !liftedSeen.has(revKey)) {
      liftedSeen.add(key);
      liftedEdges.push({ source: sTop, target: tTop });
    }
  }

  const connectedIds = new Set<string>();
  for (const e of liftedEdges) {
    connectedIds.add(e.source);
    connectedIds.add(e.target);
  }

  const connectedNodes = topLevelNodes.filter((n) => connectedIds.has(n.id));
  const isolatedNodes = topLevelNodes.filter((n) => !connectedIds.has(n.id));

  // Preserve visual reading order along the chosen axis for isolated shapes
  const sortedIsolated = [...isolatedNodes].sort((a, b) => {
    const ax = a.position?.x ?? 0;
    const ay = a.position?.y ?? 0;
    const bx = b.position?.x ?? 0;
    const by = b.position?.y ?? 0;
    if (direction === 'TB') {
      return ay !== by ? ay - by : ax - bx;
    }
    return ax !== bx ? ax - bx : ay - by;
  });

  const posById = new Map<string, { x: number; y: number }>();

  if (connectedNodes.length > 0 && liftedEdges.length > 0) {
    const g = new dagre.graphlib.Graph();
    g.setDefaultEdgeLabel(() => ({}));
    g.setGraph({
      rankdir: direction,
      nodesep: 88,
      ranksep: 120,
      marginx: 40,
      marginy: 40,
    });

    for (const node of connectedNodes) {
      g.setNode(node.id, dimsById.get(node.id) ?? SHAPE_DIMENSIONS.process);
    }
    for (const edge of liftedEdges) {
      g.setEdge(edge.source, edge.target);
    }

    dagre.layout(g);

    let connMinX = Infinity;
    let connMinY = Infinity;
    let connMaxX = -Infinity;
    let connMaxY = -Infinity;

    for (const node of connectedNodes) {
      const dims = dimsById.get(node.id) ?? SHAPE_DIMENSIONS.process;
      const pos = g.node(node.id);
      if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        const x = Math.round(pos.x - dims.width / 2);
        const y = Math.round(pos.y - dims.height / 2);
        posById.set(node.id, { x, y });
        connMinX = Math.min(connMinX, x);
        connMinY = Math.min(connMinY, y);
        connMaxX = Math.max(connMaxX, x + dims.width);
        connMaxY = Math.max(connMaxY, y + dims.height);
      }
    }

    if (sortedIsolated.length > 0) {
      const gap = 56;
      const baseCenterX = Number.isFinite(connMinX)
        ? (connMinX + connMaxX) / 2
        : 180;
      const baseCenterY = Number.isFinite(connMinY)
        ? (connMinY + connMaxY) / 2
        : 140;

      if (direction === 'TB') {
        let cursorY = Number.isFinite(connMaxY) ? Math.round(connMaxY + 72) : 80;
        for (const node of sortedIsolated) {
          const dims = dimsById.get(node.id) ?? SHAPE_DIMENSIONS.process;
          posById.set(node.id, {
            x: Math.round(baseCenterX - dims.width / 2),
            y: cursorY,
          });
          cursorY += dims.height + gap;
        }
      } else {
        let cursorX = Number.isFinite(connMaxX) ? Math.round(connMaxX + 84) : 80;
        for (const node of sortedIsolated) {
          const dims = dimsById.get(node.id) ?? SHAPE_DIMENSIONS.process;
          posById.set(node.id, {
            x: cursorX,
            y: Math.round(baseCenterY - dims.height / 2),
          });
          cursorX += dims.width + gap;
        }
      }
    }
  } else {
    // Purely unconnected top-level shapes/frames: stack vertically for TB, horizontally for LR
    const gap = 56;
    const startX = 80;
    const startY = 80;
    const maxW = Math.max(
      ...sortedIsolated.map((n) => (dimsById.get(n.id) ?? SHAPE_DIMENSIONS.process).width),
      120,
    );
    const maxH = Math.max(
      ...sortedIsolated.map((n) => (dimsById.get(n.id) ?? SHAPE_DIMENSIONS.process).height),
      80,
    );

    if (direction === 'TB') {
      let cursorY = startY;
      for (const node of sortedIsolated) {
        const dims = dimsById.get(node.id) ?? SHAPE_DIMENSIONS.process;
        posById.set(node.id, {
          x: Math.round(startX + (maxW - dims.width) / 2),
          y: cursorY,
        });
        cursorY += dims.height + gap;
      }
    } else {
      let cursorX = startX;
      for (const node of sortedIsolated) {
        const dims = dimsById.get(node.id) ?? SHAPE_DIMENSIONS.process;
        posById.set(node.id, {
          x: cursorX,
          y: Math.round(startY + (maxH - dims.height) / 2),
        });
        cursorX += dims.width + gap;
      }
    }
  }

  // Final guaranteed AABB de-overlap pass across all top-level shapes/frames
  resolveSiblingOverlaps(
    topLevelNodes.map((n) => n.id),
    posById,
    dimsById,
    direction,
    36,
  );

  return sortNodesParentsFirst(
    nodes.map((node, index) => {
      if (node.parent_id && allIds.has(node.parent_id)) {
        const relPos = childPosById.get(node.id) ?? node.position ?? { x: padX, y: padTop };
        return {
          ...node,
          position: relPos,
        };
      }
      const fSize = frameSizeById.get(node.id);
      const nextPos = posById.get(node.id);
      return {
        ...node,
        ...(fSize ? { width: fSize.width, height: fSize.height, z_index: -10 } : {}),
        position: nextPos ?? {
          x: 80 + (index % 3) * 260,
          y: 80 + Math.floor(index / 3) * 150,
        },
      };
    }),
  );
}

type Side = 'top' | 'right' | 'bottom' | 'left';

const DEFAULT_SIDE_SLOTS: Record<Side, [string, string, string, string, string]> = {
  top: ['top-s1', 'top-s2', 'n-0', 'top-s3', 'top-s4'],
  right: ['right-s1', 'right-s2', 'e-1', 'right-s3', 'right-s4'],
  bottom: ['bottom-s1', 'bottom-s2', 's-2', 'bottom-s3', 'bottom-s4'],
  left: ['left-s1', 'left-s2', 'w-3', 'left-s3', 'left-s4'],
};

function resolveCenterHandleId(shapeId: string | null | undefined, side: Side): string {
  const def = shapeId ? getShapeDefinition(shapeId) : undefined;
  const ports = def?.ports?.length ? def.ports : CARDINAL_PORTS;
  const matchIdx = ports.findIndex((p) => p.side === side);
  if (matchIdx >= 0) {
    return `${ports[matchIdx].id}-${matchIdx}`;
  }
  return DEFAULT_SIDE_SLOTS[side][2];
}

function getSlotsForSide(shapeId: string | null | undefined, side: Side): string[] {
  const center = resolveCenterHandleId(shapeId, side);
  return [`${side}-s1`, `${side}-s2`, center, `${side}-s3`, `${side}-s4`];
}

function pickSpreadSlotIndices(count: number): number[] {
  if (count <= 1) return [2];
  if (count === 2) return [1, 3];
  if (count === 3) return [0, 2, 4];
  if (count === 4) return [0, 1, 3, 4];
  return Array.from({ length: count }, (_, i) => i % 5);
}

/**
 * Assign facing cardinal & multi-slot handles across edges based on node
 * absolute geometry so:
 *  - sequential chains enter one face and exit the opposite face cleanly,
 *  - loop / backward edges against the primary flow route cleanly out the side
 *    (e.g. `right -> right` in TB flowcharts) with obstacle-clearing step offsets,
 *  - multi-target fan-outs distribute sequentially without crossing lines,
 *  - parallel / bidirectional pairs stay parallel without X-crossings,
 *  - edge labels automatically separate so pills never stack on top of each other.
 */
export function assignOptimalEdgeHandles(
  nodes: DiagramNodeSpec[],
  edges: DiagramEdgeSpec[],
  options?: { forceReassign?: boolean; direction?: 'TB' | 'LR' },
): DiagramEdgeSpec[] {
  if (nodes.length === 0 || edges.length === 0) return edges;

  const dir = options?.direction ?? 'TB';
  const force = options?.forceReassign ?? false;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const absRect = new Map<
    string,
    { cx: number; cy: number; x: number; y: number; w: number; h: number }
  >();

  for (const n of nodes) {
    let x = n.position?.x ?? 0;
    let y = n.position?.y ?? 0;
    let pid = n.parent_id ?? null;
    let hops = 0;
    while (pid && hops < 6) {
      const parent = byId.get(pid);
      if (!parent) break;
      x += parent.position?.x ?? 0;
      y += parent.position?.y ?? 0;
      pid = parent.parent_id ?? null;
      hops++;
    }
    const dims = resolveNodeDimensions(n);
    absRect.set(n.id, {
      x,
      y,
      w: dims.width,
      h: dims.height,
      cx: x + dims.width / 2,
      cy: y + dims.height / 2,
    });
  }

  const chosen = edges.map((e) => {
    const sRect = absRect.get(e.source);
    const tRect = absRect.get(e.target);
    let srcSide: Side = dir === 'LR' ? 'right' : 'bottom';
    let tgtSide: Side = dir === 'LR' ? 'left' : 'top';
    let isBackLoop = false;

    if (e.source === e.target) {
      srcSide = dir === 'LR' ? 'bottom' : 'right';
      tgtSide = dir === 'LR' ? 'right' : 'top';
      isBackLoop = true;
    } else if (sRect && tRect) {
      const dx = tRect.cx - sRect.cx;
      const dy = tRect.cy - sRect.cy;
      const horizGap = Math.abs(dx) - (sRect.w + tRect.w) / 2;
      const vertGap = Math.abs(dy) - (sRect.h + tRect.h) / 2;

      // Detect loop / backward edges flowing upstream against primary layout axis
      if (dir === 'TB' && dy < -24 && tRect.y + tRect.h <= sRect.y + 16) {
        // Route cleanly around the outer side instead of colliding with forward vertical flow
        const side: Side = dx < -Math.max(sRect.w, tRect.w) * 0.35 ? 'left' : 'right';
        srcSide = side;
        tgtSide = side;
        isBackLoop = true;
      } else if (dir === 'LR' && dx < -24 && tRect.x + tRect.w <= sRect.x + 16) {
        const side: Side = dy < -Math.max(sRect.h, tRect.h) * 0.35 ? 'top' : 'bottom';
        srcSide = side;
        tgtSide = side;
        isBackLoop = true;
      } else if (horizGap > vertGap + 8) {
        srcSide = dx >= 0 ? 'right' : 'left';
        tgtSide = dx >= 0 ? 'left' : 'right';
      } else if (vertGap > horizGap + 8) {
        srcSide = dy >= 0 ? 'bottom' : 'top';
        tgtSide = dy >= 0 ? 'top' : 'bottom';
      } else if (Math.abs(dy) >= Math.abs(dx)) {
        srcSide = dy >= 0 ? 'bottom' : 'top';
        tgtSide = dy >= 0 ? 'top' : 'bottom';
      } else {
        srcSide = dx >= 0 ? 'right' : 'left';
        tgtSide = dx >= 0 ? 'left' : 'right';
      }
    }
    return { edge: e, srcSide, tgtSide, isBackLoop };
  });

  type EndAttach = {
    edgeIdx: number;
    role: 'source' | 'target';
    nodeId: string;
    otherNodeId: string;
    side: Side;
  };
  const attachmentsByNodeSide = new Map<string, EndAttach[]>();

  chosen.forEach((item, idx) => {
    const sKey = `${item.edge.source}::${item.srcSide}`;
    const tKey = `${item.edge.target}::${item.tgtSide}`;
    const sArr = attachmentsByNodeSide.get(sKey) ?? [];
    sArr.push({
      edgeIdx: idx,
      role: 'source',
      nodeId: item.edge.source,
      otherNodeId: item.edge.target,
      side: item.srcSide,
    });
    attachmentsByNodeSide.set(sKey, sArr);

    const tArr = attachmentsByNodeSide.get(tKey) ?? [];
    tArr.push({
      edgeIdx: idx,
      role: 'target',
      nodeId: item.edge.target,
      otherNodeId: item.edge.source,
      side: item.tgtSide,
    });
    attachmentsByNodeSide.set(tKey, tArr);
  });

  const resolvedHandles = edges.map((e) => ({
    source_handle: e.source_handle ?? null,
    target_handle: e.target_handle ?? null,
  }));

  for (const group of attachmentsByNodeSide.values()) {
    const side = group[0].side;
    const nodeShapeId = byId.get(group[0].nodeId)?.shape_id;
    const slots = getSlotsForSide(nodeShapeId, side);
    const horizontal = side === 'top' || side === 'bottom';

    const sorted = [...group].sort((a, b) => {
      const aOther = absRect.get(a.otherNodeId);
      const bOther = absRect.get(b.otherNodeId);
      const aCoord = horizontal ? (aOther?.cx ?? 0) : (aOther?.cy ?? 0);
      const bCoord = horizontal ? (bOther?.cx ?? 0) : (bOther?.cy ?? 0);
      if (Math.abs(aCoord - bCoord) > 2) return aCoord - bCoord;
      // Use consistent edge-level ordering at BOTH endpoints so parallel or
      // bidirectional edges stay parallel and NEVER cross in an X.
      return a.edgeIdx - b.edgeIdx;
    });

    const indices = pickSpreadSlotIndices(sorted.length);
    sorted.forEach((att, pos) => {
      const handleId = slots[indices[pos]];
      const targetEdge = edges[att.edgeIdx];
      if (att.role === 'source') {
        if (force || !targetEdge.source_handle) {
          resolvedHandles[att.edgeIdx].source_handle = handleId;
        }
      } else if (force || !targetEdge.target_handle) {
        resolvedHandles[att.edgeIdx].target_handle = handleId;
      }
    });
  }

  // Compute obstacle-clearing loop corridor stepOffset for same-side loop edges
  const stepOffsets = new Map<number, number>();
  const loopCorridorCounts = new Map<Side, number>();
  chosen.forEach((item, idx) => {
    if (!item.isBackLoop || item.srcSide !== item.tgtSide) return;
    if (!force && (item.edge.source_handle || item.edge.target_handle)) return;
    const sRect = absRect.get(item.edge.source);
    const tRect = absRect.get(item.edge.target);
    if (!sRect || !tRect) return;

    const side = item.srcSide;
    const laneIdx = loopCorridorCounts.get(side) ?? 0;
    loopCorridorCounts.set(side, laneIdx + 1);

    let clearance = 52 + laneIdx * 34;
    if (side === 'right' || side === 'left') {
      const spanMinY = Math.min(sRect.y, tRect.y) - 8;
      const spanMaxY = Math.max(sRect.y + sRect.h, tRect.y + tRect.h) + 8;
      const baseAnchorX =
        side === 'right'
          ? Math.max(sRect.x + sRect.w, tRect.x + tRect.w)
          : Math.min(sRect.x, tRect.x);
      for (const [nid, nRect] of absRect.entries()) {
        if (nid === item.edge.source || nid === item.edge.target) continue;
        // Skip outer container frames so internal loops aren't pushed outside the whole diagram
        const nSpec = byId.get(nid);
        if (nSpec?.shape_id === 'core.frame') continue;
        if (nRect.y + nRect.h < spanMinY || nRect.y > spanMaxY) continue;
        if (side === 'right') {
          const needed = nRect.x + nRect.w - baseAnchorX + 44 + laneIdx * 34;
          if (needed > clearance) clearance = needed;
        } else {
          const needed = baseAnchorX - nRect.x + 44 + laneIdx * 34;
          if (needed > clearance) clearance = needed;
        }
      }
    } else {
      const spanMinX = Math.min(sRect.x, tRect.x) - 8;
      const spanMaxX = Math.max(sRect.x + sRect.w, tRect.x + tRect.w) + 8;
      const baseAnchorY =
        side === 'bottom'
          ? Math.max(sRect.y + sRect.h, tRect.y + tRect.h)
          : Math.min(sRect.y, tRect.y);
      for (const [nid, nRect] of absRect.entries()) {
        if (nid === item.edge.source || nid === item.edge.target) continue;
        const nSpec = byId.get(nid);
        if (nSpec?.shape_id === 'core.frame') continue;
        if (nRect.x + nRect.w < spanMinX || nRect.x > spanMaxX) continue;
        if (side === 'bottom') {
          const needed = nRect.y + nRect.h - baseAnchorY + 44 + laneIdx * 34;
          if (needed > clearance) clearance = needed;
        } else {
          const needed = baseAnchorY - nRect.y + 44 + laneIdx * 34;
          if (needed > clearance) clearance = needed;
        }
      }
    }
    stepOffsets.set(idx, Math.round(clearance));
  });

  // De-collide overlapping edge labels (e.g. parallel edges or crowded fan-outs)
  type LabelBox = {
    idx: number;
    ax: number;
    ay: number;
    halfW: number;
    halfH: number;
    offX: number;
    offY: number;
    vertical: boolean;
  };
  const labelBoxes: LabelBox[] = [];
  chosen.forEach((item, idx) => {
    const labelText = (item.edge.label ?? '').trim();
    if (!labelText) return;
    const sp = item.edge.style_props;
    const hasManualOffset =
      !force &&
      (Math.abs(sp?.labelOffsetX ?? 0) > 0 || Math.abs(sp?.labelOffsetY ?? 0) > 0);
    if (hasManualOffset) return;

    const sRect = absRect.get(item.edge.source);
    const tRect = absRect.get(item.edge.target);
    if (!sRect || !tRect) return;

    let ax = (sRect.cx + tRect.cx) / 2;
    let ay = (sRect.cy + tRect.cy) / 2;
    const loopOff = stepOffsets.get(idx);
    if (item.isBackLoop && item.srcSide === item.tgtSide && loopOff) {
      if (item.srcSide === 'right') {
        ax = Math.max(sRect.x + sRect.w, tRect.x + tRect.w) + loopOff;
      } else if (item.srcSide === 'left') {
        ax = Math.min(sRect.x, tRect.x) - loopOff;
      } else if (item.srcSide === 'bottom') {
        ay = Math.max(sRect.y + sRect.h, tRect.y + tRect.h) + loopOff;
      } else {
        ay = Math.min(sRect.y, tRect.y) - loopOff;
      }
    } else {
      const sPt =
        item.srcSide === 'top'
          ? { x: sRect.cx, y: sRect.y }
          : item.srcSide === 'bottom'
            ? { x: sRect.cx, y: sRect.y + sRect.h }
            : item.srcSide === 'left'
              ? { x: sRect.x, y: sRect.cy }
              : { x: sRect.x + sRect.w, y: sRect.cy };
      const tPt =
        item.tgtSide === 'top'
          ? { x: tRect.cx, y: tRect.y }
          : item.tgtSide === 'bottom'
            ? { x: tRect.cx, y: tRect.y + tRect.h }
            : item.tgtSide === 'left'
              ? { x: tRect.x, y: tRect.cy }
              : { x: tRect.x + tRect.w, y: tRect.cy };
      ax = (sPt.x + tPt.x) / 2;
      ay = (sPt.y + tPt.y) / 2;
    }

    const halfW = Math.max(24, Math.min(92, labelText.length * 3.8 + 14));
    const halfH = 14;
    const vertical = Math.abs(tRect.cy - sRect.cy) >= Math.abs(tRect.cx - sRect.cx);
    labelBoxes.push({ idx, ax, ay, halfW, halfH, offX: 0, offY: 0, vertical });
  });

  for (let pass = 0; pass < 4; pass++) {
    let adjusted = false;
    for (let i = 0; i < labelBoxes.length; i++) {
      for (let j = i + 1; j < labelBoxes.length; j++) {
        const a = labelBoxes[i];
        const b = labelBoxes[j];
        const cxA = a.ax + a.offX;
        const cyA = a.ay + a.offY;
        const cxB = b.ax + b.offX;
        const cyB = b.ay + b.offY;
        const overlapX = a.halfW + b.halfW + 8 - Math.abs(cxA - cxB);
        const overlapY = a.halfH + b.halfH + 6 - Math.abs(cyA - cyB);
        if (overlapX > 0 && overlapY > 0) {
          adjusted = true;
          if (a.vertical && b.vertical) {
            const dy = Math.ceil(overlapY / 2) + 2;
            a.offY -= dy;
            b.offY += dy;
          } else {
            const dx = Math.ceil(overlapX / 2) + 2;
            a.offX -= dx;
            b.offX += dx;
          }
        }
      }
    }
    if (!adjusted) break;
  }

  const labelAdjustments = new Map<number, { offX: number; offY: number }>();
  for (const lb of labelBoxes) {
    if (lb.offX !== 0 || lb.offY !== 0) {
      labelAdjustments.set(lb.idx, { offX: Math.round(lb.offX), offY: Math.round(lb.offY) });
    }
  }

  return edges.map((e, i) => {
    const nextStepOffset = stepOffsets.get(i);
    const lblAdj = labelAdjustments.get(i);
    const hasSpUpdates =
      nextStepOffset !== undefined ||
      lblAdj !== undefined ||
      (force && e.style_props?.stepOffset !== undefined);

    if (!hasSpUpdates) {
      return {
        ...e,
        source_handle: resolvedHandles[i].source_handle,
        target_handle: resolvedHandles[i].target_handle,
      };
    }

    const nextSp: DiagramEdgeStyleProps = { ...(e.style_props ?? {}) };
    if (nextStepOffset !== undefined) {
      nextSp.stepOffset = nextStepOffset;
    } else if (force) {
      delete nextSp.stepOffset;
    }
    if (lblAdj) {
      nextSp.labelOffsetX = lblAdj.offX;
      nextSp.labelOffsetY = lblAdj.offY;
    } else if (force && !e.style_props?.labelOffsetX && !e.style_props?.labelOffsetY) {
      delete nextSp.labelOffsetX;
      delete nextSp.labelOffsetY;
    }

    return {
      ...e,
      source_handle: resolvedHandles[i].source_handle,
      target_handle: resolvedHandles[i].target_handle,
      ...(Object.keys(nextSp).length > 0 ? { style_props: nextSp } : {}),
    };
  });
}

export function toReactFlowNodes(nodes: DiagramNodeSpec[]): DiagramRFNode[] {
  const validIds = new Set(nodes.map((n) => n.id));
  const mapped: DiagramRFNode[] = nodes.map((node, idx) => {
    const resolvedShapeId = resolveShapeId(node.shape_id) || legacyShapeToCoreId(node.shape);
    const dims = resolveNodeDimensions(node);
    const locked = Boolean(node.locked);
    const parentId =
      node.parent_id && validIds.has(node.parent_id) && node.parent_id !== node.id
        ? node.parent_id
        : undefined;
    return {
      id: node.id,
      type: 'diagram',
      width: dims.width,
      height: dims.height,
      style: { width: dims.width, height: dims.height },
      draggable: !locked,
      ...(parentId ? { parentId } : {}),
      ...(typeof node.z_index === 'number' ? { zIndex: node.z_index } : {}),
      position:
        node.position &&
        typeof node.position.x === 'number' &&
        typeof node.position.y === 'number'
          ? { x: node.position.x, y: node.position.y }
          : { x: 80 + (idx % 3) * 260, y: 80 + Math.floor(idx / 3) * 150 },
      data: {
        label: node.label ?? '',
        subtitle: node.subtitle ?? '',
        shape: node.shape ?? 'process',
        shapeId: resolvedShapeId,
        color: node.color ?? 'slate',
        ...(node.custom_svg ? { customSvg: node.custom_svg } : {}),
        ...(node.custom_viewbox ? { customViewBox: node.custom_viewbox } : {}),
        ...(node.image_data ? { imageData: node.image_data } : {}),
        ...(node.style_props ? { styleProps: node.style_props } : {}),
        ...(locked ? { locked: true } : {}),
      },
    };
  });
  return sortNodesParentsFirst(mapped);
}

export function fromReactFlowNodes(nodes: DiagramRFNode[]): DiagramNodeSpec[] {
  const validIds = new Set(nodes.map((n) => n.id));
  return sortNodesParentsFirst(nodes).map((node) => {
    const measuredW = node.measured?.width ?? node.width;
    const measuredH = node.measured?.height ?? node.height;
    const locked = Boolean(node.data.locked);
    const styleProps = node.data.styleProps;
    const parentId =
      node.parentId && validIds.has(node.parentId) && node.parentId !== node.id
        ? node.parentId
        : undefined;
    return {
      id: node.id,
      label: node.data.label ?? '',
      subtitle: node.data.subtitle ?? '',
      shape: node.data.shape || 'process',
      shape_id: node.data.shapeId || legacyShapeToCoreId(node.data.shape),
      color: node.data.color || 'slate',
      ...(typeof measuredW === 'number' && measuredW > 0.1
        ? { width: round3(measuredW) }
        : {}),
      ...(typeof measuredH === 'number' && measuredH > 0.1
        ? { height: round3(measuredH) }
        : {}),
      ...(parentId ? { parent_id: parentId } : {}),
      ...(node.data.customSvg ? { custom_svg: node.data.customSvg } : {}),
      ...(node.data.customViewBox ? { custom_viewbox: node.data.customViewBox } : {}),
      ...(node.data.imageData ? { image_data: node.data.imageData } : {}),
      ...(styleProps && Object.keys(styleProps).length > 0
        ? { style_props: styleProps }
        : {}),
      ...(typeof node.zIndex === 'number' ? { z_index: node.zIndex } : {}),
      ...(locked ? { locked: true } : {}),
      position: {
        x: round3(node.position.x),
        y: round3(node.position.y),
      },
    };
  });
}

export function toReactFlowEdges(edges: DiagramEdgeSpec[]): DiagramRFEdge[] {
  return edges.map((edge) => {
    const dashed = edge.style === 'dashed';
    const routing: DiagramEdgeRouting = edge.edge_type || 'smoothstep';
    const sp: DiagramEdgeStyleProps = {
      ...(dashed && !edge.style_props?.strokePattern ? { strokePattern: 'dashed' } : {}),
      ...(edge.style_props ?? {}),
    };
    const dashArray =
      strokeDashArrayFor(sp.strokePattern) ?? (dashed ? '6 4' : undefined);
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      ...(edge.source_handle ? { sourceHandle: edge.source_handle } : {}),
      ...(edge.target_handle ? { targetHandle: edge.target_handle } : {}),
      label: edge.label || undefined,
      type: 'diagram',
      selectable: true,
      animated: Boolean(edge.animated),
      ...(typeof edge.z_index === 'number' ? { zIndex: edge.z_index } : {}),
      style: {
        strokeWidth: sp.strokeWidth ?? 2,
        strokeDasharray: dashArray,
        ...(sp.strokeColor ? { stroke: sp.strokeColor } : {}),
      },
      data: {
        style: sp.strokePattern && sp.strokePattern !== 'solid' ? 'dashed' : dashed ? 'dashed' : 'solid',
        edge_type: routing,
        routing,
        styleProps: sp,
        ...(edge.locked ? { locked: true } : {}),
      },
    };
  });
}

export function fromReactFlowEdges(edges: DiagramRFEdge[]): DiagramEdgeSpec[] {
  return edges.map((edge) => {
    const edgeData = (edge.data ?? {}) as Record<string, unknown>;
    const sp = (edgeData.styleProps ?? {}) as DiagramEdgeStyleProps;
    const hasDash =
      Boolean(strokeDashArrayFor(sp.strokePattern)) ||
      edgeData.style === 'dashed' ||
      Boolean(edge.style?.strokeDasharray);
    const rawRouting = (edgeData.routing ?? edgeData.edge_type ?? 'smoothstep') as string;
    const edgeType: DiagramEdgeRouting =
      rawRouting === 'default' ||
      rawRouting === 'straight' ||
      rawRouting === 'step' ||
      rawRouting === 'smoothstep'
        ? rawRouting
        : 'smoothstep';
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      ...(edge.sourceHandle ? { source_handle: edge.sourceHandle } : {}),
      ...(edge.targetHandle ? { target_handle: edge.targetHandle } : {}),
      label: typeof edge.label === 'string' ? edge.label : '',
      style: hasDash ? 'dashed' : 'solid',
      edge_type: edgeType,
      animated: Boolean(edge.animated),
      ...(Object.keys(sp).length > 0 ? { style_props: sp } : {}),
      ...(typeof edge.zIndex === 'number' ? { z_index: edge.zIndex } : {}),
      ...(edgeData.locked ? { locked: true } : {}),
    };
  });
}
