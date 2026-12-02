import { describe, expect, it } from 'vitest';

import type { DiagramEdgeSpec, DiagramNodeSpec } from '../api/endpoints';
import {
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

  it('aligns disconnected nodes vertically for Top-Down and horizontally for Left-Right', () => {
    const isolated: DiagramNodeSpec[] = [
      { id: 't1', label: 'Terminator', shape: 'terminal', shape_id: 'flowchart.terminator', color: 'slate', width: 164, height: 58, position: { x: 300, y: 80 } },
      { id: 'd1', label: 'Decision', shape: 'decision', shape_id: 'flowchart.decision', color: 'slate', width: 148, height: 98, position: { x: 80, y: 200 } },
    ];

    const tb = layoutFlowGraph(isolated, [], 'TB');
    expect((tb[0].position?.y ?? 0) < (tb[1].position?.y ?? 0)).toBe(true);
    // Centers aligned vertically along X axis
    const tbCenter0 = (tb[0].position?.x ?? 0) + 164 / 2;
    const tbCenter1 = (tb[1].position?.x ?? 0) + 148 / 2;
    expect(Math.abs(tbCenter0 - tbCenter1)).toBeLessThanOrEqual(2);

    const lr = layoutFlowGraph(isolated, [], 'LR');
    expect((lr[1].position?.x ?? 0) < (lr[0].position?.x ?? 0)).toBe(true);
    // Centers aligned horizontally along Y axis
    const lrCenter0 = (lr[0].position?.y ?? 0) + 58 / 2;
    const lrCenter1 = (lr[1].position?.y ?? 0) + 98 / 2;
    expect(Math.abs(lrCenter0 - lrCenter1)).toBeLessThanOrEqual(2);

    // Mixed connected + isolated keeps isolated nodes downstream in both axes
    const mixedEdges: DiagramEdgeSpec[] = [{ id: 'e1', source: 'n1', target: 'n2', style: 'solid' }];
    const mixedTb = layoutFlowGraph(SAMPLE_NODES, mixedEdges, 'TB');
    expect((mixedTb[1].position?.y ?? 0) < (mixedTb[2].position?.y ?? 0)).toBe(true);
    const mixedLr = layoutFlowGraph(SAMPLE_NODES, mixedEdges, 'LR');
    expect((mixedLr[1].position?.x ?? 0) < (mixedLr[2].position?.x ?? 0)).toBe(true);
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

  it('preserves parent_id parent-first order, custom_svg, image_data, and small freehand boxes', () => {
    const nodesWithFrame: DiagramNodeSpec[] = [
      {
        id: 'child-1',
        label: '',
        shape: 'note',
        shape_id: 'core.freehand',
        color: 'slate',
        parent_id: 'frame-1',
        width: 14,
        height: 14,
        custom_svg: '<path d="M 2 2 L 10 10" />',
        custom_viewbox: '0 0 14 14',
        position: { x: 20, y: 20 },
      },
      {
        id: 'frame-1',
        label: 'Group Frame',
        shape: 'process',
        shape_id: 'core.frame',
        color: 'slate',
        width: 300,
        height: 200,
        position: { x: 40, y: 40 },
      },
      {
        id: 'img-1',
        label: 'Logo',
        shape: 'process',
        shape_id: 'core.image',
        color: 'slate',
        image_data: 'data:image/png;base64,iVBORw0KGgo=',
        position: { x: 400, y: 40 },
      },
    ];
    const rf = toReactFlowNodes(nodesWithFrame);
    expect(rf.map((n) => n.id)).toEqual(['frame-1', 'child-1', 'img-1']);
    expect(rf[1]?.parentId).toBe('frame-1');
    expect(rf[1]?.width).toBe(14);
    expect(rf[1]?.height).toBe(14);
    const back = fromReactFlowNodes(rf);
    expect(back[1]?.parent_id).toBe('frame-1');
    expect(back[1]?.custom_svg).toBe('<path d="M 2 2 L 10 10" />');
    expect(back[1]?.custom_viewbox).toBe('0 0 14 14');
    expect(back[2]?.image_data).toBe('data:image/png;base64,iVBORw0KGgo=');
  });
});
