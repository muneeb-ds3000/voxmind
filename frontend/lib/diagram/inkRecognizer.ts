import { CORE_SHAPE_MAP } from './coreShapes';
import { matchPointCloud } from './pointCloudMatcher';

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

export interface InkSyntheticVariant {
  key: string;
  label: string;
  subtitleHint: string;
  svgBody: string;
  viewBox: string;
  width: number;
  height: number;
}

export interface InkRecognitionResult {
  beautified: BeautifiedSvgResult;
  smoothRaw: BeautifiedSvgResult;
  syntheticVariants: InkSyntheticVariant[];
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
  return Math.round(n * 100) / 100;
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
  if (diag < 6) return false;
  const len = polylineLength(pts);
  const endGap = dist(pts[0], pts[pts.length - 1]);
  return (
    endGap <= Math.min(14, Math.max(4, diag * 0.22)) &&
    len >= Math.max(diag * 1.6, endGap * 2.6)
  );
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
    if (
      (raw.length <= 8 || ellipseErr > 0.11) &&
      midEdgeVerts.length >= 3 &&
      cornerVerts.length <= 1
    ) {
      isDiamond = true;
    } else if (ellipseErr > 0.14 && cornerVerts.length >= 3) {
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
  const pad = 12;
  const targetMax = 180;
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

function closestPointOnSegment(p: InkPoint, a: InkPoint, b: InkPoint): InkPoint {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return a;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

/** Snap dangling start/end points of multi-stroke sketches onto nearby endpoints or segments. */
function snapMultiStrokeEndpoints(strokes: InkStroke[], maxGap = 16): InkStroke[] {
  if (strokes.length < 2) return strokes;
  const cloned = strokes.map((s) => s.map((p) => ({ ...p })));
  for (let i = 0; i < cloned.length; i++) {
    const s = cloned[i];
    if (s.length < 2) continue;
    // Do not pull closed loops (ellipses/rects/diamonds) away from their natural seam
    if (isClosedStroke(s, computeBBox([s]))) continue;
    const origSpan = dist(s[0], s[s.length - 1]);
    const endIndices = [0, s.length - 1];
    for (const endIdx of endIndices) {
      const pt = s[endIdx];
      const otherEnd = s[endIdx === 0 ? s.length - 1 : 0];
      let bestTarget: InkPoint | null = null;
      let bestDist = maxGap;

      for (let j = 0; j < cloned.length; j++) {
        if (i === j || cloned[j].length < 2) continue;
        const other = cloned[j];
        // Prefer snapping onto exact endpoints of other strokes first
        for (const cand of [other[0], other[other.length - 1]]) {
          const d = dist(pt, cand);
          if (d < bestDist) {
            bestDist = d;
            bestTarget = { ...cand };
          }
        }
        // Check segment midpoints/projections if no endpoint matched closer
        if (!bestTarget || bestDist > 6) {
          for (let k = 1; k < other.length; k++) {
            const proj = closestPointOnSegment(pt, other[k - 1], other[k]);
            const d = dist(pt, proj);
            if (d < bestDist) {
              bestDist = d;
              bestTarget = proj;
            }
          }
        }
      }

      // Guard: never collapse both ends of an open stroke (like a '>' chevron) onto one point
      if (bestTarget && dist(bestTarget, otherEnd) >= Math.max(8, origSpan * 0.45)) {
        s[endIdx] = bestTarget;
      }
    }
  }
  return cloned;
}

interface ArrowSpec {
  tail: InkPoint;
  tip: InkPoint;
  doubleHeaded: boolean;
  label: string;
}

function directionLabelForVector(dx: number, dy: number, doubleHeaded: boolean): string {
  if (doubleHeaded) return 'Double Arrow';
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (Math.abs(deg) <= 22) return 'Right Arrow';
  if (Math.abs(deg) >= 158) return 'Left Arrow';
  if (deg >= -112 && deg <= -68) return 'Up Arrow';
  if (deg >= 68 && deg <= 112) return 'Down Arrow';
  return 'Diagonal Arrow';
}

function detectArrowPattern(metrics: StrokeMetrics[]): ArrowSpec | null {
  if (metrics.length < 1 || metrics.length > 4) return null;
  // Require mostly open strokes (no outer rectangle/circle container)
  if (metrics.some((m) => m.isAxisRect || m.isEllipse || m.isDiamond)) return null;

  // Single-stroke continuous arrow check (shaft + sharp bend into barb)
  if (metrics.length === 1) {
    const m = metrics[0];
    const simp = rdpSimplify(m.pts, Math.max(4, Math.hypot(m.box.width, m.box.height) * 0.06));
    if (simp.length === 3 || simp.length === 4) {
      // Longest segment is shaft; trailing short segments form a chevron
      let maxSegIdx = 0;
      let maxSegLen = 0;
      for (let i = 0; i < simp.length - 1; i++) {
        const l = dist(simp[i], simp[i + 1]);
        if (l > maxSegLen) {
          maxSegLen = l;
          maxSegIdx = i;
        }
      }
      if (maxSegIdx === 0 && maxSegLen > m.length * 0.45) {
        const tail = simp[0];
        const tip = simp[1];
        const barb = dist(tip, simp[2]);
        const dirDot =
          (simp[2].x - tip.x) * (tail.x - tip.x) + (simp[2].y - tip.y) * (tail.y - tip.y);
        if (barb > 6 && barb < maxSegLen * 0.65 && dirDot > 0) {
          const snappedEnd = snapSegmentAngle(tail, tip, 15);
          return {
            tail,
            tip: snappedEnd,
            doubleHeaded: false,
            label: directionLabelForVector(snappedEnd.x - tail.x, snappedEnd.y - tail.y, false),
          };
        }
      }
    }
    return null;
  }

  // Multi-stroke arrow: longest open straight-ish stroke = shaft
  const sorted = [...metrics].sort((a, b) => b.length - a.length);
  const shaft = sorted[0];
  const shaftStart = shaft.pts[0];
  const shaftEnd = shaft.pts[shaft.pts.length - 1];
  const shaftDirect = dist(shaftStart, shaftEnd);
  if (shaftDirect < 22 || shaftDirect / Math.max(1, shaft.length) < 0.8) {
    return null;
  }

  const others = sorted.slice(1);
  const proxThresh = Math.max(24, shaftDirect * 0.36);

  const isChevronNear = (anchor: InkPoint): { apex: InkPoint } | null => {
    // 1 stroke forming V chevron
    for (const s of others) {
      if (s.closed || s.length > shaftDirect * 1.1) continue;
      const dBox = Math.hypot(s.box.cx - anchor.x, s.box.cy - anchor.y);
      const minEndpointD = Math.min(
        dist(s.pts[0], anchor),
        dist(s.pts[s.pts.length - 1], anchor),
        dBox,
      );
      if (minEndpointD > proxThresh) continue;
      // Find the vertex farthest from the shaft midpoint as chevron apex
      const shaftMid = {
        x: (shaftStart.x + shaftEnd.x) / 2,
        y: (shaftStart.y + shaftEnd.y) / 2,
      };
      const simp = rdpSimplify(s.pts, Math.max(3, Math.hypot(s.box.width, s.box.height) * 0.08));
      if (simp.length >= 3 && simp.length <= 5) {
        let apex = simp[1];
        let bestMidDist = -1;
        for (const p of simp) {
          const md = dist(p, shaftMid);
          if (md > bestMidDist) {
            bestMidDist = md;
            apex = p;
          }
        }
        return { apex };
      }
    }
    // 2 separate short barb strokes meeting near anchor
    const nearBarbs = others.filter((s) => {
      if (s.closed || s.length > shaftDirect * 0.65) return false;
      return (
        Math.min(dist(s.pts[0], anchor), dist(s.pts[s.pts.length - 1], anchor)) <= proxThresh
      );
    });
    if (nearBarbs.length === 2) {
      const a0 = nearBarbs[0].pts[0];
      const b0 = nearBarbs[1].pts[0];
      const apex = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 };
      return { apex };
    }
    return null;
  };

  const headAtEnd = isChevronNear(shaftEnd);
  const headAtStart = isChevronNear(shaftStart);

  if (!headAtEnd && !headAtStart) return null;

  let tail: InkPoint;
  let tip: InkPoint;
  let doubleHeaded = false;

  if (headAtEnd && headAtStart) {
    doubleHeaded = true;
    tail = headAtStart.apex;
    tip = headAtEnd.apex;
  } else if (headAtEnd) {
    tail = shaftStart;
    tip = headAtEnd.apex;
  } else {
    tail = shaftEnd;
    tip = headAtStart!.apex;
  }

  // Angle-snap tail -> tip within 15 deg so horizontal/vertical arrows become laser-straight
  const snappedTip = snapSegmentAngle(tail, tip, 15);
  // Keep vertical alignment on tail/tip center if cleanly horizontal or vertical
  const adx = Math.abs(snappedTip.x - tail.x);
  const ady = Math.abs(snappedTip.y - tail.y);
  let alignedTail = tail;
  let alignedTip = snappedTip;
  if (ady < 4) {
    const midY = (tail.y + snappedTip.y) / 2;
    alignedTail = { x: tail.x, y: midY };
    alignedTip = { x: snappedTip.x, y: midY };
  } else if (adx < 4) {
    const midX = (tail.x + snappedTip.x) / 2;
    alignedTail = { x: midX, y: tail.y };
    alignedTip = { x: midX, y: snappedTip.y };
  }

  return {
    tail: alignedTail,
    tip: alignedTip,
    doubleHeaded,
    label: directionLabelForVector(
      alignedTip.x - alignedTail.x,
      alignedTip.y - alignedTail.y,
      doubleHeaded,
    ),
  };
}

function buildArrowSvgs(
  spec: ArrowSpec,
  strokeAttr: string,
): {
  primarySvg: string;
  viewBox: string;
  width: number;
  height: number;
  variants: InkSyntheticVariant[];
} {
  const dx = spec.tip.x - spec.tail.x;
  const dy = spec.tip.y - spec.tail.y;
  const len = Math.max(40, Math.hypot(dx, dy));
  const ux = dx / Math.max(1, Math.hypot(dx, dy));
  const uy = dy / Math.max(1, Math.hypot(dx, dy));
  const px = -uy;
  const py = ux;

  // Build clean padded coordinates so shaft + barbs always fit neatly inside viewBox
  const barbLen = Math.max(13, Math.min(22, len * 0.22));
  const barbSpread = barbLen * 0.68;
  const baseBack = barbLen * 0.88;

  const midX = (spec.tail.x + spec.tip.x) / 2;
  const midY = (spec.tail.y + spec.tip.y) / 2;
  const p0 = { x: midX - ux * (len / 2), y: midY - uy * (len / 2) };
  const p1 = { x: midX + ux * (len / 2), y: midY + uy * (len / 2) };

  const allPts = [
    p0,
    p1,
    { x: p1.x - ux * baseBack + px * barbSpread, y: p1.y - uy * baseBack + py * barbSpread },
    { x: p1.x - ux * baseBack - px * barbSpread, y: p1.y - uy * baseBack - py * barbSpread },
    { x: p0.x + ux * baseBack + px * barbSpread, y: p0.y + uy * baseBack + py * barbSpread },
    { x: p0.x + ux * baseBack - px * barbSpread, y: p0.y + uy * baseBack - py * barbSpread },
  ];
  const box = computeBBox([allPts]);
  const pad = 12;
  const shiftX = pad - box.minX;
  const shiftY = pad - box.minY;
  const vw = Math.max(64, Math.round(box.width + pad * 2));
  const vh = Math.max(48, Math.round(box.height + pad * 2));
  const vb = `0 0 ${vw} ${vh}`;
  const outW = Math.max(84, Math.min(240, Math.round(vw * 1.25)));
  const outH = Math.max(54, Math.min(200, Math.round(vh * 1.25)));

  const s0 = { x: p0.x + shiftX, y: p0.y + shiftY };
  const s1 = { x: p1.x + shiftX, y: p1.y + shiftY };

  const tipRight = {
    x: s1.x - ux * baseBack + px * barbSpread,
    y: s1.y - uy * baseBack + py * barbSpread,
  };
  const tipLeft = {
    x: s1.x - ux * baseBack - px * barbSpread,
    y: s1.y - uy * baseBack - py * barbSpread,
  };
  const tailRight = {
    x: s0.x + ux * baseBack + px * barbSpread,
    y: s0.y + uy * baseBack + py * barbSpread,
  };
  const tailLeft = {
    x: s0.x + ux * baseBack - px * barbSpread,
    y: s0.y + uy * baseBack - py * barbSpread,
  };

  const openPath = `<path d="M ${r(s0.x)} ${r(s0.y)} L ${r(s1.x)} ${r(s1.y)} M ${r(tipRight.x)} ${r(tipRight.y)} L ${r(s1.x)} ${r(s1.y)} L ${r(tipLeft.x)} ${r(tipLeft.y)}" fill="none" ${strokeAttr} />`;

  const filledShaftEnd = { x: s1.x - ux * (baseBack * 0.85), y: s1.y - uy * (baseBack * 0.85) };
  const filledHead = `<polygon points="${r(s1.x)},${r(s1.y)} ${r(tipRight.x)},${r(tipRight.y)} ${r(tipLeft.x)},${r(tipLeft.y)}" fill="var(--vm-node-stroke, currentColor)" ${strokeAttr} />`;
  const filledSvg = `<line x1="${r(s0.x)}" y1="${r(s0.y)}" x2="${r(filledShaftEnd.x)}" y2="${r(filledShaftEnd.y)}" ${strokeAttr} />${filledHead}`;

  const doubleSvg = `<path d="M ${r(s0.x)} ${r(s0.y)} L ${r(s1.x)} ${r(s1.y)} M ${r(tipRight.x)} ${r(tipRight.y)} L ${r(s1.x)} ${r(s1.y)} L ${r(tipLeft.x)} ${r(tipLeft.y)} M ${r(tailRight.x)} ${r(tailRight.y)} L ${r(s0.x)} ${r(s0.y)} L ${r(tailLeft.x)} ${r(tailLeft.y)}" fill="none" ${strokeAttr} />`;

  const bw = barbSpread * 0.42;
  const bHeadBack = baseBack * 1.1;
  const bNeck = { x: s1.x - ux * bHeadBack, y: s1.y - uy * bHeadBack };
  const blockPts = [
    { x: s0.x + px * bw, y: s0.y + py * bw },
    { x: bNeck.x + px * bw, y: bNeck.y + py * bw },
    { x: bNeck.x + px * barbSpread, y: bNeck.y + py * barbSpread },
    s1,
    { x: bNeck.x - px * barbSpread, y: bNeck.y - py * barbSpread },
    { x: bNeck.x - px * bw, y: bNeck.y - py * bw },
    { x: s0.x - px * bw, y: s0.y - py * bw },
  ]
    .map((pt) => `${r(pt.x)},${r(pt.y)}`)
    .join(' ');
  const blockSvg = `<polygon points="${blockPts}" fill="var(--vm-node-fill, transparent)" ${strokeAttr} />`;

  const primarySvg = spec.doubleHeaded ? doubleSvg : openPath;
  const variants: InkSyntheticVariant[] = spec.doubleHeaded
    ? [
        {
          key: 'syn:filled-arrow',
          label: `Filled ${spec.label}`,
          subtitleHint: 'Closed arrowhead',
          svgBody: filledSvg,
          viewBox: vb,
          width: outW,
          height: outH,
        },
        {
          key: 'syn:block-arrow',
          label: 'Block Arrow',
          subtitleHint: 'Wide directional block',
          svgBody: blockSvg,
          viewBox: vb,
          width: outW,
          height: outH,
        },
      ]
    : [
        {
          key: 'syn:filled-arrow',
          label: `Filled ${spec.label}`,
          subtitleHint: 'Solid directional arrowhead',
          svgBody: filledSvg,
          viewBox: vb,
          width: outW,
          height: outH,
        },
        {
          key: 'syn:block-arrow',
          label: `Block ${spec.label}`,
          subtitleHint: 'Fillable directional block arrow',
          svgBody: blockSvg,
          viewBox: vb,
          width: outW,
          height: outH,
        },
        {
          key: 'syn:double-arrow',
          label: 'Bidirectional Arrow',
          subtitleHint: 'Two-way directional line',
          svgBody: doubleSvg,
          viewBox: vb,
          width: outW,
          height: outH,
        },
      ];

  return { primarySvg, viewBox: vb, width: outW, height: outH, variants };
}

/**
 * Convert freehand strokes into a straightened, sharp, theme-aware SVG
 * (used both as the Ink-to-Shape first preview and as custom vector shapes).
 */
export function beautifyStrokesToSvg(strokes: InkStroke[]): {
  beautified: BeautifiedSvgResult;
  smoothRaw: BeautifiedSvgResult;
  syntheticVariants: InkSyntheticVariant[];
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
      syntheticVariants: [],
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

  // Snap dangling multi-stroke ends BEFORE geometric analysis / path straightening
  const joined = snapMultiStrokeEndpoints(mapped, 16);
  const metrics = joined
    .map(analyzeStroke)
    .filter((m): m is StrokeMetrics => m !== null);

  if (metrics.length === 0) {
    return { beautified: smoothRaw, smoothRaw, syntheticVariants: [], metrics, normBox: globalBox };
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
      syntheticVariants: [],
      metrics,
      normBox: globalBox,
    };
  }

  // 2. Check composite Directional Arrow pattern (shaft + chevron / double barbs)
  const arrowSpec = detectArrowPattern(metrics);
  if (arrowSpec) {
    const built = buildArrowSvgs(arrowSpec, strokeAttr);
    return {
      beautified: {
        svgBody: built.primarySvg,
        viewBox: built.viewBox,
        width: built.width,
        height: built.height,
        primitiveSummary: arrowSpec.label,
      },
      smoothRaw,
      syntheticVariants: built.variants,
      metrics,
      normBox: globalBox,
    };
  }

  // 3. Per-stroke geometric straightening & corner-snapping with joined endpoints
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

    // Open stroke: straighten angular lines (preserving snapped endpoints so joints stay fused)
    const simplified = rdpSimplify(m.pts, Math.max(4, Math.hypot(m.box.width, m.box.height) * 0.055));
    const straightRatio = polylineLength(simplified) / Math.max(1, m.length);
    if (simplified.length <= 6 && straightRatio > 0.88) {
      const snappedPts: InkPoint[] = [simplified[0]];
      for (let k = 1; k < simplified.length - 1; k++) {
        snappedPts.push(snapSegmentAngle(snappedPts[k - 1], simplified[k]));
      }
      if (simplified.length > 1) {
        // Keep exact endpoint if snapped close to another stroke; otherwise angle-snap
        const lastRaw = simplified[simplified.length - 1];
        const nearOtherEnd = joined.some(
          (other, oIdx) =>
            other !== m.pts &&
            oIdx >= 0 &&
            (dist(lastRaw, other[0]) < 1.5 || dist(lastRaw, other[other.length - 1]) < 1.5),
        );
        snappedPts.push(
          nearOtherEnd
            ? lastRaw
            : snapSegmentAngle(snappedPts[snappedPts.length - 1], lastRaw),
        );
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
    syntheticVariants: [],
    metrics,
    normBox: globalBox,
  };
}

/**
 * Analyze multi-stroke hand drawings in <10ms and propose matching structured
 * shapes from the 10 diagram categories alongside the straightened custom SVG.
 */
export function recognizeInkSketch(strokes: InkStroke[]): InkRecognitionResult {
  const { beautified, smoothRaw, syntheticVariants, metrics, normBox } =
    beautifyStrokesToSvg(strokes);
  const candidates: InkShapeMatch[] = [];

  const push = (shapeId: string, confidence: number, reason: string) => {
    if (!CORE_SHAPE_MAP.has(shapeId)) return;
    const existing = candidates.find((c) => c.shapeId === shapeId);
    if (existing) {
      if (confidence > existing.confidence) {
        existing.confidence = confidence;
        existing.reason = reason;
      }
      return;
    }
    candidates.push({ shapeId, confidence, reason });
  };

  if (metrics.length === 0) {
    return { beautified, smoothRaw, syntheticVariants: [], matches: [] };
  }

  // 0. Direct structural Arrow detection (maps to canonical arrow.* library shapes + orientation)
  const arrowSpec = detectArrowPattern(metrics);
  if (arrowSpec) {
    const dx = arrowSpec.tip.x - arrowSpec.tail.x;
    const dy = arrowSpec.tip.y - arrowSpec.tail.y;
    const isVert = Math.abs(dy) > Math.abs(dx);
    if (arrowSpec.doubleHeaded) {
      push(isVert ? 'arrow.bidirectional_v' : 'arrow.bidirectional', 0.96, 'Double Arrow');
      push('arrow.right', 0.78, 'Single directional arrow');
    } else if (arrowSpec.label === 'Left Arrow') {
      push('arrow.left', 0.96, 'Left Arrow');
      push('arrow.block_left', 0.84, 'Block Left Arrow');
      push('arrow.bidirectional', 0.76, 'Bidirectional Arrow');
    } else if (arrowSpec.label === 'Up Arrow') {
      push('arrow.up', 0.96, 'Up Arrow');
      push('arrow.block_up', 0.84, 'Block Up Arrow');
      push('arrow.bidirectional_v', 0.76, 'Bidirectional Arrow');
    } else if (arrowSpec.label === 'Down Arrow') {
      push('arrow.down', 0.96, 'Down Arrow');
      push('arrow.block_down', 0.84, 'Block Down Arrow');
      push('arrow.bidirectional_v', 0.76, 'Bidirectional Arrow');
    } else {
      push('arrow.right', 0.96, 'Right Arrow');
      push('arrow.filled_right', 0.88, 'Filled Right Arrow');
      push('arrow.block_right', 0.83, 'Block Right Arrow');
      push('arrow.bidirectional', 0.76, 'Bidirectional Arrow');
    }

    candidates.sort((a, b) => b.confidence - a.confidence);
    return {
      beautified,
      smoothRaw,
      syntheticVariants,
      matches: candidates.slice(0, 6),
    };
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
      push('basic.square_rect', 0.86, 'Basic Rectangle');
      push('erd.entity', 0.82, 'Strong Entity');
      push('bpmn.task', 0.78, 'BPMN Task');
      push('c4.system', 0.75, 'C4 Software System');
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
      push('basic.ellipse', 0.87, 'Ellipse');
      push('erd.attribute', 0.85, 'ER Attribute oval');
      push('uml.use_case', 0.82, 'UML Use Case oval');
    } else {
      push('bpmn.start', 0.9, 'Circle / Event');
      push('basic.circle', 0.88, 'Circle');
      push('bpmn.end', 0.84, 'End event circle');
      push('erd.attribute', 0.78, 'Attribute oval');
    }
  } else if (outer.closed && outer.corners.length === 3) {
    push('basic.triangle', 0.89, 'Triangle');
    push('bpmn.start_signal', 0.82, 'Signal triangle');
    push('flowchart.manual_operation', 0.74, 'Tapered polygon');
  } else if (outer.closed && (outer.corners.length === 5 || outer.corners.length === 6)) {
    push('basic.hexagon', 0.85, 'Hexagon / Pentagonal shape');
    push('flowchart.preparation', 0.84, 'Preparation hexagon');
    push('basic.pentagon', 0.81, 'Pentagon');
    push('net.k8s_pod', 0.77, 'Hexagonal Kubernetes Pod');
    push('flowchart.off_page', 0.75, 'Off-page connector');
  } else if (outer.closed && outer.corners.length === 4) {
    push('flowchart.io', 0.86, 'Slanted quadrilateral / Parallelogram');
    push('flowchart.decision', 0.78, 'Four-corner polygon');
  } else {
    // Open / multi-part sketch (stick figure, DFD open store, curved/bent arrows)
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
    }
  }

  // 3. Universal $P Point-Cloud Matcher fusion across all ~50 templates (star, cube, cloud, curved arrows, folders, callouts, etc.)
  const pcMatches = matchPointCloud(
    metrics.map((m) => m.pts),
    { inputClosed: metrics.some((m) => m.closed) },
  );
  for (const pm of pcMatches) {
    if (pm.score >= 0.56) {
      push(pm.shapeId, pm.score, pm.reason);
    }
  }

  candidates.sort((a, b) => b.confidence - a.confidence);
  return {
    beautified,
    smoothRaw,
    syntheticVariants,
    matches: candidates.slice(0, 6),
  };
}
