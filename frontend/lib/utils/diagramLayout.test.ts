import { describe, expect, it } from 'vitest';

import type { DiagramEdgeSpec, DiagramNodeSpec } from '../api/endpoints';
import {
  assignOptimalEdgeHandles,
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

  it('auto-sizes 3 layer frames around nested components and assigns zero-tangle multi-slot handles', () => {
    const framedNodes: DiagramNodeSpec[] = [
      { id: 'f1', label: 'Front End', shape: 'process', shape_id: 'core.frame', color: 'blue' },
      { id: 'f2', label: 'Core Architecture', shape: 'process', shape_id: 'core.frame', color: 'mint' },
      { id: 'f3', label: 'Storage', shape: 'process', shape_id: 'core.frame', color: 'purple' },
      { id: 'fe1', label: 'Web App', shape: 'terminal', shape_id: 'flowchart.terminator', color: 'blue', parent_id: 'f1' },
      { id: 'fe2', label: 'Mobile App', shape: 'terminal', shape_id: 'flowchart.terminator', color: 'blue', parent_id: 'f1' },
      { id: 'gw', label: 'API Gateway', shape: 'process', color: 'mint', parent_id: 'f2' },
      { id: 's1', label: 'Auth Service', shape: 'process', color: 'mint', parent_id: 'f2' },
      { id: 's2', label: 'Catalog Service', shape: 'process', color: 'mint', parent_id: 'f2' },
      { id: 's3', label: 'Order Service', shape: 'process', color: 'mint', parent_id: 'f2' },
      { id: 'db1', label: 'Product DB', shape: 'database', shape_id: 'db.cylinder', color: 'purple', parent_id: 'f3' },
    ];
    const framedEdges: DiagramEdgeSpec[] = [
      { id: 'e1', source: 'fe1', target: 'gw', label: 'HTTPS' },
      { id: 'e2', source: 'fe2', target: 'gw', label: 'HTTPS' },
      { id: 'e3', source: 'gw', target: 's1', label: 'Route' },
      { id: 'e4', source: 'gw', target: 's2', label: 'Route' },
      { id: 'e5', source: 'gw', target: 's3', label: 'Route' },
      { id: 'e6', source: 's2', target: 'db1', label: 'Query' },
      { id: 'e7', source: 'gw', target: 'fe1', label: 'Response' },
    ];

    const tbNodes = layoutFlowGraph(framedNodes, framedEdges, 'TB');
    const byId = new Map(tbNodes.map((n) => [n.id, n]));
    // Frame f1 is above f2, which is above f3
    expect((byId.get('f1')!.position?.y ?? 0) < (byId.get('f2')!.position?.y ?? 0)).toBe(true);
    expect((byId.get('f2')!.position?.y ?? 0) < (byId.get('f3')!.position?.y ?? 0)).toBe(true);
    // Frames expand generously around their children
    expect(byId.get('f2')!.width).toBeGreaterThan(400);
    expect(byId.get('f2')!.z_index).toBe(-10);

    const routed = assignOptimalEdgeHandles(tbNodes, framedEdges, {
      forceReassign: true,
      direction: 'TB',
    });
    const rById = new Map(routed.map((e) => [e.id, e]));
    // Gateway -> s1, s2, s3 fans out across 3 distinct ordered bottom slots matching left-to-right child X
    const targetSlots = [
      { x: byId.get('s1')!.position!.x, handle: rById.get('e3')!.source_handle },
      { x: byId.get('s2')!.position!.x, handle: rById.get('e4')!.source_handle },
      { x: byId.get('s3')!.position!.x, handle: rById.get('e5')!.source_handle },
    ].sort((a, b) => a.x - b.x);
    expect(new Set(targetSlots.map((t) => t.handle)).size).toBe(3);
    expect(targetSlots.map((t) => t.handle)).toEqual(['bottom-s1', 's-2', 'bottom-s4']);

    // Sequential flow through gw enters top and exits bottom (never leaving through the top entry port)
    expect(rById.get('e1')!.target_handle).toMatch(/top|n-0/);
    expect(rById.get('e4')!.source_handle).toBe('s-2');

    // Bidirectional pair fe1 <-> gw separates onto parallel distinct slots
    expect(rById.get('e1')!.source_handle).not.toBe(rById.get('e7')!.target_handle);
    expect(rById.get('e1')!.target_handle).not.toBe(rById.get('e7')!.source_handle);
  });

  it('routes do-while loop back-edges cleanly out the right side without crossing or overlapping labels', () => {
    const loopNodes: DiagramNodeSpec[] = [
      { id: 'start', label: 'Start', subtitle: 'Entry point', shape: 'terminal', shape_id: 'flowchart.terminator', color: 'mint' },
      { id: 'init', label: 'Initialize Variables', subtitle: 'Set starting values', shape: 'process', shape_id: 'flowchart.process', color: 'mint' },
      { id: 'body', label: 'Execute Body', subtitle: 'Perform actions', shape: 'process', shape_id: 'flowchart.process', color: 'mint' },
      { id: 'cond', label: 'Condition Met?', subtitle: 'Check loop criteria', shape: 'decision', shape_id: 'flowchart.decision', color: 'amber' },
      { id: 'end', label: 'End', subtitle: 'Exit loop', shape: 'terminal', shape_id: 'flowchart.terminator', color: 'coral' },
    ];
    const loopEdges: DiagramEdgeSpec[] = [
      { id: 'e1', source: 'start', target: 'init', label: 'proceed' },
      { id: 'e2', source: 'init', target: 'body', label: 'enter loop' },
      { id: 'e3', source: 'body', target: 'cond', label: 'evaluate' },
      { id: 'e4', source: 'cond', target: 'body', label: 'True' },
      { id: 'e5', source: 'cond', target: 'end', label: 'False' },
    ];

    const laidOut = layoutFlowGraph(loopNodes, loopEdges, 'TB');
    const byId = new Map(laidOut.map((n) => [n.id, n]));
    // Strict vertical forward progression: Start -> Init -> Body -> Cond -> End
    expect((byId.get('start')!.position?.y ?? 0) < (byId.get('init')!.position?.y ?? 0)).toBe(true);
    expect((byId.get('init')!.position?.y ?? 0) < (byId.get('body')!.position?.y ?? 0)).toBe(true);
    expect((byId.get('body')!.position?.y ?? 0) < (byId.get('cond')!.position?.y ?? 0)).toBe(true);
    expect((byId.get('cond')!.position?.y ?? 0) < (byId.get('end')!.position?.y ?? 0)).toBe(true);

    const routed = assignOptimalEdgeHandles(laidOut, loopEdges, {
      forceReassign: true,
      direction: 'TB',
    });
    const rById = new Map(routed.map((e) => [e.id, e]));
    // Forward edge goes straight down center (bottom -> top)
    expect(rById.get('e3')!.source_handle).toBe('s-2');
    expect(rById.get('e3')!.target_handle).toBe('n-0');
    // Back-edge routes out the RIGHT side of Condition diamond into RIGHT side of Execute Body
    expect(rById.get('e4')!.source_handle).toMatch(/e-1|right/);
    expect(rById.get('e4')!.target_handle).toMatch(/e-1|right/);
    expect(rById.get('e4')!.style_props?.stepOffset).toBeGreaterThanOrEqual(52);
  });

  it('keeps parallel horizontal bidirectional edges parallel without X-crossing and separates overlapping labels', () => {
    const pairNodes: DiagramNodeSpec[] = [
      { id: 'a', label: 'Client', shape: 'process', color: 'blue', position: { x: 40, y: 120 }, width: 180, height: 80 },
      { id: 'b', label: 'Server', shape: 'process', color: 'mint', position: { x: 340, y: 120 }, width: 180, height: 80 },
    ];
    const pairEdges: DiagramEdgeSpec[] = [
      { id: 'req', source: 'a', target: 'b', label: 'Request' },
      { id: 'res', source: 'b', target: 'a', label: 'Response' },
    ];

    const routed = assignOptimalEdgeHandles(pairNodes, pairEdges, {
      forceReassign: true,
      direction: 'TB',
    });
    const req = routed.find((e) => e.id === 'req')!;
    const res = routed.find((e) => e.id === 'res')!;
    // Both edges occupy matching vertical slot indices on facing sides (no X crossing!)
    expect(req.source_handle).toBe('right-s2');
    expect(req.target_handle).toBe('left-s2');
    expect(res.source_handle).toBe('left-s3');
    expect(res.target_handle).toBe('right-s3');
    // Overlapping mid-edge labels separate automatically
    const reqOffX = req.style_props?.labelOffsetX ?? 0;
    const resOffX = res.style_props?.labelOffsetX ?? 0;
    expect(reqOffX).not.toBe(resOffX);
  });
});
