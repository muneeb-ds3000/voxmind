import { CORE_SHAPE_MAP } from './coreShapes';

export interface InkPoint {
  x: number;
  y: number;
}

export type InkStroke = InkPoint[];

export interface BeautifiedSvgResult {
  svgBody: string;
  viewBox: string;
  width: number;
  height: number;
  primitiveSummary: string;
}

export interface InkShapeMatch {
  shapeId: string;
  confidence: number;
  reason: string;
}

export interface InkRecognitionResult {
  beautified: BeautifiedSvgResult;
  smoothRaw: BeautifiedSvgResult;
  matches: InkShapeMatch[];
}

interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
}

function r(n: number): number {
  return Math.round(n * 10) / 10;
}

function dist(a: InkPoint, b: InkPoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function polylineLength(pts: InkPoint[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += dist(pts[i - 1], pts[i]);
  }
  return len;
}

function computeBBox(strokes: InkStroke[]): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const stroke of strokes) {
    for (const pt of stroke) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 100, maxY: 80, width: 100, height: 80, cx: 50, cy: 40 };
  }
  const width = Math.max(12, maxX - minX);
  const height = Math.max(12, maxY - minY);
  return {
    minX,
    minY,
    maxX,
    maxY,
    width,
    height,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

function perpDistance(pt: InkPoint, a: InkPoint, b: InkPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return dist(pt, a);
  const num = Math.abs(dy * pt.x - dx * pt.y + b.x * a.y - b.y * a.x);
  return num / Math.sqrt(lenSq);
}

/** Ramer-Douglas-Peucker polyline simplification. */
export function rdpSimplify(points: InkPoint[], epsilon: number): InkPoint[] {
  if (points.length <= 2) return points;
  let maxD = 0;
  let maxIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpDistance(points[i], first, last);
    if (d > maxD) {
      maxD = d;
      maxIdx = i;
    }
  }
  if (maxD > epsilon) {
    const left = rdpSimplify(points.slice(0, maxIdx + 1), epsilon);
    const right = rdpSimplify(points.slice(maxIdx), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

/** Convert polyline points into a smooth quadratic-Bezier SVG path string. */
export function pointsToSmoothSvgPath(points: InkPoint[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    return `M ${r(points[0].x)} ${r(points[0].y)} l 0.5 0`;
  }
  if (points.length === 2) {
    return `M ${r(points[0].x)} ${r(points[0].y)} L ${r(points[1].x)} ${r(points[1].y)}`;
  }
  let d = `M ${r(points[0].x)} ${r(points[0].y)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const midX = (points[i].x + points[i + 1].x) / 2;
    const midY = (points[i].y + points[i + 1].y) / 2;
    d += ` Q ${r(points[i].x)} ${r(points[i].y)} ${r(midX)} ${r(midY)}`;
  }
  const tail = points[points.length - 1];
  d += ` L ${r(tail.x)} ${r(tail.y)}`;
  return d;
}

function snapSegmentAngle(a: InkPoint, b: InkPoint, toleranceDeg = 14): InkPoint {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 4) return b;
  const angleRad = Math.atan2(dy, dx);
  const stepRad = Math.PI / 4; // 0, 45, 90, 135, 180 deg
  const nearest = Math.round(angleRad / stepRad) * stepRad;
  const diffDeg = (Math.abs(angleRad - nearest) * 180) / Math.PI;
  if (diffDeg <= toleranceDeg) {
    return {
      x: a.x + Math.cos(nearest) * len,
      y: a.y + Math.sin(nearest) * len,
    };
  }
  return b;
}

function isClosedStroke(pts: InkPoint[], box: BBox): boolean {
  if (pts.length < 4) return false;
  const diag = Math.hypot(box.width, box.height);
  const endGap = dist(pts[0], pts[pts.length - 1]);
  return endGap <= Math.max(18, diag * 0.24);
}

function ellipseFitError(pts: InkPoint[], box: BBox): number {
  const rx = box.width / 2;
  const ry = box.height / 2;
  if (rx < 4 || ry < 4) return 1;
  let errSum = 0;
  for (const p of pts) {
    const nx = (p.x - box.cx) / rx;
    const ny = (p.y - box.cy) / ry;
    const radial = Math.hypot(nx, ny);
    errSum += Math.abs(radial - 1);
  }
  return errSum / Math.max(1, pts.length);
}

function mergeCollinearClosedVertices(verts: InkPoint[]): InkPoint[] {
  if (verts.length <= 3) return verts;
  const out: InkPoint[] = [];
  for (let i = 0; i < verts.length; i++) {
    const prev = verts[(i - 1 + verts.length) % verts.length];
    const curr = verts[i];
    const next = verts[(i + 1) % verts.length];
    const a1 = Math.atan2(curr.y - prev.y, curr.x - prev.x);
    const a2 = Math.atan2(next.y - curr.y, next.x - curr.x);
    let diff = Math.abs(a2 - a1);
    if (diff > Math.PI) diff = 2 * Math.PI - diff;
    if (diff > 0.32) {
      out.push(curr);
    }
  }
  return out.length >= 3 ? out : verts;
}

interface StrokeMetrics {
  pts: InkPoint[];
  box: BBox;
  closed: boolean;
  length: number;
  ellipseErr: number;
  isEllipse: boolean;
  isHorizontalLine: boolean;
  isVerticalLine: boolean;
  corners: InkPoint[];
  isAxisRect: boolean;
  isDiamond: boolean;
}

function analyzeStroke(raw: InkStroke): StrokeMetrics | null {
  if (raw.length < 2) return null;
  const box = computeBBox([raw]);
  const length = polylineLength(raw);
  if (length < 4 && box.width < 14 && box.height < 14) return null;
  const closed = isClosedStroke(raw, box);
  const diag = Math.hypot(box.width, box.height);
  const ellipseErr = ellipseFitError(raw, box);
  const closedLoopCandidate = closed && ellipseErr < 0.21;

  const eps = Math.max(4, diag * 0.06);
  const simplified = rdpSimplify(
    closed ? [...raw.slice(0, -1)] : raw,
    eps,
  );
  const corners = closed ? mergeCollinearClosedVertices(simplified) : simplified;

  // Check Axis-Aligned Rectangle vs Diamond on closed 4-corner quads
  let isAxisRect = false;
  let isDiamond = false;
  if (closed && corners.length >= 4 && corners.length <= 5) {
    // Compare area fill vs bbox and edge orientations
    const midEdgeVerts = corners.filter((c) => {
      const nearTopMid = Math.abs(c.x - box.cx) < box.width * 0.24 && Math.abs(c.y - box.minY) < box.height * 0.22;
      const nearBotMid = Math.abs(c.x - box.cx) < box.width * 0.24 && Math.abs(c.y - box.maxY) < box.height * 0.22;
      const nearLeftMid = Math.abs(c.y - box.cy) < box.height * 0.24 && Math.abs(c.x - box.minX) < box.width * 0.22;
      const nearRightMid = Math.abs(c.y - box.cy) < box.height * 0.24 && Math.abs(c.x - box.maxX) < box.width * 0.22;
      return nearTopMid || nearBotMid || nearLeftMid || nearRightMid;
    });
    const cornerVerts = corners.filter((c) => {
      const nearX = Math.abs(c.x - box.minX) < box.width * 0.25 || Math.abs(c.x - box.maxX) < box.width * 0.25;
      const nearY = Math.abs(c.y - box.minY) < box.height * 0.25 || Math.abs(c.y - box.maxY) < box.height * 0.25;
      return nearX && nearY;
    });
    if (midEdgeVerts.length >= 3 && cornerVerts.length <= 1) {
      isDiamond = true;
    } else if (cornerVerts.length >= 3 && ellipseErr > 0.14) {
      isAxisRect = true;
    }
  }

  const isEllipse = closedLoopCandidate && !isAxisRect && !isDiamond;
  const direct = dist(raw[0], raw[raw.length - 1]);
  const straightness = direct / Math.max(1, length);
  const dx = Math.abs(raw[raw.length - 1].x - raw[0].x);
  const dy = Math.abs(raw[raw.length - 1].y - raw[0].y);
  const isHorizontalLine = !closed && straightness > 0.8 && dx > dy * 2.2;
  const isVerticalLine = !closed && straightness > 0.8 && dy > dx * 2.2;

  return {
    pts: raw,
    box,
    closed,
    length,
    ellipseErr,
    isEllipse,
    isHorizontalLine,
    isVerticalLine,
    corners,
    isAxisRect,
    isDiamond,
  };
}

function detectCylinderPattern(metrics: StrokeMetrics[], globalBox: BBox): boolean {
  if (metrics.length < 2 || metrics.length > 5) return false;
  if (globalBox.height < globalBox.width * 0.55) return false;

  // Find a top cap horizontal ellipse in top 42% of drawing
  const topCap = metrics.find(
    (m) =>
      m.isEllipse &&
      m.box.cy < globalBox.minY + globalBox.height * 0.38 &&
      m.box.width > globalBox.width * 0.55 &&
      m.box.height < m.box.width * 0.65,
  );
  if (!topCap) return false;

  const others = metrics.filter((m) => m !== topCap);
  if (others.length === 1) {
    // 2-stroke cylinder: top oval + U-shaped body OR lower cylinder outline
    const body = others[0];
    return (
      body.box.maxY > topCap.box.maxY + globalBox.height * 0.2 &&
      body.box.width > topCap.box.width * 0.58
    );
  }
  // 3-4 stroke cylinder: top oval + vertical side walls + bottom curve
  const vWalls = others.filter((m) => m.isVerticalLine || m.box.height > m.box.width * 1.4);
  return vWalls.length >= 2 || others.some((m) => m.box.maxY > globalBox.maxY - globalBox.height * 0.2);
}

function normalizeToViewBox(strokes: InkStroke[]): {
  mapped: InkStroke[];
  viewBox: string;
  vw: number;
  vh: number;
  globalBox: BBox;
} {
  const globalBox = computeBBox(strokes);
  const pad = 10;
  const targetMax = 104;
  const scale = targetMax / Math.max(globalBox.width, globalBox.height);
  const w = Math.max(24, globalBox.width * scale);
  const h = Math.max(24, globalBox.height * scale);
  const vw = Math.round(w + pad * 2);
  const vh = Math.round(h + pad * 2);

  const mapped = strokes.map((stroke) =>
    stroke.map((pt) => ({
      x: pad + (pt.x - globalBox.minX) * scale,
      y: pad + (pt.y - globalBox.minY) * scale,
    })),
  );
  return {
    mapped,
    viewBox: `0 0 ${vw} ${vh}`,
    vw,
    vh,
    globalBox: computeBBox(mapped),
  };
}

/**
 * Convert freehand strokes into a straightened, sharp, theme-aware SVG
 * (used both as the Ink-to-Shape first preview and as custom vector shapes).
 */
export function beautifyStrokesToSvg(strokes: InkStroke[]): {
  beautified: BeautifiedSvgResult;
  smoothRaw: BeautifiedSvgResult;
  metrics: StrokeMetrics[];
  normBox: BBox;
} {
  const valid = strokes.filter((s) => s.length >= 1);
  if (valid.length === 0) {
    const empty: BeautifiedSvgResult = {
      svgBody: '',
      viewBox: '0 0 120 100',
      width: 140,
      height: 112,
      primitiveSummary: 'Empty',
    };
    return {
      beautified: empty,
      smoothRaw: empty,
      metrics: [],
      normBox: { minX: 10, minY: 10, maxX: 110, maxY: 90, width: 100, height: 80, cx: 60, cy: 50 },
    };
  }

  const { mapped, viewBox, vw, vh, globalBox } = normalizeToViewBox(valid);
  const outWidth = Math.max(64, Math.min(240, Math.round(vw * 1.28)));
  const outHeight = Math.max(48, Math.min(220, Math.round(vh * 1.28)));

  const strokeAttr =
    'stroke="var(--vm-node-stroke, currentColor)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"';

  const smoothRawPaths = mapped
    .map((s) => `<path d="${pointsToSmoothSvgPath(s)}" fill="none" ${strokeAttr} />`)
    .join('');

  const smoothRaw: BeautifiedSvgResult = {
    svgBody: smoothRawPaths,
    viewBox,
    width: outWidth,
    height: outHeight,
    primitiveSummary: 'Smoothed Ink Path',
  };

  const metrics = mapped
    .map(analyzeStroke)
    .filter((m): m is StrokeMetrics => m !== null);

  if (metrics.length === 0) {
    return { beautified: smoothRaw, smoothRaw, metrics, normBox: globalBox };
  }

  // 1. Check composite Database Cylinder pattern for mathematical crispness
  if (detectCylinderPattern(metrics, globalBox)) {
    const x1 = r(globalBox.minX);
    const x2 = r(globalBox.maxX);
    const rx = r(globalBox.width / 2);
    const ry = r(Math.min(Math.max(8, globalBox.height * 0.16), globalBox.width * 0.25));
    const topCy = r(globalBox.minY + ry);
    const botCy = r(globalBox.maxY - ry);
    const cylSvg =
      `<path d="M ${x1} ${topCy} L ${x1} ${botCy} A ${rx} ${ry} 0 0 0 ${x2} ${botCy} L ${x2} ${topCy}" fill="var(--vm-node-fill, transparent)" ${strokeAttr} />` +
      `<ellipse cx="${r(globalBox.cx)}" cy="${topCy}" rx="${rx}" ry="${ry}" fill="var(--vm-node-fill, transparent)" ${strokeAttr} />`;
    return {
      beautified: {
        svgBody: cylSvg,
        viewBox,
        width: outWidth,
        height: outHeight,
        primitiveSummary: 'Crisp Cylinder Vector',
      },
      smoothRaw,
      metrics,
      normBox: globalBox,
    };
  }

  // 2. Per-stroke geometric straightening & corner snapping
  const parts: string[] = [];
  const tags: string[] = [];

  for (let i = 0; i < metrics.length; i++) {
    const m = metrics[i];
    if (m.isEllipse) {
      const rx = m.box.width / 2;
      const ry = m.box.height / 2;
      const fillAttr =
        i === 0 ? 'fill="var(--vm-node-fill, transparent)"' : 'fill="none"';
      if (Math.abs(rx - ry) <= Math.max(rx, ry) * 0.14) {
        const rad = r((rx + ry) / 2);
        parts.push(
          `<circle cx="${r(m.box.cx)}" cy="${r(m.box.cy)}" r="${rad}" ${fillAttr} ${strokeAttr} />`,
        );
        tags.push('Circle');
      } else {
        parts.push(
          `<ellipse cx="${r(m.box.cx)}" cy="${r(m.box.cy)}" rx="${r(rx)}" ry="${r(ry)}" ${fillAttr} ${strokeAttr} />`,
        );
        tags.push('Ellipse');
      }
      continue;
    }

    if (m.isAxisRect) {
      const fillAttr =
        i === 0 ? 'fill="var(--vm-node-fill, transparent)"' : 'fill="none"';
      parts.push(
        `<rect x="${r(m.box.minX)}" y="${r(m.box.minY)}" width="${r(m.box.width)}" height="${r(m.box.height)}" rx="4" ${fillAttr} ${strokeAttr} />`,
      );
      tags.push('Rectangle');
      continue;
    }

    if (m.isDiamond) {
      const fillAttr =
        i === 0 ? 'fill="var(--vm-node-fill, transparent)"' : 'fill="none"';
      const ptsAttr = `${r(m.box.cx)},${r(m.box.minY)} ${r(m.box.maxX)},${r(m.box.cy)} ${r(m.box.cx)},${r(m.box.maxY)} ${r(m.box.minX)},${r(m.box.cy)}`;
      parts.push(`<polygon points="${ptsAttr}" ${fillAttr} ${strokeAttr} />`);
      tags.push('Diamond');
      continue;
    }

    if (m.closed && m.corners.length >= 3 && m.corners.length <= 10) {
      const snapped: InkPoint[] = [m.corners[0]];
      for (let k = 1; k < m.corners.length; k++) {
        snapped.push(snapSegmentAngle(snapped[k - 1], m.corners[k]));
      }
      const ptsStr = snapped.map((p) => `${r(p.x)},${r(p.y)}`).join(' ');
      const fillAttr =
        i === 0 ? 'fill="var(--vm-node-fill, transparent)"' : 'fill="none"';
      parts.push(`<polygon points="${ptsStr}" ${fillAttr} ${strokeAttr} />`);
      tags.push(`${snapped.length}-gon`);
      continue;
    }

    // Open stroke: straighten line segments when angular, or keep smooth curve with snapped endpoints
    const simplified = rdpSimplify(m.pts, Math.max(4, Math.hypot(m.box.width, m.box.height) * 0.055));
    const straightRatio = polylineLength(simplified) / Math.max(1, m.length);
    if (simplified.length <= 6 && straightRatio > 0.88) {
      const snappedPts: InkPoint[] = [simplified[0]];
      for (let k = 1; k < simplified.length; k++) {
        snappedPts.push(snapSegmentAngle(snappedPts[k - 1], simplified[k]));
      }
      const d = snappedPts
        .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${r(p.x)} ${r(p.y)}`)
        .join(' ');
      parts.push(`<path d="${d}" fill="none" ${strokeAttr} />`);
      tags.push('Straight Line');
    } else {
      parts.push(
        `<path d="${pointsToSmoothSvgPath(m.pts)}" fill="none" ${strokeAttr} />`,
      );
      tags.push('Curve');
    }
  }

  return {
    beautified: {
      svgBody: parts.join(''),
      viewBox,
      width: outWidth,
      height: outHeight,
      primitiveSummary: `Crisp ${[...new Set(tags)].slice(0, 2).join(' + ')}`,
    },
    smoothRaw,
    metrics,
    normBox: globalBox,
  };
}

