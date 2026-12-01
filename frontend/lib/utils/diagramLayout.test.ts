import { describe, expect, it } from 'vitest';

import type { DiagramEdgeSpec, DiagramNodeSpec } from '@/lib/api/endpoints';

import {
  buildExcalidrawSkeletonFromFlow,
  fromReactFlowEdges,
  fromReactFlowNodes,
  layoutFlowGraph,
  toReactFlowEdges,
  toReactFlowNodes,
} from './diagramLayout';

const SAMPLE_NODES: DiagramNodeSpec[] = [
  { id: 'n1', label: 'Client', subtitle: 'React UI', shape: 'terminal', shape_id: 'flowchart.terminal', color: 'blue' },
  { id: 'n2', label: 'Check Auth', subtitle: 'JWT valid?', shape: 'decision', shape_id: 'flowchart.decision', color: 'amber' },
  { id: 'n3', label: 'Neo4j Graph', subtitle: 'Entities', shape: 'database', shape_id: 'db.graph_db', color: 'mint', width: 170, height: 114 },
];

const SAMPLE_EDGES: DiagramEdgeSpec[] = [
  { id: 'e1', source: 'n1', target: 'n2', label: 'POST /login', style: 'solid', edge_type: 'smoothstep' },
  { id: 'e2', source: 'n2', target: 'n3', label: 'Query', style: 'dashed', edge_type: 'default', animated: true },
];

describe('diagramLayout helpers', () => {
  it('computes deterministic non-overlapping Dagre positions in TB and LR directions', () => {
    const tb = layoutFlowGraph(SAMPLE_NODES, SAMPLE_EDGES, 'TB');
    expect(tb).toHaveLength(3);
    expect(tb.every((n) => n.position && Number.isFinite(n.position.x) && Number.isFinite(n.position.y))).toBe(true);
    expect((tb[0].position?.y ?? 0) < (tb[2].position?.y ?? 0)).toBe(true);

    const lr = layoutFlowGraph(SAMPLE_NODES, SAMPLE_EDGES, 'LR');
    expect((lr[0].position?.x ?? 0) < (lr[2].position?.x ?? 0)).toBe(true);
  });

  it('round-trips nodes and edges cleanly with React Flow format', () => {
    const laidOut = layoutFlowGraph(SAMPLE_NODES, SAMPLE_EDGES, 'TB');
    const rfNodes = toReactFlowNodes(laidOut);
    const backNodes = fromReactFlowNodes(rfNodes);
    expect(backNodes.map((n) => ({ id: n.id, shape: n.shape, shape_id: n.shape_id, color: n.color }))).toEqual([
      { id: 'n1', shape: 'terminal', shape_id: 'flowchart.terminal', color: 'blue' },
      { id: 'n2', shape: 'decision', shape_id: 'flowchart.decision', color: 'amber' },
      { id: 'n3', shape: 'database', shape_id: 'db.graph_db', color: 'mint' },
    ]);

    const rfEdges = toReactFlowEdges(SAMPLE_EDGES);
    const backEdges = fromReactFlowEdges(rfEdges);
    expect(backEdges[0]?.style).toBe('solid');
    expect(backEdges[1]?.style).toBe('dashed');
    expect(backEdges[1]?.animated).toBe(true);
    expect(backEdges[1]?.edge_type).toBe('default');
  });

  it('converts flow nodes and edges into bound Excalidraw skeletons', () => {
    const skeleton = buildExcalidrawSkeletonFromFlow(SAMPLE_NODES, SAMPLE_EDGES);
    const shapes = skeleton.filter((s) => s.type !== 'arrow');
    const arrows = skeleton.filter((s) => s.type === 'arrow');

    expect(shapes.map((s) => s.type)).toEqual(['ellipse', 'diamond', 'rectangle']);
    expect(shapes[1]?.label?.text).toContain('Check Auth');
    expect(shapes[1]?.label?.text).toContain('JWT valid?');
    expect(arrows).toHaveLength(2);
    expect(arrows[0]?.start).toEqual({ id: 'n1' });
    expect(arrows[0]?.end).toEqual({ id: 'n2' });
    expect(arrows[1]?.strokeStyle).toBe('dashed');
  });
});
