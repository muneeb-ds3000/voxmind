import dagre from '@dagrejs/dagre';
import type { Edge, Node } from '@xyflow/react';
import { MarkerType } from '@xyflow/react';

import type {
  DiagramEdgeSpec,
  DiagramNodeColor,
  DiagramNodeShape,
  DiagramNodeSpec,
} from '@/lib/api/endpoints';

export interface DiagramFlowNodeData extends Record<string, unknown> {
  label: string;
  subtitle: string;
  shape: DiagramNodeShape;
  color: DiagramNodeColor;
}

export type DiagramRFNode = Node<DiagramFlowNodeData, 'diagram'>;
export type DiagramRFEdge = Edge;

export const SHAPE_DIMENSIONS: Record<
  DiagramNodeShape,
  { width: number; height: number }
> = {
  process: { width: 214, height: 86 },
  decision: { width: 176, height: 112 },
  database: { width: 196, height: 98 },
  terminal: { width: 184, height: 66 },
  class: { width: 234, height: 132 },
  note: { width: 214, height: 98 },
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
    nodesep: 64,
    ranksep: 88,
    marginx: 32,
    marginy: 32,
  });

  const nodeIds = new Set<string>();
  for (const node of nodes) {
    const dims = SHAPE_DIMENSIONS[node.shape] ?? SHAPE_DIMENSIONS.process;
    g.setNode(node.id, { width: dims.width, height: dims.height });
    nodeIds.add(node.id);
  }

  for (const edge of edges) {
    if (nodeIds.has(edge.source) && nodeIds.has(edge.target) && edge.source !== edge.target) {
      g.setEdge(edge.source, edge.target);
    }
  }

  dagre.layout(g);

  return nodes.map((node, index) => {
    const dims = SHAPE_DIMENSIONS[node.shape] ?? SHAPE_DIMENSIONS.process;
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
  return nodes.map((node, idx) => ({
    id: node.id,
    type: 'diagram',
    position:
      node.position &&
      typeof node.position.x === 'number' &&
      typeof node.position.y === 'number'
        ? { x: node.position.x, y: node.position.y }
        : { x: 80 + (idx % 3) * 260, y: 80 + Math.floor(idx / 3) * 150 },
    data: {
      label: node.label,
      subtitle: node.subtitle ?? '',
      shape: node.shape ?? 'process',
      color: node.color ?? 'blue',
    },
  }));
}

export function fromReactFlowNodes(nodes: DiagramRFNode[]): DiagramNodeSpec[] {
  return nodes.map((node) => ({
    id: node.id,
    label: node.data.label || 'Untitled',
    subtitle: node.data.subtitle || '',
    shape: node.data.shape || 'process',
    color: node.data.color || 'blue',
    position: {
      x: Math.round(node.position.x),
      y: Math.round(node.position.y),
    },
  }));
}

export function toReactFlowEdges(edges: DiagramEdgeSpec[]): DiagramRFEdge[] {
  return edges.map((edge) => {
    const dashed = edge.style === 'dashed';
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      label: edge.label || undefined,
      type: edge.edge_type || 'smoothstep',
      animated: Boolean(edge.animated),
      markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
      style: {
        strokeWidth: 2,
        strokeDasharray: dashed ? '6 4' : undefined,
      },
      data: {
        style: dashed ? 'dashed' : 'solid',
        edge_type: edge.edge_type || 'smoothstep',
      },
    };
  });
}

export function fromReactFlowEdges(edges: DiagramRFEdge[]): DiagramEdgeSpec[] {
  return edges.map((edge) => {
    const edgeData = (edge.data ?? {}) as Record<string, unknown>;
    const hasDash =
      edgeData.style === 'dashed' || Boolean(edge.style?.strokeDasharray);
    const edgeType =
      edge.type === 'default' || edge.type === 'straight' || edge.type === 'smoothstep'
        ? edge.type
        : 'smoothstep';
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      label: typeof edge.label === 'string' ? edge.label : '',
      style: hasDash ? 'dashed' : 'solid',
      edge_type: edgeType,
      animated: Boolean(edge.animated),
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
    const dims = SHAPE_DIMENSIONS[node.shape] ?? SHAPE_DIMENSIONS.process;
    const x = node.position?.x ?? 0;
    const y = node.position?.y ?? 0;
    idToDims.set(node.id, { x, y, width: dims.width, height: dims.height });

    const palette = NODE_COLOR_HEX[node.color] ?? NODE_COLOR_HEX.blue;
    const exType: 'rectangle' | 'diamond' | 'ellipse' =
      node.shape === 'decision'
        ? 'diamond'
        : node.shape === 'terminal'
          ? 'ellipse'
          : 'rectangle';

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