/**
 * Analyze multi-stroke hand drawings in <10ms and propose matching structured
 * shapes from the 10 diagram categories alongside the straightened custom SVG.
 */
export function recognizeInkSketch(strokes: InkStroke[]): InkRecognitionResult {
  const { beautified, smoothRaw, metrics, normBox } = beautifyStrokesToSvg(strokes);
  const candidates: InkShapeMatch[] = [];

  const push = (shapeId: string, confidence: number, reason: string) => {
    if (!CORE_SHAPE_MAP.has(shapeId)) return;
    if (candidates.some((c) => c.shapeId === shapeId)) return;
    candidates.push({ shapeId, confidence, reason });
  };

  if (metrics.length === 0) {
    return { beautified, smoothRaw, matches: [] };
  }

  // 1. Database Cylinder match (handles 2-4 stroke sketches)
  if (detectCylinderPattern(metrics, normBox)) {
    push('db.cylinder', 0.96, 'Top oval + vertical walls');
    push('erd.database', 0.91, 'Database schema cylinder');
    push('db.disk_storage', 0.85, 'Stacked disk storage');
    push('c4.database', 0.82, 'C4 database container');
    push('bpmn.data_store', 0.78, 'BPMN data store');
  }

  // 2. Single primary closed shape or composite multi-stroke patterns
  const outer = [...metrics].sort(
    (a, b) => b.box.width * b.box.height - a.box.width * a.box.height,
  )[0];
  const innerStrokes = metrics.filter((m) => m !== outer);

  if (outer.isAxisRect) {
    const hDividers = innerStrokes.filter(
      (s) =>
        s.isHorizontalLine &&
        s.box.width > outer.box.width * 0.45 &&
        s.box.cy > outer.box.minY + outer.box.height * 0.14 &&
        s.box.cy < outer.box.maxY - outer.box.height * 0.14,
    );
    const vDividers = innerStrokes.filter(
      (s) =>
        s.isVerticalLine &&
        s.box.height > outer.box.height * 0.45,
    );

    if (hDividers.length >= 1 && vDividers.length >= 1) {
      push('erd.table', 0.93, 'Table box with row & column dividers');
      push('uml.class', 0.86, 'Class box with compartments');
    } else if (hDividers.length >= 1) {
      push('uml.class', 0.91, 'Box with horizontal divider(s)');
      push('erd.table', 0.87, 'ER Table box');
      push('dfd.process_gs', 0.8, 'Gane & Sarson numbered process');
      push('sysml.block', 0.76, 'SysML block');
    } else if (vDividers.length >= 2) {
      push('flowchart.subprocess', 0.89, 'Box with side bars');
    } else {
      push('flowchart.process', 0.88, 'Rectangle');
      push('erd.entity', 0.82, 'Strong Entity');
      push('bpmn.task', 0.78, 'BPMN Task');
      push('c4.system', 0.75, 'C4 Software System');
      push('uml.package', 0.7, 'Package / Frame');
    }
  } else if (outer.isDiamond) {
    push('flowchart.decision', 0.94, 'Diamond');
    push('erd.relationship', 0.88, 'ER Relationship diamond');
    push('bpmn.gateway_xor', 0.84, 'BPMN XOR Gateway');
    push('bpmn.gateway_and', 0.78, 'BPMN Parallel Gateway');
  } else if (outer.isEllipse) {
    const nestedCircles = innerStrokes.filter((s) => s.isEllipse);
    const crossLines = innerStrokes.filter((s) => !s.closed);
    const aspect = outer.box.width / Math.max(1, outer.box.height);
    if (nestedCircles.length >= 1) {
      push('bpmn.intermediate', 0.93, 'Concentric double circle');
      push('uml.activity_final', 0.88, 'Activity final node');
      push('erd.attr_multivalued', 0.84, 'Multivalued attribute');
      push('bpmn.end', 0.79, 'End event');
    } else if (crossLines.length >= 2) {
      push('flowchart.summing_junction', 0.89, 'Circle with intersecting lines');
      push('flowchart.or_junction', 0.85, 'Logical OR junction');
      push('c4.person', 0.76, 'Person / Actor figure');
    } else if (aspect > 1.35) {
      push('flowchart.terminator', 0.89, 'Stadium / Wide oval');
      push('erd.attribute', 0.86, 'ER Attribute oval');
      push('uml.use_case', 0.83, 'UML Use Case oval');
    } else {
      push('bpmn.start', 0.9, 'Circle / Event');
      push('bpmn.end', 0.84, 'End event circle');
      push('erd.attribute', 0.78, 'Attribute oval');
      push('flowchart.on_page', 0.75, 'On-page connector');
    }
  } else if (outer.closed && outer.corners.length === 3) {
    push('bpmn.start_signal', 0.84, 'Triangle shape');
    push('flowchart.manual_operation', 0.74, 'Tapered polygon');
  } else if (outer.closed && (outer.corners.length === 5 || outer.corners.length === 6)) {
    push('flowchart.preparation', 0.86, 'Hexagon / Pentagonal shape');
    push('net.k8s_pod', 0.8, 'Hexagonal Kubernetes Pod');
    push('flowchart.off_page', 0.77, 'Off-page connector');
    push('uml.package', 0.72, 'Tabbed package');
  } else if (outer.closed && outer.corners.length === 4) {
    push('flowchart.io', 0.86, 'Slanted quadrilateral / Parallelogram');
    push('flowchart.decision', 0.78, 'Four-corner polygon');
  } else {
    // Open / multi-part sketch (stick figure, DFD open store, cloud-like curves, arrows)
    const verticalCount = metrics.filter((m) => m.isVerticalLine).length;
    const horizontalCount = metrics.filter((m) => m.isHorizontalLine).length;
    const hasTopCircle = metrics.some(
      (m) => m.isEllipse && m.box.cy < normBox.minY + normBox.height * 0.42,
    );
    if (hasTopCircle && normBox.height > normBox.width * 1.15) {
      push('uml.actor', 0.88, 'Head circle + figure lines');
      push('c4.person', 0.84, 'C4 Person');
    } else if (horizontalCount >= 2 && verticalCount === 0) {
      push('dfd.datastore_yd', 0.84, 'Parallel horizontal lines (DFD store)');
      push('erd.table', 0.74, 'Stacked horizontal dividers');
    } else {
      push('net.cloud', 0.72, 'Curved / organic outline');
      push('flowchart.document', 0.68, 'Document wave outline');
      push('flowchart.process', 0.65, 'General shape');
    }
  }

  candidates.sort((a, b) => b.confidence - a.confidence);
  return {
    beautified,
    smoothRaw,
    matches: candidates.slice(0, 6),
  };
}
