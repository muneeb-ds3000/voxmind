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
import { legacyShapeToCoreId } from '../diagram/coreShapes';
import { getShapeDefinition, resolveShapeId } from '../diagram/shapeRegistry';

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
 * Compute crisp non-overlapping layout coordinates via Dagre for connected
 * nodes, and stack unconnected/isolated nodes cleanly along the chosen axis
 * (`TB` = vertical column, `LR` = horizontal row). Child nodes inside frames
 * keep their frame-relative coordinates.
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
  const dimsById = new Map<string, { width: number; height: number }>();
  for (const node of topLevelNodes) {
    dimsById.set(node.id, resolveNodeDimensions(node));
  }

  const validEdges = edges.filter(
    (e) =>
      topLevelIds.has(e.source) &&
      topLevelIds.has(e.target) &&
      e.source !== e.target,
  );

  const connectedIds = new Set<string>();
  for (const e of validEdges) {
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

  if (connectedNodes.length > 0 && validEdges.length > 0) {
    const g = new dagre.graphlib.Graph();
    g.setDefaultEdgeLabel(() => ({}));
    g.setGraph({
      rankdir: direction,
      nodesep: 68,
      ranksep: 92,
      marginx: 32,
      marginy: 32,
    });

    for (const node of connectedNodes) {
      g.setNode(node.id, dimsById.get(node.id) ?? SHAPE_DIMENSIONS.process);
    }
    for (const edge of validEdges) {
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
    // Purely unconnected shapes: stack vertically for TB, horizontally for LR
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

  return nodes.map((node, index) => {
    if (node.parent_id && allIds.has(node.parent_id)) {
      return node;
    }
    const nextPos = posById.get(node.id);
    if (!nextPos) {
      return {
        ...node,
        position: { x: 80 + (index % 3) * 260, y: 80 + Math.floor(index / 3) * 150 },
      };
    }
    return {
      ...node,
      position: nextPos,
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
      sp.strokePattern === 'dotted'
        ? '2 4'
        : sp.strokePattern === 'dashed' || dashed
          ? '7 5'
          : undefined;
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
        style: sp.strokePattern === 'dashed' || dashed ? 'dashed' : 'solid',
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
      sp.strokePattern === 'dashed' ||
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
