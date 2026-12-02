/**
 * Pure TypeScript multi-stroke $P Point-Cloud Recognizer (100% offline, <3 ms).
 * Matches arbitrary hand-drawn multi-stroke sketches against ~55 canonical SVG
 * templates + dynamically sampled user custom shapes.
 */

export interface CloudPoint {
  x: number;
  y: number;
  id?: number; // stroke index for SVG sampling / resampling
}

export type CloudStroke = CloudPoint[];

export interface PointCloudMatch {
  shapeId: string;
  score: number; // 0..1 similarity
  reason: string;
  closed: boolean;
}

interface NormalizedTemplate {
  shapeId: string;
  reason: string;
  closed: boolean;
  aspect: number;
  points: CloudPoint[];
}

const CLOUD_N = 40;

function pDist(a: CloudPoint, b: CloudPoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function strokeLen(pts: CloudPoint[]): number {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += pDist(pts[i - 1], pts[i]);
  return d;
}

/** Resample multi-stroke sketch proportionally into exactly N points across all strokes. */
export function resampleStrokes(strokes: CloudStroke[], n = CLOUD_N): CloudPoint[] {
  const valid = strokes.filter((s) => s.length >= 1);
  if (valid.length === 0) return [];

  const lengths = valid.map((s) => Math.max(1e-3, strokeLen(s)));
  const totalLen = lengths.reduce((a, b) => a + b, 0);
  const out: CloudPoint[] = [];

  for (let sIdx = 0; sIdx < valid.length; sIdx++) {
    const src = valid[sIdx].map((p) => ({ x: p.x, y: p.y, id: sIdx }));
    const alloc =
      sIdx === valid.length - 1
        ? Math.max(2, n - out.length)
        : Math.max(2, Math.round((lengths[sIdx] / totalLen) * n));

    if (src.length === 1) {
      for (let k = 0; k < alloc; k++) out.push({ ...src[0] });
      continue;
    }

    const step = lengths[sIdx] / Math.max(1, alloc - 1);
    let D = 0;
    const pts = [...src];
    const local: CloudPoint[] = [pts[0]];

    let i = 1;
    while (i < pts.length && local.length < alloc) {
      const d = pDist(pts[i - 1], pts[i]);
      if (d < 1e-6) {
        i++;
        continue;
      }
      if (D + d >= step) {
        const t = (step - D) / d;
        const q = {
          x: pts[i - 1].x + t * (pts[i].x - pts[i - 1].x),
          y: pts[i - 1].y + t * (pts[i].y - pts[i - 1].y),
          id: sIdx,
        };
        local.push(q);
        pts.splice(i, 0, q);
        D = 0;
        i++;
      } else {
        D += d;
        i++;
      }
    }
    while (local.length < alloc) {
      local.push({ ...pts[pts.length - 1], id: sIdx });
    }
    for (const p of local.slice(0, alloc)) out.push(p);
  }

  return out.slice(0, n);
}

function normalizeCloud(pts: CloudPoint[]): { points: CloudPoint[]; aspect: number } {
  if (pts.length === 0) return { points: [], aspect: 1 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let cx = 0;
  let cy = 0;

  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    cx += p.x;
    cy += p.y;
  }
  cx /= pts.length;
  cy /= pts.length;

  const w = Math.max(4, maxX - minX);
  const h = Math.max(4, maxY - minY);
  const scale = Math.max(w, h, 1);

  return {
    aspect: w / h,
    points: pts.map((p) => ({
      x: (p.x - cx) / scale,
      y: (p.y - cy) / scale,
      id: p.id,
    })),
  };
}

function cloudDistance(pts1: CloudPoint[], pts2: CloudPoint[], start: number): number {
  const n = Math.min(pts1.length, pts2.length);
  if (n === 0) return Infinity;
  const matched = new Uint8Array(n);
  let sum = 0;
  let i = start;

  do {
    let minD = Infinity;
    let bestJ = 0;
    for (let j = 0; j < n; j++) {
      if (matched[j]) continue;
      const d = pDist(pts1[i], pts2[j]);
      if (d < minD) {
        minD = d;
        bestJ = j;
      }
    }
    matched[bestJ] = 1;
    const weight = 1 - ((i - start + n) % n) / n;
    sum += weight * minD;
    i = (i + 1) % n;
  } while (i !== start);

  return sum;
}

function greedyCloudMatch(pts1: CloudPoint[], pts2: CloudPoint[]): number {
  const n = Math.min(pts1.length, pts2.length);
  if (n === 0) return Infinity;
  const step = Math.max(2, Math.floor(Math.sqrt(n)));
  let best = Infinity;
  for (let i = 0; i < n; i += step) {
    const d1 = cloudDistance(pts1, pts2, i);
    const d2 = cloudDistance(pts2, pts1, i);
    best = Math.min(best, d1, d2);
  }
  return best;
}

// ---------------------------------------------------------------------------
// Geometry Helpers & Canonical Multi-Stroke Shape Template Bank (~50+ shapes)
// ---------------------------------------------------------------------------

function poly(...pts: Array<[number, number]>): CloudStroke {
  return pts.map(([x, y]) => ({ x, y }));
}

function ellipseStroke(cx: number, cy: number, rx: number, ry: number, steps = 28): CloudStroke {
  const out: CloudStroke = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    out.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
  }
  return out;
}

