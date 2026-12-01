import { describe, expect, it } from 'vitest';

import type { DiagramEdgeSpec, DiagramNodeSpec } from '../api/endpoints';
import {
  buildExcalidrawSkeletonFromFlow,
  fromReactFlowEdges,
  fromReactFlowNodes,
  layoutFlowGraph,
  toReactFlowEdges,
  toReactFlowNodes,
} from './diagramLayout';

const SAMPLE_NODES: DiagramNodeSpec[] = [
  { id: 'n1', label: 'Client', subtitle: 'React UI', shape: 'terminal', shape_id: 'flowchart.terminator', color: 'slate' },
  { id: 'n2', label: 'Check Auth', subtitle: 'JWT valid?', shape: 'decision', shape_id: 'flowchart.decision', color: 'amber' },
  {
    id: 'n3',
    label: '',
    subtitle: '',
    shape: 'database',
    shape_id: 'db.cylinder',
    color: 'mint',
    width: 170,
    height: 114,
    z_index: 5,
    locked: true,
    style_props: {
      fillColor: '#0f172a',
      strokeWidth: 3,
      fontBold: true,
      rotation: 90,
    },
  },
];

const SAMPLE_EDGES: DiagramEdgeSpec[] = [
  {
    id: 'e1',
    source: 'n1',
    target: 'n2',
    source_handle: 's-2',
    target_handle: 'n-0',
    label: 'POST /login',
    style: 'solid',
    edge_type: 'step',
    z_index: 2,
    style_props: {
      strokeColor: '#3b82f6',
      markerStart: 'crow_zero_one',
      markerEnd: 'crow_one_many',
      strokePattern: 'dotted',
    },
  },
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

  it('round-trips nodes (including empty labels and slate defaults) and Crow Foot edges cleanly', () => {
    const laidOut = layoutFlowGraph(SAMPLE_NODES, SAMPLE_EDGES, 'TB');
    const rfNodes = toReactFlowNodes(laidOut);
    const backNodes = fromReactFlowNodes(rfNodes);
    expect(backNodes.map((n) => ({ id: n.id, label: n.label, shape: n.shape, shape_id: n.shape_id, color: n.color }))).toEqual([
      { id: 'n1', label: 'Client', shape: 'terminal', shape_id: 'flowchart.terminator', color: 'slate' },
      { id: 'n2', label: 'Check Auth', shape: 'decision', shape_id: 'flowchart.decision', color: 'amber' },
      { id: 'n3', label: '', shape: 'database', shape_id: 'db.cylinder', color: 'mint' },
    ]);
    expect(backNodes[2]?.z_index).toBe(5);
    expect(backNodes[2]?.locked).toBe(true);
    expect(backNodes[2]?.style_props?.rotation).toBe(90);

    const rfEdges = toReactFlowEdges(SAMPLE_EDGES);
    const backEdges = fromReactFlowEdges(rfEdges);
    expect(backEdges[0]?.edge_type).toBe('step');
    expect(backEdges[0]?.source_handle).toBe('s-2');
    expect(backEdges[0]?.target_handle).toBe('n-0');
    expect(backEdges[0]?.z_index).toBe(2);
    expect(backEdges[0]?.style_props?.markerStart).toBe('crow_zero_one');
    expect(backEdges[0]?.style_props?.markerEnd).toBe('crow_one_many');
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
