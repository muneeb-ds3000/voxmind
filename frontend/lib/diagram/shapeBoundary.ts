import type { DiagramShapeDefinition, NormalizedPort } from '@/lib/diagram/types';

export type ShapeContourKind =
  | 'cylinder'
  | 'ellipse'
  | 'diamond'
  | 'triangle'
  | 'polygon'
  | 'parallelogram'
  | 'pill'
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
  | RectBoundaryProfile;

export interface ShapeContourPortSet {
  profile: ShapeBoundaryProfile;
  boundaryKey: string;
  mainPorts: NormalizedPort[];
  perimeterPorts: NormalizedPort[];
}

const CARD_KINDS = new Set([
  'er-table',
  'compartment',
  'boundary',
  'swimlane',
  'fragment',
  'dfd-gs',
  'frame',
  'text',
  'image',
]);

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
 * Derive exact normalized `[0..1]` boundary contour profile matching the drawn
 * SVG geometry in `ParametricShapeSvg` / `ParametricBasicSvg` / `ParametricTechSvg`
 * or flush HTML borders for card shapes.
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

  // Cylinders
  if (shapeId === 'db.cylinder' || shapeId === 'erd.database' || shapeId === 'bpmn.data_store') {
    return { kind: 'cylinder', rx: 0.46, ry: 0.09, topCy: 0.16, botCy: 0.84 };
  }
  if (shapeId === 'c4.database') {
    return { kind: 'cylinder', rx: 0.44, ry: 0.10, topCy: 0.18, botCy: 0.82 };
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
  if (shapeId === 'uml.shallow_history' || shapeId === 'uml.deep_history' || shapeId === 'uml.activity_final') {
    return { kind: 'ellipse', rx: 32 / 80, ry: 32 / 80 };
  }
  if (shapeId === 'uml.flow_final' || shapeId === 'uml.exit_point' || shapeId === 'uml.initial_node') {
    return { kind: 'ellipse', rx: 30 / 80, ry: 30 / 80 };
  }
  if (
    def?.excalidrawHint === 'ellipse' ||
    shapeId.includes('circle') ||
    shapeId.includes('ellipse') ||
    shapeId.startsWith('erd.attr')
  ) {
    return { kind: 'ellipse', rx: 0.45, ry: 0.45 };
  }

  // Diamonds
  if (shapeId === 'flowchart.decision') {
    return { kind: 'diamond', ix: 0.03, iy: 0.03 };
  }
  if (shapeId === 'erd.relationship' || shapeId === 'erd.identifying_relationship') {
    return { kind: 'diamond', ix: 0.03, iy: 3 / 80 };
  }
  if (shapeId.startsWith('bpmn.gateway') || shapeId === 'uml.decision_merge') {
    return { kind: 'diamond', ix: 0.04, iy: 0.04 };
  }
  if (
    def?.excalidrawHint === 'diamond' ||
    shapeId.includes('decision') ||
    shapeId.includes('relationship')
  ) {
    return { kind: 'diamond', ix: 0.03, iy: 0.03 };
  }

  // Triangles, Hexagons, Pentagons, Parallelogram, Pill
  if (shapeId === 'basic.triangle') {
    return {
      kind: 'triangle',
      apex: [0.5, 4 / 90],
      bottomRight: [0.96, 86 / 90],
      bottomLeft: [0.04, 86 / 90],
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
  if (shapeId === 'flowchart.io') {
    return {
      kind: 'parallelogram',
      topLeftX: 18 / 120,
      topRightX: 118 / 120,
      bottomRightX: 102 / 120,
      bottomLeftX: 2 / 120,
      iy: 2 / 60,
    };
  }
  if (shapeId === 'flowchart.terminator') {
    return {
      kind: 'pill',
      ix: 2 / 120,
      iy: 2 / 50,
      rx: 23 / 120,
    };
  }

  // External / custom SVGs generally fill their viewBox cleanly unless inset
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
  if (shapeId === 'erd.entity') {
    return { kind: 'svg-rect', ix: 3 / 120, iy: 3 / 60 };
  }
  if (shapeId === 'c4.system' || shapeId === 'c4.external_system' || shapeId === 'c4.container' || shapeId === 'c4.component') {
    return { kind: 'svg-rect', ix: 3 / 120, iy: 3 / 74 };
  }
  if (shapeId === 'uml.action' || shapeId === 'uml.state_invariant') {
    return { kind: 'svg-rect', ix: 3 / 120, iy: 3 / 60 };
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
      if (side === 'top') return { x: 0.5, y: 0.5 - profile.ry };
      if (side === 'bottom') return { x: 0.5, y: 0.5 + profile.ry };
      if (side === 'left') return { x: 0.5 - profile.rx, y: 0.5 };
      return { x: 0.5 + profile.rx, y: 0.5 };
    }
    case 'diamond': {
      if (side === 'top') return { x: 0.5, y: profile.iy };
      if (side === 'bottom') return { x: 0.5, y: 1 - profile.iy };
      if (side === 'left') return { x: profile.ix, y: 0.5 };
      return { x: 1 - profile.ix, y: 0.5 };
    }
    case 'triangle': {
      if (side === 'top') return { x: profile.apex[0], y: profile.apex[1] };
      if (side === 'bottom') return { x: 0.5, y: profile.bottomLeft[1] };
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
    const groups: Array<[NormalizedPort['side'], number[]]> = [
      ['top', [-128, -108, -72, -52]],
      ['right', [-38, -18, 18, 38]],
      ['bottom', [128, 108, 72, 52]],
      ['left', [-142, -162, 162, 142]],
    ];
    for (const [side, degs] of groups) {
      degs.forEach((deg, idx) => {
        const [x, y] = circleEdgeAtDeg(0.5, 0.5, profile.rx, profile.ry, deg);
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
    const botPts = [lerpPt(BL, BR, 0.2), lerpPt(BL, BR, 0.35), lerpPt(BL, BR, 0.65), lerpPt(BL, BR, 0.8)];

    leftPts.forEach(([x, y], idx) => out.push({ id: `left-s${idx + 1}`, x, y, side: 'left' }));
    rightPts.forEach(([x, y], idx) => out.push({ id: `right-s${idx + 1}`, x, y, side: 'right' }));
    botPts.forEach(([x, y], idx) => out.push({ id: `bottom-s${idx + 1}`, x, y, side: 'bottom' }));
    return out;
  }

  if (profile.kind === 'polygon') {
    const verts = profile.vertices;
    if (verts.length === 6) {
      // Hexagon: top flat (0->1), right-top (1->2), right-bot (2->3), bot flat (3->4), left-bot (4->5), left-top (5->0)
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
    // 5-vertex pentagon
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
    const steps = [0.24, 0.38, 0.62, 0.76];
    steps.forEach((t, idx) => {
      out.push({ id: `top-s${idx + 1}`, x: t, y: profile.iy, side: 'top' });
      out.push({ id: `bottom-s${idx + 1}`, x: t, y: 1 - profile.iy, side: 'bottom' });
    });
    const ry = 0.5 - profile.iy;
    const leftCx = profile.ix + profile.rx;
    const rightCx = 1 - profile.ix - profile.rx;
    [-145, 145].forEach((deg, idx) => {
      const [x, y] = circleEdgeAtDeg(leftCx, 0.5, profile.rx, ry, deg);
      out.push({ id: `left-s${idx + 1}`, x, y, side: 'left' });
    });
    [-35, 35].forEach((deg, idx) => {
      const [x, y] = circleEdgeAtDeg(rightCx, 0.5, profile.rx, ry, deg);
      out.push({ id: `right-s${idx + 1}`, x, y, side: 'right' });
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

/**
 * Compute both main cardinal ports (`n`, `e`, `s`, `w`) and perimeter attachment
 * ports strictly on the drawn contour of the given shape.
 */
export function buildShapeContourPorts(
  shapeId: string,
  def?: DiagramShapeDefinition,
): ShapeContourPortSet {
  const profile = resolveShapeBoundary(shapeId, def);
  const rawPorts = def?.ports?.length ? def.ports : DEFAULT_MAIN_PORTS;

  const mainPorts: NormalizedPort[] = rawPorts.map((port) => {
    const isStandardCardinal =
      (port.side === 'top' && Math.abs(port.x - 0.5) < 0.08 && port.y <= 0.08) ||
      (port.side === 'bottom' && Math.abs(port.x - 0.5) < 0.08 && port.y >= 0.92) ||
      (port.side === 'left' && Math.abs(port.y - 0.5) < 0.08 && port.x <= 0.08) ||
      (port.side === 'right' && Math.abs(port.y - 0.5) < 0.08 && port.x >= 0.92);

    if (isStandardCardinal) {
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

  const perimeterCandidates = buildPerimeterForProfile(profile);
  const perimeterPorts = perimeterCandidates.filter(
    (c) => !mainPorts.some((mp) => Math.hypot(c.x - mp.x, c.y - mp.y) < 0.06),
  );

  const boundaryKey = JSON.stringify(profile);
  return { profile, boundaryKey, mainPorts, perimeterPorts };
}

/**
 * Compute world-space `(x, y)` coordinates for all contour attachment ports
 * of a placed node, used for magnetic snapping of standalone arrows/lines.
 */
export function getAbsoluteShapeContourPoints(
  node: {
    shapeId: string;
    x: number;
    y: number;
    width: number;
    height: number;
  },
  def?: DiagramShapeDefinition,
): Array<{ id: string; side: NormalizedPort['side']; x: number; y: number }> {
  const { mainPorts, perimeterPorts } = buildShapeContourPorts(node.shapeId, def);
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