function arcStroke(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  a0: number,
  a1: number,
  steps = 16,
): CloudStroke {
  const out: CloudStroke = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    out.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
  }
  return out;
}

function regularPoly(cx: number, cy: number, rx: number, ry: number, sides: number, rot = -Math.PI / 2): CloudStroke {
  const pts: CloudStroke = [];
  for (let i = 0; i <= sides; i++) {
    const a = rot + (i * Math.PI * 2) / sides;
    pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
  }
  return pts;
}

function starStroke(cx: number, cy: number, rOuter: number, rInner: number): CloudStroke {
  const pts: CloudStroke = [];
  for (let i = 0; i <= 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rad = i % 2 === 0 ? rOuter : rInner;
    pts.push({ x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad });
  }
  return pts;
}

function register(
  shapeId: string,
  reason: string,
  closed: boolean,
  strokes: CloudStroke[],
): NormalizedTemplate {
  const resampled = resampleStrokes(strokes, CLOUD_N);
  const { points, aspect } = normalizeCloud(resampled);
  return { shapeId, reason, closed, aspect, points };
}

const CANONICAL_TEMPLATES: NormalizedTemplate[] = [
  // --- Arrows (all directions + curved + bent + U-turn + cycle) ---
  register('arrow.right', 'Right Arrow sketch', false, [
    poly([10, 50], [92, 50]),
    poly([68, 28], [92, 50], [68, 72]),
  ]),
  register('arrow.right', 'Right Arrow detached tip', false, [
    poly([10, 50], [84, 50]),
    poly([68, 28], [94, 50], [68, 72]),
  ]),
  register('arrow.right', 'Continuous Right Arrow', false, [
    poly([10, 50], [92, 50], [68, 28]),
  ]),
  register('arrow.left', 'Left Arrow sketch', false, [
    poly([92, 50], [10, 50]),
    poly([34, 28], [10, 50], [34, 72]),
  ]),
  register('arrow.up', 'Up Arrow sketch', false, [
    poly([50, 92], [50, 10]),
    poly([28, 34], [50, 10], [72, 34]),
  ]),
  register('arrow.down', 'Down Arrow sketch', false, [
    poly([50, 10], [50, 92]),
    poly([28, 68], [50, 92], [72, 68]),
  ]),
  register('arrow.bidirectional', 'Double Arrow (Horizontal)', false, [
    poly([12, 50], [92, 50]),
    poly([32, 30], [12, 50], [32, 70]),
    poly([72, 30], [92, 50], [72, 70]),
  ]),
  register('arrow.bidirectional_v', 'Double Arrow (Vertical)', false, [
    poly([50, 12], [50, 92]),
    poly([30, 32], [50, 12], [70, 32]),
    poly([30, 72], [50, 92], [70, 72]),
  ]),
  register('arrow.filled_right', 'Closed Triangle Arrow', false, [
    poly([10, 50], [72, 50]),
    poly([72, 30], [96, 50], [72, 70], [72, 30]),
  ]),
  register('arrow.block_right', 'Wide Block Arrow', true, [
    poly([8, 36], [68, 36], [68, 20], [96, 50], [68, 80], [68, 64], [8, 64], [8, 36]),
  ]),
  register('arrow.curved_right', 'Curved Arrow', false, [
    [
      { x: 14, y: 74 },
      { x: 32, y: 40 },
      { x: 60, y: 26 },
      { x: 88, y: 36 },
    ],
    poly([66, 20], [88, 36], [70, 56]),
  ]),
  register('arrow.bent_right', 'Elbow / Bent Arrow', false, [
    poly([18, 82], [18, 28], [88, 28]),
    poly([68, 12], [88, 28], [68, 44]),
  ]),
  register('arrow.uturn', 'U-Turn Return Arrow', false, [
    [
      { x: 20, y: 74 },
      { x: 66, y: 74 },
      { x: 82, y: 50 },
      { x: 66, y: 24 },
      { x: 22, y: 24 },
    ],
    poly([40, 10], [22, 24], [40, 38]),
  ]),
  register('arrow.cycle', 'Cycle / Refresh Arrows', false, [
    arcStroke(50, 50, 30, 30, Math.PI * 1.05, Math.PI * 1.9, 14),
    arcStroke(50, 50, 30, 30, 0.1, Math.PI * 0.9, 14),
    poly([72, 24], [80, 42], [62, 38]),
    poly([28, 76], [20, 58], [38, 62]),
  ]),

  // --- Basic Geometry & 3D ---
  register('flowchart.process', 'Rectangle / Process box', true, [
    poly([10, 22], [90, 22], [90, 78], [10, 78], [10, 22]),
  ]),
  register('basic.circle', 'Circle', true, [ellipseStroke(50, 50, 38, 38)]),
  register('basic.ellipse', 'Ellipse / Oval', true, [ellipseStroke(50, 50, 44, 24)]),
  register('flowchart.terminator', 'Stadium / Terminator pill', true, [
    poly([28, 26], [72, 26]),
    arcStroke(72, 50, 18, 24, -Math.PI / 2, Math.PI / 2, 10),
    poly([72, 74], [28, 74]),
    arcStroke(28, 50, 18, 24, Math.PI / 2, Math.PI * 1.5, 10),
  ]),
  register('basic.triangle', 'Triangle', true, [poly([50, 12], [88, 84], [12, 84], [50, 12])]),
  register('flowchart.decision', 'Diamond', true, [
    poly([50, 12], [88, 50], [50, 88], [12, 50], [50, 12]),
  ]),
  register('basic.pentagon', 'Pentagon', true, [regularPoly(50, 50, 38, 38, 5)]),
  register('basic.hexagon', 'Hexagon / Preparation', true, [regularPoly(50, 50, 42, 30, 6, 0)]),
  register('basic.octagon', 'Octagon', true, [regularPoly(50, 50, 38, 38, 8, Math.PI / 8)]),
  register('basic.star', '5-Point Star', true, [starStroke(50, 52, 42, 17)]),
  register('basic.cube', '3D Cube', true, [
    poly([50, 10], [88, 26], [50, 42], [12, 26], [50, 10]),
    poly([12, 26], [12, 72], [50, 88], [88, 72], [88, 26]),
    poly([50, 42], [50, 88]),
  ]),
  register('basic.cross', 'Plus / Cross', true, [
    poly([36, 10], [64, 10], [64, 36], [90, 36], [90, 64], [64, 64], [64, 90], [36, 90], [36, 64], [10, 64], [10, 36], [36, 36], [36, 10]),
  ]),
  register('basic.cloud', 'Cloud', true, [
    [
      ...arcStroke(30, 58, 18, 16, Math.PI * 0.5, Math.PI * 1.4, 8),
      ...arcStroke(50, 36, 22, 18, Math.PI * 0.9, Math.PI * 2.0, 10),
      ...arcStroke(74, 56, 18, 18, -Math.PI * 0.4, Math.PI * 0.5, 8),
      { x: 30, y: 74 },
    ],
  ]),
  register('basic.callout', 'Speech Bubble Callout', true, [
    poly([10, 16], [90, 16], [90, 66], [42, 66], [24, 86], [28, 66], [10, 66], [10, 16]),
  ]),
  register('basic.folder', 'Folder', true, [
    poly([10, 18], [42, 18], [50, 28], [90, 28], [90, 80], [10, 80], [10, 18]),
  ]),
  register('basic.bracket_left', 'Left Curly Brace', false, [
    poly([70, 12], [50, 22], [50, 44], [34, 50], [50, 56], [50, 78], [70, 88]),
  ]),
  register('basic.bracket_right', 'Right Curly Brace', false, [
    poly([30, 12], [50, 22], [50, 44], [66, 50], [50, 56], [50, 78], [30, 88]),
  ]),

  // --- Flowchart / Database / ERD / DFD / UML / BPMN / UI / CS ---
  register('flowchart.io', 'Parallelogram / I/O', true, [
    poly([26, 24], [90, 24], [74, 76], [10, 76], [26, 24]),
  ]),
  register('flowchart.document', 'Wavy Document', true, [
    poly([12, 18], [88, 18], [88, 72]),
    [{ x: 88, y: 72 }, { x: 68, y: 60 }, { x: 42, y: 84 }, { x: 12, y: 72 }],
    poly([12, 72], [12, 18]),
  ]),
  register('flowchart.subprocess', 'Subroutine Box', true, [
    poly([10, 22], [90, 22], [90, 78], [10, 78], [10, 22]),
    poly([24, 22], [24, 78]),
    poly([76, 22], [76, 78]),
  ]),
  register('flowchart.delay', 'Delay (D-Shape)', true, [
    poly([14, 22], [60, 22]),
    arcStroke(60, 50, 26, 28, -Math.PI / 2, Math.PI / 2, 12),
    poly([60, 78], [14, 78], [14, 22]),
  ]),
  register('flowchart.or_junction', 'Circle with +', true, [
    ellipseStroke(50, 50, 34, 34),
    poly([50, 22], [50, 78]),
    poly([22, 50], [78, 50]),
  ]),
  register('flowchart.summing_junction', 'Circle with X', true, [
    ellipseStroke(50, 50, 34, 34),
    poly([26, 26], [74, 74]),
    poly([74, 26], [26, 74]),
  ]),
  register('db.cylinder', 'Database Cylinder', true, [
    ellipseStroke(50, 24, 32, 12),
    poly([18, 24], [18, 76]),
    arcStroke(50, 76, 32, 12, 0, Math.PI, 12),
    poly([82, 76], [82, 24]),
  ]),
  register('db.disk_storage', 'Disk Storage Cylinder', true, [
    ellipseStroke(50, 22, 32, 11),
    arcStroke(50, 36, 32, 10, 0, Math.PI, 10),
    poly([18, 22], [18, 78]),
    arcStroke(50, 78, 32, 11, 0, Math.PI, 10),
    poly([82, 78], [82, 22]),
  ]),
  register('erd.table', 'ER Table Grid', true, [
    poly([14, 16], [86, 16], [86, 84], [14, 84], [14, 16]),
    poly([14, 38], [86, 38]),
    poly([42, 38], [42, 84]),
  ]),
  register('uml.class', 'UML Class Box', true, [
    poly([14, 16], [86, 16], [86, 84], [14, 84], [14, 16]),
    poly([14, 38], [86, 38]),
    poly([14, 60], [86, 60]),
  ]),
  register('uml.actor', 'UML Stick Actor', false, [
    ellipseStroke(50, 22, 12, 12),
    poly([50, 34], [50, 66]),
    poly([28, 46], [72, 46]),
    poly([32, 90], [50, 66], [68, 90]),
  ]),
  register('uml.package', 'UML Package Folder', true, [
    poly([14, 18], [46, 18], [46, 30], [14, 30]),
    poly([14, 30], [86, 30], [86, 82], [14, 82], [14, 18]),
  ]),
  register('bpmn.intermediate', 'Concentric Double Circle', true, [
    ellipseStroke(50, 50, 38, 38),
    ellipseStroke(50, 50, 26, 26),
  ]),
  register('dfd.datastore_yd', 'Parallel Horizontal Lines (DFD)', false, [
    poly([14, 32], [86, 32]),
    poly([14, 68], [86, 68]),
  ]),
  register('ui.browser', 'Browser Window', true, [
    poly([12, 18], [88, 18], [88, 82], [12, 82], [12, 18]),
    poly([12, 34], [88, 34]),
  ]),
  register('cs.array', 'Array Cells', true, [
    poly([8, 34], [92, 34], [92, 66], [8, 66], [8, 34]),
    poly([29, 34], [29, 66]),
    poly([50, 34], [50, 66]),
    poly([71, 34], [71, 66]),
  ]),
  register('cs.stack', 'Stack Frames', false, [
    poly([22, 14], [22, 86], [78, 86], [78, 14]),
    poly([26, 42], [74, 42]),
    poly([26, 64], [74, 64]),
  ]),
];

