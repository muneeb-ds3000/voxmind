import {
  getCachedSvgContour,
  parseViewBox,
} from './svgContourSampler';
import type { DiagramShapeDefinition, NormalizedPort } from './types';

export type ShapeContourKind =
  | 'cylinder'
  | 'ellipse'
  | 'diamond'
  | 'triangle'
  | 'polygon'
  | 'parallelogram'
  | 'pill'
  | 'lifeline'
  | 'card-rect'
  | 'svg-rect';

export interface CylinderBoundaryProfile {
  kind: 'cylinder';
  rx: number;
  ry: number;
  topCy: number;
  botCy: number;
}

export interface EllipseBoundaryProfile {
  kind: 'ellipse';
  rx: number;
  ry: number;
  cx?: number;
  cy?: number;
}

export interface DiamondBoundaryProfile {
  kind: 'diamond';
  ix: number;
  iy: number;
}

export interface TriangleBoundaryProfile {
  kind: 'triangle';
  apex: [number, number];
  bottomRight: [number, number];
  bottomLeft: [number, number];
}

export interface PolygonBoundaryProfile {
  kind: 'polygon';
  vertices: Array<[number, number]>;
}

export interface ParallelogramBoundaryProfile {
  kind: 'parallelogram';
  topLeftX: number;
  topRightX: number;
  bottomRightX: number;
  bottomLeftX: number;
  iy: number;
}

export interface PillBoundaryProfile {
  kind: 'pill';
  ix: number;
  iy: number;
  rx: number;
}

export interface LifelineBoundaryProfile {
  kind: 'lifeline';
  headTopY: number;
  headBotY: number;
  headLeftX: number;
  headRightX: number;
  shaftBotY: number;
}

export interface RectBoundaryProfile {
  kind: 'card-rect' | 'svg-rect';
  ix: number;
  iy: number;
}

export type ShapeBoundaryProfile =
  | CylinderBoundaryProfile
  | EllipseBoundaryProfile
  | DiamondBoundaryProfile
  | TriangleBoundaryProfile
  | PolygonBoundaryProfile
  | ParallelogramBoundaryProfile
  | PillBoundaryProfile
  | LifelineBoundaryProfile
  | RectBoundaryProfile;

export interface ShapeContourPortSet {
  profile: ShapeBoundaryProfile;
  boundaryKey: string;
  mainPorts: NormalizedPort[];
  perimeterPorts: NormalizedPort[];
}

export interface ShapeContourOptions {
  width?: number;
  height?: number;
  rotation?: number;
  flipH?: boolean;
  flipV?: boolean;
  aspectLocked?: boolean;
  customViewBox?: string;
  contourKey?: string;
}

const CARD_KINDS = new Set([
  'er-table',
  'compartment',
  'c4',
  'boundary',
  'swimlane',
  'fragment',
  'dfd-gs',
  'frame',
  'text',
  'image',
]);

/**
 * Parametric `<svg>` silhouettes rendered WITHOUT `preserveAspectRatio="none"` (browser
 * defaults to `xMidYMid meet`), mapped by their exact `viewBox` `[w, h]`.
 */
export const PARAMETRIC_MEET_VIEWBOX: Record<string, [number, number]> = {
  'flowchart.sequential_storage': [90, 80],
  'flowchart.collate': [80, 80],
  'bpmn.data_object': [80, 96],
  'c4.person': [100, 100],
  'arrow.cycle': [80, 80],
  'basic.cross': [80, 80],
  'basic.bracket_left': [40, 120],
  'basic.bracket_right': [40, 120],
  'cs.tree_node': [80, 80],
  'cs.neural_layer': [60, 130],
  'uml.provided_interface': [80, 80],
  'uml.required_interface': [80, 80],
  'uml.provided_required_interface': [90, 80],
  'uml.actor': [80, 106],
  'uml.junction': [80, 80],
  'uml.activity_final': [80, 80],
  'uml.flow_final': [80, 80],
  'uml.initial_node': [80, 80],
  'uml.exit_point': [80, 80],
  'uml.time_event': [80, 90],
  'uml.entry_point': [80, 80],
  'uml.shallow_history': [80, 80],
  'uml.deep_history': [80, 80],
  'uml.terminate': [80, 80],
  'uml.destruction': [80, 80],
  'uml.actor_lifeline': [100, 200],
  'uml.boundary_lifeline': [100, 200],
  'uml.control_lifeline': [100, 200],
  'uml.entity_lifeline': [100, 200],
  'uml.database_lifeline': [100, 200],
  'uml.queue_lifeline': [100, 200],
  'uml.collections_lifeline': [100, 200],
  'uml.boundary_object': [96, 80],
  'uml.control_object': [80, 90],
  'uml.entity_object': [80, 80],
  'uml.time_observation': [100, 50],
  'uml.found_message': [90, 40],
  'uml.lost_message': [90, 40],
  'net.router': [100, 84],
  'net.switch': [120, 70],
  'net.firewall': [100, 84],
  'net.load_balancer': [110, 80],
  'net.server_tower': [80, 110],
  'net.blade_stack': [100, 90],
  'net.k8s_pv': [90, 86],
  'ui.toggle': [70, 36],
  'ui.radio': [40, 40],
  'ui.checkbox': [40, 40],
  'ui.slider': [160, 36],
  'ui.breadcrumb': [180, 34],
  'ui.pagination': [180, 38],
  'ui.avatar': [80, 80],
  'sysml.flow_port': [60, 60],
  'eip.router': [90, 76],
  'eip.filter': [90, 76],
  'eip.splitter': [90, 76],
  'eip.aggregator': [90, 76],
};

const MEASURED_PARAMETRIC_SHAPES = new Set([
  'basic.cloud',
  'net.cloud',
  'basic.callout',
  'basic.folder',
  'basic.banner',
  'basic.bracket_left',
  'basic.bracket_right',
  'basic.cylinder_h',
  'flowchart.document',
  'flowchart.multi_document',
  'flowchart.delay',
  'flowchart.display',
  'flowchart.stored_data',
  'flowchart.paper_tape',
  'flowchart.sequential_storage',
  'uml.actor',
  'c4.person',
  'arrow.cycle',
  'uml.required_interface',
  'uml.provided_interface',
  'uml.provided_required_interface',
  'uml.boundary_object',
  'uml.control_object',
  'uml.entity_object',
  'uml.found_message',
  'uml.lost_message',
  'uml.package',
  'uml.profile',
  'uml.node_cube',
  'uml.device',
  'uml.exec_env',
  'uml.component',
  'uml.module',
  'uml.subsystem',
  'uml.note',
  'uml.constraint',
  'uml.artifact',
  'bpmn.data_object',
  'net.router',
  'net.switch',
  'net.firewall',
  'net.load_balancer',
  'net.server_tower',
  'net.blade_stack',
  'ui.slider',
  'ui.breadcrumb',
  'ui.pagination',
  'cs.stack',
  'cs.queue',
  'cs.neural_layer',
]);

