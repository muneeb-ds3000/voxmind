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
}

export type DiagramRFNode = Node<DiagramFlowNodeData, 'diagram'>;
export type DiagramRFEdge = Edge;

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

export function resolveNodeDimensions(node: DiagramNodeSpec): {
  width: number;
  height: number;
} {
  if (
    typeof node.width === 'number' &&
    node.width > 20 &&
    typeof node.height === 'number' &&
    node.height > 20
  ) {
    return { width: Math.round(node.width), height: Math.round(node.height) };
  }
  const resolvedId = node.shape_id || legacyShapeToCoreId(node.shape);
  const def = getShapeDefinition(resolvedId);
  if (def) {
    return { width: def.defaultWidth, height: def.defaultHeight };
  }
  return SHAPE_DIMENSIONS[node.shape] ?? SHAPE_DIMENSIONS.process;
}

/**
 * Compute crisp non-overlapping layout coordinates via Dagre for a set of
 * structured diagram nodes and edges.
 */
export function layoutFlowGraph(
  nodes: DiagramNodeSpec[],
  edges: DiagramEdgeSpec[],
  direction: 'TB' | 'LR' = 'TB',
): DiagramNodeSpec[] {
  if (nodes.length === 0) return [];

  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({
    rankdir: direction,
    nodesep: 68,
    ranksep: 92,
    marginx: 32,
    marginy: 32,
  });

  const nodeIds = new Set<string>();
  const dimsById = new Map<string, { width: number; height: number }>();
  for (const node of nodes) {
    const dims = resolveNodeDimensions(node);
    dimsById.set(node.id, dims);
    g.setNode(node.id, dims);
    nodeIds.add(node.id);
  }

  for (const edge of edges) {
    if (nodeIds.has(edge.source) && nodeIds.has(edge.target) && edge.source !== edge.target) {
      g.setEdge(edge.source, edge.target);
    }
  }

  dagre.layout(g);

  return nodes.map((node, index) => {
    const dims = dimsById.get(node.id) ?? SHAPE_DIMENSIONS.process;
    const pos = g.node(node.id);
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
      return {
        ...node,
        position: { x: 80 + (index % 3) * 260, y: 80 + Math.floor(index / 3) * 150 },
      };
    }
    return {
      ...node,
      position: {
        x: Math.round(pos.x - dims.width / 2),
        y: Math.round(pos.y - dims.height / 2),
      },
    };
  });
}

export function toReactFlowNodes(nodes: DiagramNodeSpec[]): DiagramRFNode[] {
  return nodes.map((node, idx) => {
    const resolvedShapeId = resolveShapeId(node.shape_id) || legacyShapeToCoreId(node.shape);
    const dims = resolveNodeDimensions(node);
    const locked = Boolean(node.locked);
    return {
      id: node.id,
      type: 'diagram',
      width: dims.width,
      height: dims.height,
      style: { width: dims.width, height: dims.height },
      draggable: !locked,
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
        ...(node.style_props ? { styleProps: node.style_props } : {}),
        ...(locked ? { locked: true } : {}),
      },
    };
  });
}

export function fromReactFlowNodes(nodes: DiagramRFNode[]): DiagramNodeSpec[] {
  return nodes.map((node) => {
    const measuredW = node.measured?.width ?? node.width;
    const measuredH = node.measured?.height ?? node.height;
    const locked = Boolean(node.data.locked);
    const styleProps = node.data.styleProps;
    return {
      id: node.id,
      label: node.data.label ?? '',
      subtitle: node.data.subtitle ?? '',
      shape: node.data.shape || 'process',
      shape_id: node.data.shapeId || legacyShapeToCoreId(node.data.shape),
      color: node.data.color || 'slate',
      ...(typeof measuredW === 'number' && measuredW > 20
        ? { width: Math.round(measuredW) }
        : {}),
      ...(typeof measuredH === 'number' && measuredH > 20
        ? { height: Math.round(measuredH) }
        : {}),
      ...(styleProps && Object.keys(styleProps).length > 0
        ? { style_props: styleProps }
        : {}),
      ...(typeof node.zIndex === 'number' ? { z_index: node.zIndex } : {}),
      ...(locked ? { locked: true } : {}),
      position: {
        x: Math.round(node.position.x),
        y: Math.round(node.position.y),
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

export interface ExcalidrawSkeletonNode {
  type: 'rectangle' | 'diamond' | 'ellipse' | 'arrow';
  id?: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  strokeColor?: string;
  backgroundColor?: string;
  fillStyle?: 'solid' | 'hachure' | 'cross-hatch';
  roundness?: { type: number } | null;
  strokeWidth?: number;
  strokeStyle?: 'solid' | 'dashed' | 'dotted';
  label?: {
    text: string;
    fontSize?: number;
  };
  start?: { id: string };
  end?: { id: string };
}

/**
 * Convert a React Flow structured graph into an Excalidraw element skeleton array
 * ready for `convertToExcalidrawElements(...)`, preserving shapes, colors, layout
 * positions, labels, and bound connectors.
 */
export function buildExcalidrawSkeletonFromFlow(
  nodes: DiagramNodeSpec[],
  edges: DiagramEdgeSpec[],
): ExcalidrawSkeletonNode[] {
  const positioned = nodes.some((n) => !n.position)
    ? layoutFlowGraph(nodes, edges, 'TB')
    : nodes;

  const idToDims = new Map<
    string,
    { x: number; y: number; width: number; height: number }
  >();
  const skeleton: ExcalidrawSkeletonNode[] = [];

  for (const node of positioned) {
    const dims = resolveNodeDimensions(node);
    const x = node.position?.x ?? 0;
    const y = node.position?.y ?? 0;
    idToDims.set(node.id, { x, y, width: dims.width, height: dims.height });

    const def = getShapeDefinition(node.shape_id || legacyShapeToCoreId(node.shape));
    const palette = NODE_COLOR_HEX[node.color] ?? NODE_COLOR_HEX.blue;
    const exType: 'rectangle' | 'diamond' | 'ellipse' =
      def?.excalidrawHint ??
      (node.shape === 'decision'
        ? 'diamond'
        : node.shape === 'terminal'
          ? 'ellipse'
          : 'rectangle');

    const text = node.subtitle?.trim()
      ? `${node.label}\n${node.subtitle.trim()}`
      : node.label;

    skeleton.push({
      type: exType,
      id: node.id,
      x,
      y,
      width: dims.width,
      height: dims.height,
      strokeColor: palette.stroke,
      backgroundColor: palette.fill,
      fillStyle: 'solid',
      strokeWidth: 2,
      roundness: exType === 'rectangle' ? { type: 3 } : null,
      label: {
        text,
        fontSize: node.shape === 'class' ? 14 : 16,
      },
    });
  }

  for (const edge of edges) {
    const src = idToDims.get(edge.source);
    const tgt = idToDims.get(edge.target);
    if (!src || !tgt) continue;

    skeleton.push({
      type: 'arrow',
      id: edge.id,
      x: Math.round(src.x + src.width / 2),
      y: Math.round(src.y + src.height / 2),
      strokeColor: '#475569',
      strokeWidth: 2,
      strokeStyle: edge.style === 'dashed' ? 'dashed' : 'solid',
      start: { id: edge.source },
      end: { id: edge.target },
      ...(edge.label?.trim()
        ? { label: { text: edge.label.trim(), fontSize: 13 } }
        : {}),
    });
  }

  return skeleton;
}