/**
 * Dynamically extract coarse polyline strokes from an SVG body string so user
 * saved Custom Shapes can also participate in offline point-cloud matching.
 */
export function sampleSvgBodyToStrokes(svgBody: string, _viewBox: string): CloudStroke[] {
  const strokes: CloudStroke[] = [];
  for (const m of svgBody.matchAll(/<path[^>]*d="([^"]+)"/gi)) {
    const nums = m[1].match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    const pts: CloudStroke = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      pts.push({ x: nums[i], y: nums[i + 1] });
    }
    if (pts.length >= 2) strokes.push(pts);
  }
  for (const m of svgBody.matchAll(/<rect[^>]*x="([^"]+)"[^>]*y="([^"]+)"[^>]*width="([^"]+)"[^>]*height="([^"]+)"/gi)) {
    const x = Number(m[1]) || 0;
    const y = Number(m[2]) || 0;
    const w = Number(m[3]) || 0;
    const h = Number(m[4]) || 0;
    if (w > 1 && h > 1) strokes.push(poly([x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]));
  }
  for (const m of svgBody.matchAll(/<circle[^>]*cx="([^"]+)"[^>]*cy="([^"]+)"[^>]*r="([^"]+)"/gi)) {
    strokes.push(ellipseStroke(Number(m[1]) || 0, Number(m[2]) || 0, Number(m[3]) || 10, Number(m[3]) || 10));
  }
  for (const m of svgBody.matchAll(/<polygon[^>]*points="([^"]+)"/gi)) {
    const nums = m[1].match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    const pts: CloudStroke = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      pts.push({ x: nums[i], y: nums[i + 1] });
    }
    if (pts.length >= 3) {
      pts.push({ ...pts[0] });
      strokes.push(pts);
    }
  }
  return strokes;
}