/**
 * Determine whether live DOM geometry measurement (`ensureSvgContourMeasured`) should
 * supply the normalized boundary contour for this shape.
 */
export function shouldUseMeasuredSvgContour(
  shapeId: string,
  def?: DiagramShapeDefinition,
): boolean {
  if (
    (def?.cardKind && CARD_KINDS.has(def.cardKind)) ||
    shapeId === 'core.frame' ||
    shapeId === 'core.text' ||
    shapeId === 'core.image' ||
    shapeId === 'core.freehand'
  ) {
    return false;
  }
  if (def && def.renderKind !== 'parametric') return true;
  if (shapeId === 'core.custom_svg' || shapeId.startsWith('custom.')) return true;
  return MEASURED_PARAMETRIC_SHAPES.has(shapeId);
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function lerpPt(a: [number, number], b: [number, number], t: number): [number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function circleEdgeAtDeg(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  deg: number,
): [number, number] {
  const rad = (deg * Math.PI) / 180;
  return [cx + rx * Math.cos(rad), cy + ry * Math.sin(rad)];
}

/**
 * Map a normalized `[0..1]` viewBox point into a node container of `(nodeW, nodeH)`
 * when rendered under SVG `preserveAspectRatio="xMidYMid meet"`.
 */
export function mapMeetViewport(
  pt: { x: number; y: number },
  vbW: number,
  vbH: number,
  nodeW: number,
  nodeH: number,
): { x: number; y: number } {
  if (vbW <= 0 || vbH <= 0 || nodeW <= 0 || nodeH <= 0) return pt;
  const scale = Math.min(nodeW / vbW, nodeH / vbH);
  const renW = vbW * scale;
  const renH = vbH * scale;
  const offX = (nodeW - renW) / 2;
  const offY = (nodeH - renH) / 2;
  return {
    x: (offX + pt.x * renW) / nodeW,
    y: (offY + pt.y * renH) / nodeH,
  };
}

function rotateSide(
  side: NormalizedPort['side'],
  rotationDeg: number,
): NormalizedPort['side'] {
  const baseDeg =
    side === 'top' ? -90 : side === 'right' ? 0 : side === 'bottom' ? 90 : 180;
  let a = (baseDeg + rotationDeg) % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  if (a >= -45 && a < 45) return 'right';
  if (a >= 45 && a < 135) return 'bottom';
  if (a >= -135 && a < -45) return 'top';
  return 'left';
}

/**
 * Rotate & mirror a normalized port `[0..1]` about the node center `(0.5, 0.5)` in true
 * world pixel aspect ratio so attached connectors & hover dots stay pinned on the visual wall.
 * Intentionally NOT clamped to `[0, 1]` when rotated so rectangular corners/edges track outside
 * the unrotated CSS bounding box!
 */
export function transformPortForNode(
  port: NormalizedPort,
  width: number,
  height: number,
  rotationDeg = 0,
  flipH = false,
  flipV = false,
): NormalizedPort {
  let x = flipH ? 1 - port.x : port.x;
  let y = flipV ? 1 - port.y : port.y;
  let side = port.side;
  if (flipH) {
    if (side === 'left') side = 'right';
    else if (side === 'right') side = 'left';
  }
  if (flipV) {
    if (side === 'top') side = 'bottom';
    else if (side === 'bottom') side = 'top';
  }

  if (rotationDeg !== 0 && width > 0 && height > 0) {
    const rad = (rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const dx = (x - 0.5) * width;
    const dy = (y - 0.5) * height;
    const rx = dx * cos - dy * sin;
    const ry = dx * sin + dy * cos;
    x = 0.5 + rx / width;
    y = 0.5 + ry / height;
    side = rotateSide(side, rotationDeg);
  }

  return { ...port, x, y, side };
}

/**
 * Derive exact normalized `[0..1]` boundary contour profile matching the drawn
 * SVG geometry in `ParametricShapeSvg` / `ParametricBasicSvg` / `ParametricTechSvg`
 * or flush HTML borders for card shapes.
 *
 * All explicit `shapeId` profiles MUST execute before generic `excalidrawHint` fallbacks!
 */
export function resolveShapeBoundary(
  shapeId: string,
  def?: DiagramShapeDefinition,
): ShapeBoundaryProfile {
  if (
    (def?.cardKind && CARD_KINDS.has(def.cardKind)) ||
    shapeId === 'core.frame' ||
    shapeId === 'core.text' ||
    shapeId === 'core.image'
  ) {
    return { kind: 'card-rect', ix: 0, iy: 0 };
  }

  // Lifelines (header box + vertical center dashed shaft)
  if (shapeId === 'uml.lifeline' || shapeId === 'uml.active_lifeline') {
    return {
      kind: 'lifeline',
      headTopY: 4 / 200,
      headBotY: 48 / 200,
      headLeftX: 6 / 120,
      headRightX: 114 / 120,
      shaftBotY: 196 / 200,
    };
  }
  if (shapeId === 'uml.actor_lifeline') {
    return {
      kind: 'lifeline',
      headTopY: 5 / 200,
      headBotY: 60 / 200,
      headLeftX: 34 / 100,
      headRightX: 66 / 100,
      shaftBotY: 196 / 200,
    };
  }
  if (shapeId === 'uml.boundary_lifeline') {
    return {
      kind: 'lifeline',
      headTopY: 10 / 200,
      headBotY: 50 / 200,
      headLeftX: 20 / 100,
      headRightX: 76 / 100,
      shaftBotY: 196 / 200,
    };
  }
  if (shapeId === 'uml.control_lifeline') {
    return {
      kind: 'lifeline',
      headTopY: 12 / 200,
      headBotY: 54 / 200,
      headLeftX: 29 / 100,
      headRightX: 71 / 100,
      shaftBotY: 196 / 200,
    };
  }
  if (shapeId === 'uml.entity_lifeline') {
    return {
      kind: 'lifeline',
      headTopY: 7 / 200,
      headBotY: 50 / 200,
      headLeftX: 26 / 100,
      headRightX: 74 / 100,
      shaftBotY: 196 / 200,
    };
  }
  if (shapeId === 'uml.database_lifeline') {
    return {
      kind: 'lifeline',
      headTopY: 6 / 200,
      headBotY: 54 / 200,
      headLeftX: 22 / 100,
      headRightX: 78 / 100,
      shaftBotY: 196 / 200,
    };
  }
  if (shapeId === 'uml.queue_lifeline') {
    return {
      kind: 'lifeline',
      headTopY: 12 / 200,
      headBotY: 48 / 200,
      headLeftX: 12 / 100,
      headRightX: 88 / 100,
      shaftBotY: 196 / 200,
    };
  }
  if (shapeId === 'uml.collections_lifeline') {
    return {
      kind: 'lifeline',
      headTopY: 8 / 200,
      headBotY: 50 / 200,
      headLeftX: 14 / 100,
      headRightX: 88 / 100,
      shaftBotY: 196 / 200,
    };
  }

  // Cylinders
  if (shapeId === 'db.cylinder' || shapeId === 'erd.database' || shapeId === 'bpmn.data_store') {
    return { kind: 'cylinder', rx: 0.46, ry: 0.09, topCy: 0.16, botCy: 0.84 };
  }
  if (shapeId === 'c4.database') {
    return { kind: 'cylinder', rx: 0.44, ry: 0.1, topCy: 0.18, botCy: 0.82 };
  }

  // Pill shapes (MUST come before generic `excalidrawHint === 'ellipse'` fallback!)
  if (shapeId === 'flowchart.terminator') {
    return { kind: 'pill', ix: 2 / 120, iy: 2 / 50, rx: 23 / 120 };
  }
  if (shapeId === 'archi.service') {
    return { kind: 'pill', ix: 3 / 130, iy: 3 / 60, rx: 27 / 130 };
  }
  if (shapeId === 'ui.search_bar') {
    return { kind: 'pill', ix: 3 / 160, iy: 4 / 40, rx: 16 / 160 };
  }
  if (shapeId === 'ui.toggle') {
    return { kind: 'pill', ix: 4 / 70, iy: 5 / 36, rx: 13 / 70 };
  }
  if (shapeId === 'uml.continuation') {
    return { kind: 'pill', ix: 3 / 140, iy: 3 / 44, rx: 19 / 140 };
  }

  // Ellipses & Circles
  if (shapeId === 'basic.circle') {
    return { kind: 'ellipse', rx: 36 / 80, ry: 36 / 80 };
  }
  if (shapeId === 'basic.ellipse') {
    return { kind: 'ellipse', rx: 57 / 120, ry: 32 / 70 };
  }
  if (shapeId === 'flowchart.on_page' || shapeId === 'dfd.process_yd') {
    return { kind: 'ellipse', rx: 35 / 80, ry: 35 / 80 };
  }
  if (shapeId === 'flowchart.sequential_storage') {
    return { kind: 'ellipse', rx: 34 / 90, ry: 34 / 80, cx: 42 / 90, cy: 40 / 80 };
  }
  if (
    shapeId === 'flowchart.or_junction' ||
    shapeId === 'flowchart.summing_junction' ||
    shapeId === 'cs.tree_node'
  ) {
    return { kind: 'ellipse', rx: 34 / 80, ry: 34 / 80 };
  }
  if (
    shapeId.startsWith('bpmn.start') ||
    shapeId.startsWith('bpmn.intermediate') ||
    shapeId.startsWith('bpmn.end')
  ) {
    return { kind: 'ellipse', rx: 33 / 80, ry: 33 / 80 };
  }
  if (
    shapeId === 'erd.attribute' ||
    shapeId === 'erd.key_attribute' ||
    shapeId === 'erd.derived_attribute'
  ) {
    return { kind: 'ellipse', rx: 56 / 120, ry: 28 / 64 };
  }
  if (shapeId === 'erd.multivalued_attribute') {
    return { kind: 'ellipse', rx: 57 / 120, ry: 31 / 68 };
  }
  if (shapeId === 'uml.usecase' || shapeId === 'uml.usecase_ext') {
    return { kind: 'ellipse', rx: 61 / 130, ry: 34 / 76 };
  }
  if (shapeId === 'uml.collaboration' || shapeId === 'uml.collaboration_use') {
    return { kind: 'ellipse', rx: 56 / 120, ry: 31 / 70 };
  }
  if (shapeId === 'uml.entry_point') {
    return { kind: 'ellipse', rx: 28 / 80, ry: 28 / 80 };
  }
  if (shapeId === 'uml.junction') {
    return { kind: 'ellipse', rx: 20 / 80, ry: 20 / 80 };
  }
  if (
    shapeId === 'uml.shallow_history' ||
    shapeId === 'uml.deep_history' ||
    shapeId === 'uml.activity_final'
  ) {
    return { kind: 'ellipse', rx: 32 / 80, ry: 32 / 80 };
  }
  if (
    shapeId === 'uml.flow_final' ||
    shapeId === 'uml.exit_point' ||
    shapeId === 'uml.initial_node'
  ) {
    return { kind: 'ellipse', rx: 30 / 80, ry: 30 / 80 };
  }
  if (shapeId === 'ui.radio') {
    return { kind: 'ellipse', rx: 15 / 40, ry: 15 / 40 };
  }
  if (shapeId === 'ui.avatar') {
    return { kind: 'ellipse', rx: 35 / 80, ry: 35 / 80 };
  }

  // Diamonds
  if (shapeId === 'flowchart.decision' || shapeId === 'flowchart.sort') {
    return { kind: 'diamond', ix: 0.03, iy: 0.03 };
  }
  if (shapeId === 'erd.relationship' || shapeId === 'erd.identifying_relationship') {
    return { kind: 'diamond', ix: 0.03, iy: 3 / 80 };
  }
  if (
    shapeId.startsWith('bpmn.gateway') ||
    shapeId === 'uml.decision_merge' ||
    shapeId === 'uml.choice_state'
  ) {
    return { kind: 'diamond', ix: 0.04, iy: 0.04 };
  }

  // Triangles, Octagons, Stars, Hexagons, Pentagons, Trapezoids, Parallelograms, Block Arrows
  if (shapeId === 'basic.triangle' || shapeId === 'flowchart.extract') {
    return {
      kind: 'triangle',
      apex: [0.5, 4 / 90],
      bottomRight: [0.96, 86 / 90],
      bottomLeft: [0.04, 86 / 90],
    };
  }
  if (shapeId === 'flowchart.merge') {
    return {
      kind: 'triangle',
      apex: [0.5, 86 / 90],
      bottomRight: [0.96, 4 / 90],
      bottomLeft: [0.04, 4 / 90],
    };
  }
  if (shapeId === 'basic.right_triangle') {
    return {
      kind: 'triangle',
      apex: [4 / 100, 4 / 90],
      bottomRight: [96 / 100, 86 / 90],
      bottomLeft: [4 / 100, 86 / 90],
    };
  }
  if (shapeId === 'basic.hexagon') {
    return {
      kind: 'polygon',
      vertices: [
        [24 / 120, 4 / 80],
        [96 / 120, 4 / 80],
        [116 / 120, 40 / 80],
        [96 / 120, 76 / 80],
        [24 / 120, 76 / 80],
        [4 / 120, 40 / 80],
      ],
    };
  }
  if (shapeId === 'basic.octagon') {
    return {
      kind: 'polygon',
      vertices: [
        [30 / 100, 4 / 100],
        [70 / 100, 4 / 100],
        [96 / 100, 30 / 100],
        [96 / 100, 70 / 100],
        [70 / 100, 96 / 100],
        [30 / 100, 96 / 100],
        [4 / 100, 70 / 100],
        [4 / 100, 30 / 100],
      ],
    };
  }
  if (shapeId === 'basic.star') {
    return {
      kind: 'polygon',
      vertices: [
        [50 / 100, 5 / 96],
        [62 / 100, 36 / 96],
        [96 / 100, 36 / 96],
        [68 / 100, 57 / 96],
        [79 / 100, 90 / 96],
        [50 / 100, 70 / 96],
        [21 / 100, 90 / 96],
        [32 / 100, 57 / 96],
        [4 / 100, 36 / 96],
        [38 / 100, 36 / 96],
      ],
    };
  }
  if (shapeId === 'basic.cross') {
    return {
      kind: 'polygon',
      vertices: [
        [30 / 80, 6 / 80],
        [50 / 80, 6 / 80],
        [50 / 80, 30 / 80],
        [74 / 80, 30 / 80],
        [74 / 80, 50 / 80],
        [50 / 80, 50 / 80],
        [50 / 80, 74 / 80],
        [30 / 80, 74 / 80],
        [30 / 80, 50 / 80],
        [6 / 80, 50 / 80],
        [6 / 80, 30 / 80],
        [30 / 80, 30 / 80],
      ],
    };
  }
  if (shapeId === 'basic.cube') {
    return {
      kind: 'polygon',
      vertices: [
        [50 / 100, 6 / 96],
        [92 / 100, 24 / 96],
        [92 / 100, 72 / 96],
        [50 / 100, 90 / 96],
        [8 / 100, 72 / 96],
        [8 / 100, 24 / 96],
      ],
    };
  }
  if (shapeId === 'basic.chevron') {
    return {
      kind: 'polygon',
      vertices: [
        [4 / 130, 6 / 64],
        [102 / 130, 6 / 64],
        [126 / 130, 32 / 64],
        [102 / 130, 58 / 64],
        [4 / 130, 58 / 64],
        [24 / 130, 32 / 64],
      ],
    };
  }
  if (shapeId === 'flowchart.preparation') {
    return {
      kind: 'polygon',
      vertices: [
        [18 / 120, 2 / 60],
        [102 / 120, 2 / 60],
        [118 / 120, 30 / 60],
        [102 / 120, 58 / 60],
        [18 / 120, 58 / 60],
        [2 / 120, 30 / 60],
      ],
    };
  }
  if (shapeId === 'basic.pentagon') {
    return {
      kind: 'polygon',
      vertices: [
        [0.5, 4 / 96],
        [0.96, 38 / 96],
        [0.78, 92 / 96],
        [0.22, 92 / 96],
        [0.04, 38 / 96],
      ],
    };
  }
  if (shapeId === 'flowchart.off_page') {
    return {
      kind: 'polygon',
      vertices: [
        [4 / 80, 4 / 80],
        [76 / 80, 4 / 80],
        [76 / 80, 52 / 80],
        [40 / 80, 76 / 80],
        [4 / 80, 52 / 80],
      ],
    };
  }
  if (shapeId === 'flowchart.loop_start') {
    return {
      kind: 'polygon',
      vertices: [
        [18 / 120, 2 / 60],
        [102 / 120, 2 / 60],
        [118 / 120, 18 / 60],
        [118 / 120, 58 / 60],
        [2 / 120, 58 / 60],
        [2 / 120, 18 / 60],
      ],
    };
  }
  if (shapeId === 'flowchart.loop_end') {
    return {
      kind: 'polygon',
      vertices: [
        [2 / 120, 2 / 60],
        [118 / 120, 2 / 60],
        [118 / 120, 42 / 60],
        [102 / 120, 58 / 60],
        [18 / 120, 58 / 60],
        [2 / 120, 42 / 60],
      ],
    };
  }
  if (shapeId === 'flowchart.manual_input') {
    return {
      kind: 'polygon',
      vertices: [
        [2 / 120, 20 / 70],
        [118 / 120, 2 / 70],
        [118 / 120, 68 / 70],
        [2 / 120, 68 / 70],
      ],
    };
  }
  if (shapeId === 'flowchart.punched_card') {
    return {
      kind: 'polygon',
      vertices: [
        [24 / 120, 3 / 64],
        [117 / 120, 3 / 64],
        [117 / 120, 61 / 64],
        [3 / 120, 61 / 64],
        [3 / 120, 24 / 64],
      ],
    };
  }
  if (shapeId === 'flowchart.collate') {
    return {
      kind: 'polygon',
      vertices: [
        [6 / 80, 4 / 80],
        [74 / 80, 4 / 80],
        [40 / 80, 40 / 80],
        [74 / 80, 76 / 80],
        [6 / 80, 76 / 80],
        [40 / 80, 40 / 80],
      ],
    };
  }
  if (shapeId === 'uml.send_signal') {
    return {
      kind: 'polygon',
      vertices: [
        [3 / 120, 4 / 60],
        [96 / 120, 4 / 60],
        [117 / 120, 30 / 60],
        [96 / 120, 56 / 60],
        [3 / 120, 56 / 60],
      ],
    };
  }
  if (shapeId === 'uml.accept_event') {
    return {
      kind: 'polygon',
      vertices: [
        [3 / 120, 4 / 60],
        [117 / 120, 4 / 60],
        [117 / 120, 56 / 60],
        [3 / 120, 56 / 60],
        [24 / 120, 30 / 60],
      ],
    };
  }
  if (shapeId === 'uml.time_event') {
    return {
      kind: 'polygon',
      vertices: [
        [12 / 80, 8 / 90],
        [68 / 80, 8 / 90],
        [40 / 80, 45 / 90],
        [68 / 80, 82 / 90],
        [12 / 80, 82 / 90],
        [40 / 80, 45 / 90],
      ],
    };
  }
  if (shapeId === 'net.k8s_pv') {
    return {
      kind: 'polygon',
      vertices: [
        [45 / 90, 4 / 86],
        [82 / 90, 20 / 86],
        [86 / 90, 58 / 86],
        [62 / 90, 82 / 86],
        [28 / 90, 82 / 86],
        [4 / 90, 58 / 86],
        [8 / 90, 20 / 86],
      ],
    };
  }
  if (shapeId === 'archi.node') {
    return {
      kind: 'polygon',
      vertices: [
        [3 / 120, 16 / 84],
        [18 / 120, 3 / 84],
        [117 / 120, 3 / 84],
        [117 / 120, 68 / 84],
        [102 / 120, 81 / 84],
        [3 / 120, 81 / 84],
      ],
    };
  }
  if (shapeId === 'arrow.block_right') {
    return {
      kind: 'polygon',
      vertices: [
        [6 / 120, 18 / 60],
        [76 / 120, 18 / 60],
        [76 / 120, 6 / 60],
        [114 / 120, 30 / 60],
        [76 / 120, 54 / 60],
        [76 / 120, 42 / 60],
        [6 / 120, 42 / 60],
      ],
    };
  }
  if (shapeId === 'arrow.block_left') {
    return {
      kind: 'polygon',
      vertices: [
        [114 / 120, 18 / 60],
        [44 / 120, 18 / 60],
        [44 / 120, 6 / 60],
        [6 / 120, 30 / 60],
        [44 / 120, 54 / 60],
        [44 / 120, 42 / 60],
        [114 / 120, 42 / 60],
      ],
    };
  }
  if (shapeId === 'arrow.block_up') {
    return {
      kind: 'polygon',
      vertices: [
        [18 / 60, 114 / 120],
        [18 / 60, 44 / 120],
        [6 / 60, 44 / 120],
        [30 / 60, 6 / 120],
        [54 / 60, 44 / 120],
        [42 / 60, 44 / 120],
        [42 / 60, 114 / 120],
      ],
    };
  }
  if (shapeId === 'arrow.block_down') {
    return {
      kind: 'polygon',
      vertices: [
        [18 / 60, 6 / 120],
        [18 / 60, 76 / 120],
        [6 / 60, 76 / 120],
        [30 / 60, 114 / 120],
        [54 / 60, 76 / 120],
        [42 / 60, 76 / 120],
        [42 / 60, 6 / 120],
      ],
    };
  }

  // Parallelograms & Trapezoids
  if (shapeId === 'flowchart.io' || shapeId === 'basic.parallelogram') {
    return {
      kind: 'parallelogram',
      topLeftX: 18 / 120,
      topRightX: 118 / 120,
      bottomRightX: 102 / 120,
      bottomLeftX: 2 / 120,
      iy: 2 / 60,
    };
  }
  if (shapeId === 'flowchart.manual_op') {
    return {
      kind: 'parallelogram',
      topLeftX: 2 / 120,
      topRightX: 118 / 120,
      bottomRightX: 102 / 120,
      bottomLeftX: 18 / 120,
      iy: 2 / 60,
    };
  }
  if (shapeId === 'basic.trapezoid') {
    return {
      kind: 'parallelogram',
      topLeftX: 22 / 120,
      topRightX: 98 / 120,
      bottomRightX: 116 / 120,
      bottomLeftX: 4 / 120,
      iy: 4 / 64,
    };
  }

  // External / custom SVGs generally fill their viewBox cleanly unless measured contour overrides
  if ((def && def.renderKind !== 'parametric') || shapeId === 'core.custom_svg' || shapeId.startsWith('custom.')) {
    return { kind: 'svg-rect', ix: 0, iy: 0 };
  }

  // Specific parametric SVG rect insets matching their exact `<rect>` geometry
  if (
    shapeId === 'flowchart.process' ||
    shapeId === 'dfd.external_entity' ||
    shapeId === 'basic.square_rect' ||
    shapeId === 'basic.rounded_rect'
  ) {
    return { kind: 'svg-rect', ix: 0.02, iy: 2 / 60 };
  }
  if (shapeId.startsWith('bpmn.task') || shapeId === 'bpmn.subprocess' || shapeId === 'bpmn.call_activity') {
    return { kind: 'svg-rect', ix: 3 / 140, iy: 3 / 80 };
  }
  if (shapeId === 'erd.entity' || shapeId === 'erd.weak_entity' || shapeId === 'erd.associative_entity') {
    return { kind: 'svg-rect', ix: 3 / 120, iy: 3 / 60 };
  }
  if (
    shapeId === 'c4.system' ||
    shapeId === 'c4.external_system' ||
    shapeId === 'c4.container' ||
    shapeId === 'c4.component'
  ) {
    return { kind: 'svg-rect', ix: 3 / 120, iy: 3 / 74 };
  }
  if (shapeId === 'uml.action' || shapeId === 'uml.state_invariant') {
    return { kind: 'svg-rect', ix: 3 / 120, iy: 3 / 60 };
  }
  if (shapeId === 'ui.checkbox') {
    return { kind: 'svg-rect', ix: 5 / 40, iy: 5 / 40 };
  }
  if (shapeId === 'sysml.flow_port') {
    return { kind: 'svg-rect', ix: 8 / 60, iy: 8 / 60 };
  }
  if (shapeId === 'flowchart.direct_storage' || shapeId === 'erd.data_store') {
    return { kind: 'svg-rect', ix: 9 / 120, iy: 4 / 70 };
  }
  if (shapeId === 'eip.channel') {
    return { kind: 'svg-rect', ix: 8 / 140, iy: 6 / 54 };
  }

  // Generic fallbacks AFTER every explicit shapeId check
  if (
    def?.excalidrawHint === 'ellipse' ||
    shapeId.includes('circle') ||
    shapeId.includes('ellipse') ||
    shapeId.startsWith('erd.attr')
  ) {
    return { kind: 'ellipse', rx: 0.45, ry: 0.45 };
  }
  if (
    def?.excalidrawHint === 'diamond' ||
    shapeId.includes('decision') ||
    shapeId.includes('relationship')
  ) {
    return { kind: 'diamond', ix: 0.03, iy: 0.03 };
  }

  return { kind: 'svg-rect', ix: 0.02, iy: 0.02 };
}

function projectCardinalOntoProfile(
  side: NormalizedPort['side'],
  profile: ShapeBoundaryProfile,
): { x: number; y: number } {
  switch (profile.kind) {
    case 'cylinder': {
      if (side === 'top') return { x: 0.5, y: profile.topCy - profile.ry };
      if (side === 'bottom') return { x: 0.5, y: profile.botCy + profile.ry };
      if (side === 'left') return { x: 0.5 - profile.rx, y: 0.5 };
      return { x: 0.5 + profile.rx, y: 0.5 };
    }
    case 'ellipse': {
      const cx = profile.cx ?? 0.5;
      const cy = profile.cy ?? 0.5;
      if (side === 'top') return { x: cx, y: cy - profile.ry };
      if (side === 'bottom') return { x: cx, y: cy + profile.ry };
      if (side === 'left') return { x: cx - profile.rx, y: cy };
      return { x: cx + profile.rx, y: cy };
    }
    case 'diamond': {
      if (side === 'top') return { x: 0.5, y: profile.iy };
      if (side === 'bottom') return { x: 0.5, y: 1 - profile.iy };
      if (side === 'left') return { x: profile.ix, y: 0.5 };
      return { x: 1 - profile.ix, y: 0.5 };
    }
    case 'triangle': {
      if (profile.apex[1] > profile.bottomLeft[1]) {
        // Inverted triangle
        if (side === 'bottom') return { x: profile.apex[0], y: profile.apex[1] };
        if (side === 'top') return { x: (profile.bottomLeft[0] + profile.bottomRight[0]) / 2, y: profile.bottomLeft[1] };
      } else {
        if (side === 'top') return { x: profile.apex[0], y: profile.apex[1] };
        if (side === 'bottom') return { x: (profile.bottomLeft[0] + profile.bottomRight[0]) / 2, y: profile.bottomLeft[1] };
      }
      if (side === 'left') {
        const m = lerpPt(profile.apex, profile.bottomLeft, 0.5);
        return { x: m[0], y: m[1] };
      }
      const m = lerpPt(profile.apex, profile.bottomRight, 0.5);
      return { x: m[0], y: m[1] };
    }
    case 'polygon': {
      const verts = profile.vertices;
      const targetX = side === 'left' ? 0 : side === 'right' ? 1 : 0.5;
      const targetY = side === 'top' ? 0 : side === 'bottom' ? 1 : 0.5;
      let best: [number, number] = verts[0];
      let bestDist = Infinity;
      for (let i = 0; i < verts.length; i++) {
        const a = verts[i];
        const b = verts[(i + 1) % verts.length];
        for (const t of [0, 0.25, 0.5, 0.75, 1]) {
          const p = lerpPt(a, b, t);
          const d =
            side === 'top' || side === 'bottom'
              ? Math.abs(p[0] - 0.5) * 0.4 + Math.abs(p[1] - targetY)
              : Math.abs(p[1] - 0.5) * 0.4 + Math.abs(p[0] - targetX);
          if (d < bestDist) {
            bestDist = d;
            best = p;
          }
        }
      }
      return { x: best[0], y: best[1] };
    }
    case 'parallelogram': {
      if (side === 'top') {
        return { x: (profile.topLeftX + profile.topRightX) / 2, y: profile.iy };
      }
      if (side === 'bottom') {
        return { x: (profile.bottomLeftX + profile.bottomRightX) / 2, y: 1 - profile.iy };
      }
      if (side === 'left') {
        return { x: (profile.topLeftX + profile.bottomLeftX) / 2, y: 0.5 };
      }
      return { x: (profile.topRightX + profile.bottomRightX) / 2, y: 0.5 };
    }
    case 'lifeline': {
      const headMidY = (profile.headTopY + profile.headBotY) / 2;
      if (side === 'top') return { x: 0.5, y: profile.headTopY };
      if (side === 'bottom') return { x: 0.5, y: profile.shaftBotY };
      if (side === 'left') return { x: profile.headLeftX, y: headMidY };
      return { x: profile.headRightX, y: headMidY };
    }
    case 'pill':
    case 'card-rect':
    case 'svg-rect': {
      if (side === 'top') return { x: 0.5, y: profile.iy };
      if (side === 'bottom') return { x: 0.5, y: 1 - profile.iy };
      if (side === 'left') return { x: profile.ix, y: 0.5 };
      return { x: 1 - profile.ix, y: 0.5 };
    }
  }
}

function buildPerimeterForProfile(profile: ShapeBoundaryProfile): NormalizedPort[] {
  const out: NormalizedPort[] = [];

  if (profile.kind === 'cylinder') {
    const topAngles = [-160, -125, -55, -20];
    topAngles.forEach((deg, idx) => {
      const [x, y] = circleEdgeAtDeg(0.5, profile.topCy, profile.rx, profile.ry, deg);
      out.push({ id: `top-s${idx + 1}`, x, y, side: 'top' });
    });

    const botAngles = [160, 125, 55, 20];
    botAngles.forEach((deg, idx) => {
      const [x, y] = circleEdgeAtDeg(0.5, profile.botCy, profile.rx, profile.ry, deg);
      out.push({ id: `bottom-s${idx + 1}`, x, y, side: 'bottom' });
    });

    const ys = [profile.topCy, 0.34, 0.66, profile.botCy];
    ys.forEach((y, idx) => {
      out.push({ id: `left-s${idx + 1}`, x: 0.5 - profile.rx, y, side: 'left' });
      out.push({ id: `right-s${idx + 1}`, x: 0.5 + profile.rx, y, side: 'right' });
    });
    return out;
  }

  if (profile.kind === 'ellipse') {
    const cx = profile.cx ?? 0.5;
    const cy = profile.cy ?? 0.5;
    const groups: Array<[NormalizedPort['side'], number[]]> = [
      ['top', [-128, -108, -72, -52]],
      ['right', [-38, -18, 18, 38]],
      ['bottom', [128, 108, 72, 52]],
      ['left', [-142, -162, 162, 142]],
    ];
    for (const [side, degs] of groups) {
      degs.forEach((deg, idx) => {
        const [x, y] = circleEdgeAtDeg(cx, cy, profile.rx, profile.ry, deg);
        out.push({ id: `${side}-s${idx + 1}`, x, y, side });
      });
    }
    return out;
  }

  if (profile.kind === 'diamond') {
    const T: [number, number] = [0.5, profile.iy];
    const R: [number, number] = [1 - profile.ix, 0.5];
    const B: [number, number] = [0.5, 1 - profile.iy];
    const L: [number, number] = [profile.ix, 0.5];

    const groups: Array<[NormalizedPort['side'], Array<[number, number]>]> = [
      ['top', [lerpPt(L, T, 0.4), lerpPt(L, T, 0.72), lerpPt(T, R, 0.28), lerpPt(T, R, 0.6)]],
      ['right', [lerpPt(T, R, 0.4), lerpPt(T, R, 0.72), lerpPt(R, B, 0.28), lerpPt(R, B, 0.6)]],
      ['bottom', [lerpPt(L, B, 0.4), lerpPt(L, B, 0.72), lerpPt(B, R, 0.28), lerpPt(B, R, 0.6)]],
      ['left', [lerpPt(L, T, 0.6), lerpPt(L, T, 0.28), lerpPt(L, B, 0.28), lerpPt(L, B, 0.6)]],
    ];
    for (const [side, pts] of groups) {
      pts.forEach(([x, y], idx) => {
        out.push({ id: `${side}-s${idx + 1}`, x, y, side });
      });
    }
    return out;
  }

  if (profile.kind === 'triangle') {
    const { apex: T, bottomRight: BR, bottomLeft: BL } = profile;
    const leftPts = [lerpPt(T, BL, 0.25), lerpPt(T, BL, 0.72)];
    const rightPts = [lerpPt(T, BR, 0.25), lerpPt(T, BR, 0.72)];
    const flatSide: NormalizedPort['side'] = T[1] > BL[1] ? 'top' : 'bottom';
    const flatPts = [lerpPt(BL, BR, 0.2), lerpPt(BL, BR, 0.35), lerpPt(BL, BR, 0.65), lerpPt(BL, BR, 0.8)];

    leftPts.forEach(([x, y], idx) => out.push({ id: `left-s${idx + 1}`, x, y, side: 'left' }));
    rightPts.forEach(([x, y], idx) => out.push({ id: `right-s${idx + 1}`, x, y, side: 'right' }));
    flatPts.forEach(([x, y], idx) => out.push({ id: `${flatSide}-s${idx + 1}`, x, y, side: flatSide }));
    return out;
  }

  if (profile.kind === 'polygon') {
    const verts = profile.vertices;
    if (verts.length === 6 && Math.abs(verts[0][1] - verts[1][1]) < 0.02) {
      [lerpPt(verts[0], verts[1], 0.25), lerpPt(verts[0], verts[1], 0.75)].forEach(([x, y], i) =>
        out.push({ id: `top-s${i + 1}`, x, y, side: 'top' }),
      );
      [lerpPt(verts[3], verts[4], 0.25), lerpPt(verts[3], verts[4], 0.75)].forEach(([x, y], i) =>
        out.push({ id: `bottom-s${i + 1}`, x, y, side: 'bottom' }),
      );
      [lerpPt(verts[1], verts[2], 0.5), lerpPt(verts[2], verts[3], 0.5)].forEach(([x, y], i) =>
        out.push({ id: `right-s${i + 1}`, x, y, side: 'right' }),
      );
      [lerpPt(verts[5], verts[0], 0.5), lerpPt(verts[4], verts[5], 0.5)].forEach(([x, y], i) =>
        out.push({ id: `left-s${i + 1}`, x, y, side: 'left' }),
      );
      return out;
    }
    for (let i = 0; i < verts.length; i++) {
      const m = lerpPt(verts[i], verts[(i + 1) % verts.length], 0.5);
      const side: NormalizedPort['side'] =
        m[1] < 0.25 ? 'top' : m[1] > 0.75 ? 'bottom' : m[0] < 0.5 ? 'left' : 'right';
      out.push({ id: `${side}-s${i + 1}`, x: m[0], y: m[1], side });
    }
    return out;
  }

  if (profile.kind === 'parallelogram') {
    const steps = [0.22, 0.38, 0.62, 0.78];
    const TL: [number, number] = [profile.topLeftX, profile.iy];
    const TR: [number, number] = [profile.topRightX, profile.iy];
    const BR: [number, number] = [profile.bottomRightX, 1 - profile.iy];
    const BL: [number, number] = [profile.bottomLeftX, 1 - profile.iy];
    steps.forEach((t, idx) => {
      const tp = lerpPt(TL, TR, t);
      const bp = lerpPt(BL, BR, t);
      out.push({ id: `top-s${idx + 1}`, x: tp[0], y: tp[1], side: 'top' });
      out.push({ id: `bottom-s${idx + 1}`, x: bp[0], y: bp[1], side: 'bottom' });
    });
    [0.25, 0.75].forEach((t, idx) => {
      const lp = lerpPt(TL, BL, t);
      const rp = lerpPt(TR, BR, t);
      out.push({ id: `left-s${idx + 1}`, x: lp[0], y: lp[1], side: 'left' });
      out.push({ id: `right-s${idx + 1}`, x: rp[0], y: rp[1], side: 'right' });
    });
    return out;
  }

  if (profile.kind === 'pill') {
    const ry = 0.5 - profile.iy;
    const leftCx = profile.ix + profile.rx;
    const rightCx = 1 - profile.ix - profile.rx;
    // Flat horizontal span dots
    if (rightCx - leftCx > 0.08) {
      for (let i = 0; i < 4; i++) {
        const frac = (i + 1) / 5;
        const x = leftCx + (rightCx - leftCx) * frac;
        out.push({ id: `top-s${i + 1}`, x, y: profile.iy, side: 'top' });
        out.push({ id: `bottom-s${i + 1}`, x, y: 1 - profile.iy, side: 'bottom' });
      }
    }
    // Left and right rounded endcap arc dots strictly on the curved contour
    [-150, -120, 120, 150].forEach((deg, idx) => {
      const [x, y] = circleEdgeAtDeg(leftCx, 0.5, profile.rx, ry, deg);
      out.push({ id: `left-s${idx + 1}`, x, y, side: 'left' });
    });
    [-30, -60, 60, 30].forEach((deg, idx) => {
      const [x, y] = circleEdgeAtDeg(rightCx, 0.5, profile.rx, ry, deg);
      out.push({ id: `right-s${idx + 1}`, x, y, side: 'right' });
    });
    return out;
  }

  if (profile.kind === 'lifeline') {
    const spanX = profile.headRightX - profile.headLeftX;
    out.push({ id: 'top-s1', x: profile.headLeftX + spanX * 0.28, y: profile.headTopY, side: 'top' });
    out.push({ id: 'top-s2', x: profile.headLeftX + spanX * 0.72, y: profile.headTopY, side: 'top' });
    out.push({ id: 'bottom-s1', x: profile.headLeftX + spanX * 0.25, y: profile.headBotY, side: 'bottom' });
    out.push({ id: 'bottom-s2', x: profile.headLeftX + spanX * 0.75, y: profile.headBotY, side: 'bottom' });
    const shaftSteps = [0.22, 0.4, 0.58, 0.76, 0.9];
    shaftSteps.forEach((t, idx) => {
      const sy = profile.headBotY + (profile.shaftBotY - profile.headBotY) * t;
      out.push({ id: `left-s${idx + 1}`, x: 0.5, y: sy, side: 'left' });
      out.push({ id: `right-s${idx + 1}`, x: 0.5, y: sy, side: 'right' });
    });
    return out;
  }

  // Rectangles (card-rect / svg-rect)
  const { ix, iy } = profile;
  const xSpan = 1 - ix * 2;
  const ySpan = 1 - iy * 2;
  const steps = [0.2, 0.35, 0.65, 0.8];
  steps.forEach((t, idx) => {
    const tx = ix + t * xSpan;
    const ty = iy + t * ySpan;
    out.push({ id: `top-s${idx + 1}`, x: tx, y: iy, side: 'top' });
    out.push({ id: `bottom-s${idx + 1}`, x: tx, y: 1 - iy, side: 'bottom' });
    out.push({ id: `left-s${idx + 1}`, x: ix, y: ty, side: 'left' });
    out.push({ id: `right-s${idx + 1}`, x: 1 - ix, y: ty, side: 'right' });
  });
  return out;
}

const DEFAULT_MAIN_PORTS: NormalizedPort[] = [
  { id: 'n', x: 0.5, y: 0, side: 'top' },
  { id: 'e', x: 1, y: 0.5, side: 'right' },
  { id: 's', x: 0.5, y: 1, side: 'bottom' },
  { id: 'w', x: 0, y: 0.5, side: 'left' },
];

function isStandardCardinalPort(port: NormalizedPort): boolean {
  return (
    (port.side === 'top' && Math.abs(port.x - 0.5) < 0.08 && port.y <= 0.08) ||
    (port.side === 'bottom' && Math.abs(port.x - 0.5) < 0.08 && port.y >= 0.92) ||
    (port.side === 'left' && Math.abs(port.y - 0.5) < 0.08 && port.x <= 0.08) ||
    (port.side === 'right' && Math.abs(port.y - 0.5) < 0.08 && port.x >= 0.92)
  );
}

/**
 * Compute both main cardinal ports (`n`, `e`, `s`, `w`) and perimeter attachment
 * ports strictly on the drawn contour of the given shape, including `xMidYMid meet`
 * viewport correction, measured SVG outer hulls, and node rotation/flip transforms.
 */
export function buildShapeContourPorts(
  shapeId: string,
  def?: DiagramShapeDefinition,
  options?: ShapeContourOptions,
): ShapeContourPortSet {
  const profile = resolveShapeBoundary(shapeId, def);
  const rawPorts = def?.ports?.length ? def.ports : DEFAULT_MAIN_PORTS;
  const nodeW = options?.width;
  const nodeH = options?.height;
  const hasSize = Boolean(nodeW && nodeH && nodeW > 0 && nodeH > 0);
  const contourKey = options?.contourKey ?? shapeId;
  const measured = shouldUseMeasuredSvgContour(shapeId, def)
    ? getCachedSvgContour(contourKey)
    : undefined;

  let mainPorts: NormalizedPort[];
  let perimeterCandidates: NormalizedPort[];

  if (measured) {
    const hasCustomDefPorts =
      Boolean(def?.ports?.length) &&
      (def!.ports.length !== 4 || def!.ports.some((p) => !isStandardCardinalPort(p)));

    if (hasCustomDefPorts) {
      mainPorts = rawPorts.map((p) => ({ ...p }));
    } else {
      mainPorts = measured.mainPorts.map((p) => ({ ...p }));
    }
    perimeterCandidates = measured.perimeterPorts.map((p) => ({ ...p }));
  } else {
    mainPorts = rawPorts.map((port) => {
      if (isStandardCardinalPort(port)) {
        const projected = projectCardinalOntoProfile(port.side, profile);
        return {
          ...port,
          x: clamp01(projected.x),
          y: clamp01(projected.y),
        };
      }
      if (profile.kind === 'svg-rect') {
        return {
          ...port,
          x: clamp01(profile.ix + port.x * (1 - 2 * profile.ix)),
          y: clamp01(profile.iy + port.y * (1 - 2 * profile.iy)),
        };
      }
      return port;
    });
    perimeterCandidates = buildPerimeterForProfile(profile);
  }

  // Apply `preserveAspectRatio="xMidYMid meet"` viewport mapping ONLY when aspectLocked is true
  // (unlocked SVGs render with `preserveAspectRatio="none"` and fill 0..width x 0..height directly)
  let meetVb: [number, number] | null = null;
  if (
    Boolean(options?.aspectLocked) &&
    hasSize &&
    !(def?.cardKind && CARD_KINDS.has(def.cardKind)) &&
    shapeId !== 'core.frame' &&
    shapeId !== 'core.text' &&
    shapeId !== 'core.image'
  ) {
    if (
      (def && def.renderKind !== 'parametric') ||
      shapeId === 'core.custom_svg' ||
      shapeId.startsWith('custom.')
    ) {
      const parsed = parseViewBox(options?.customViewBox ?? def?.viewBox);
      if (parsed) meetVb = [parsed[2], parsed[3]];
    } else if (PARAMETRIC_MEET_VIEWBOX[shapeId]) {
      meetVb = PARAMETRIC_MEET_VIEWBOX[shapeId];
    }
  }

  if (meetVb && hasSize && nodeW && nodeH) {
    mainPorts = mainPorts.map((p) => {
      const m = mapMeetViewport(p, meetVb![0], meetVb![1], nodeW, nodeH);
      return { ...p, x: m.x, y: m.y };
    });
    perimeterCandidates = perimeterCandidates.map((p) => {
      const m = mapMeetViewport(p, meetVb![0], meetVb![1], nodeW, nodeH);
      return { ...p, x: m.x, y: m.y };
    });
  }

  // Deduplicate perimeter dots against main ports & each other using real pixel spacing
  const perimeterPorts: NormalizedPort[] = [];
  for (const c of perimeterCandidates) {
    const nearMain = mainPorts.some((mp) =>
      hasSize && nodeW && nodeH
        ? Math.hypot((c.x - mp.x) * nodeW, (c.y - mp.y) * nodeH) < 11
        : Math.hypot(c.x - mp.x, c.y - mp.y) < 0.06,
    );
    if (nearMain) continue;
    const nearPrev = perimeterPorts.some((ep) =>
      hasSize && nodeW && nodeH
        ? Math.hypot((c.x - ep.x) * nodeW, (c.y - ep.y) * nodeH) < 10
        : Math.hypot(c.x - ep.x, c.y - ep.y) < 0.055,
    );
    if (!nearPrev) {
      perimeterPorts.push(c);
    }
  }

  const rotationDeg = options?.rotation ?? 0;
  const flipH = Boolean(options?.flipH);
  const flipV = Boolean(options?.flipV);

  if ((rotationDeg !== 0 || flipH || flipV) && hasSize && nodeW && nodeH) {
    mainPorts = mainPorts.map((p) =>
      transformPortForNode(p, nodeW, nodeH, rotationDeg, flipH, flipV),
    );
    perimeterPorts.forEach((p, idx) => {
      perimeterPorts[idx] = transformPortForNode(p, nodeW, nodeH, rotationDeg, flipH, flipV);
    });
  } else if (flipH || flipV) {
    const wFallback = nodeW || 100;
    const hFallback = nodeH || 100;
    mainPorts = mainPorts.map((p) =>
      transformPortForNode(p, wFallback, hFallback, 0, flipH, flipV),
    );
    perimeterPorts.forEach((p, idx) => {
      perimeterPorts[idx] = transformPortForNode(p, wFallback, hFallback, 0, flipH, flipV);
    });
  }

  const boundaryKey = JSON.stringify({
    profile,
    m: Boolean(measured),
    vb: meetVb,
    w: (meetVb || rotationDeg !== 0) && nodeW ? Math.round(nodeW) : undefined,
    h: (meetVb || rotationDeg !== 0) && nodeH ? Math.round(nodeH) : undefined,
    rot: rotationDeg,
    fh: flipH,
    fv: flipV,
  });

  return { profile, boundaryKey, mainPorts, perimeterPorts };
}

/**
 * Compute world-space `(x, y)` coordinates for all contour attachment ports
 * of a placed node, used for magnetic snapping & binding of standalone arrows/lines.
 */
export function getAbsoluteShapeContourPoints(
  node: {
    shapeId: string;
    x: number;
    y: number;
    width: number;
    height: number;
    rotation?: number;
    flipH?: boolean;
    flipV?: boolean;
    aspectLocked?: boolean;
    customViewBox?: string;
    contourKey?: string;
  },
  def?: DiagramShapeDefinition,
): Array<{ id: string; side: NormalizedPort['side']; x: number; y: number }> {
  const { mainPorts, perimeterPorts } = buildShapeContourPorts(node.shapeId, def, {
    width: node.width,
    height: node.height,
    rotation: node.rotation,
    flipH: node.flipH,
    flipV: node.flipV,
    aspectLocked: node.aspectLocked,
    customViewBox: node.customViewBox,
    contourKey: node.contourKey,
  });
  const all = [
    ...mainPorts.map((p, idx) => ({ id: `${p.id}-${idx}`, side: p.side, x: p.x, y: p.y })),
    ...perimeterPorts,
  ];
  return all.map((p) => ({
    id: p.id,
    side: p.side,
    x: node.x + p.x * node.width,
    y: node.y + p.y * node.height,
  }));
}