/**
 * Match a hand-drawn multi-stroke sketch against the normalized template bank
 * + optional extra custom templates, returning sorted scores in [0, 1].
 */
export function matchPointCloud(
  strokes: CloudStroke[],
  options?: {
    inputClosed?: boolean;
    extraTemplates?: Array<{ shapeId: string; reason: string; strokes: CloudStroke[]; closed?: boolean }>;
  },
): PointCloudMatch[] {
  const resampled = resampleStrokes(strokes, CLOUD_N);
  if (resampled.length < 4) return [];

  const { points: normPts, aspect } = normalizeCloud(resampled);

  const templates: NormalizedTemplate[] = [...CANONICAL_TEMPLATES];
  if (options?.extraTemplates) {
    for (const ext of options.extraTemplates) {
      if (ext.strokes.length > 0) {
        templates.push(register(ext.shapeId, ext.reason, Boolean(ext.closed), ext.strokes));
      }
    }
  }

  const bestById = new Map<string, PointCloudMatch>();

  for (const tpl of templates) {
    const rawDist = greedyCloudMatch(normPts, tpl.points);
    // Normalized [-0.5, 0.5] cloud distances: <0.8 is an excellent match, >3.2 is unrelated
    let score = Math.max(0, 1 - rawDist / 4.2);

    // Penalize severe aspect-ratio mismatch (e.g., wide flat arrow vs tall shape or square)
    const aspectRatio = Math.max(aspect, tpl.aspect) / Math.max(0.15, Math.min(aspect, tpl.aspect));
    if (aspectRatio > 2.2) {
      score -= Math.min(0.28, (aspectRatio - 2.2) * 0.09);
    }

    // Gentle consistency reward/penalty between open and closed sketches
    if (options?.inputClosed !== undefined) {
      if (options.inputClosed === tpl.closed) score += 0.04;
      else if (tpl.shapeId.startsWith('arrow.') && options.inputClosed) score -= 0.14;
    }

    const clamped = Math.max(0, Math.min(0.99, score));
    const prev = bestById.get(tpl.shapeId);
    if (!prev || clamped > prev.score) {
      bestById.set(tpl.shapeId, {
        shapeId: tpl.shapeId,
        score: clamped,
        reason: tpl.reason,
        closed: tpl.closed,
      });
    }
  }

  return [...bestById.values()].sort((a, b) => b.score - a.score);
}
