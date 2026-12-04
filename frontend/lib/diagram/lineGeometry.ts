import type {
  DiagramEdgeMarkerKind,
  DiagramLineBendMode,
  DiagramNodeStyleProps,
  DiagramStrokePattern,
} from '../api/endpoints';

export interface LinePoint {
  x: number;
  y: number;
}

export const INTERACTIVE_LINE_SHAPE_IDS = new Set<string>([
  'arrow.line',
  'arrow.dashed_right',
  'arrow.right',
  'arrow.left',
  'arrow.up',
  'arrow.down',
  'arrow.bidirectional',
  'arrow.bidirectional_v',
  'arrow.filled_right',
  'arrow.curved_right',
  'arrow.bent_right',
  'arrow.uturn',
]);

export function isInteractiveLineShape(shapeId?: string | null): boolean {
  return Boolean(shapeId && INTERACTIVE_LINE_SHAPE_IDS.has(shapeId));
}

export interface ResolvedLineGeometry {
  start: LinePoint;
  end: LinePoint;
  mid: LinePoint | null;
  waypoints: LinePoint[];
  bendMode: DiagramLineBendMode;
  roundedCorners: boolean;
  cornerRadius: number;
  markerStart: DiagramEdgeMarkerKind;
  markerEnd: DiagramEdgeMarkerKind;
  strokePattern: DiagramStrokePattern;
}

/**
 * Default start/end/curve/marker geometry inside `(0..width, 0..height)`
 * for each 1D directional line / arrow shape.
 */
export function defaultLineGeometryForShape(
  shapeId: string,
  width: number,
  height: number,
): ResolvedLineGeometry {
  const w = Math.max(24, width);
  const h = Math.max(24, height);
  const padX = Math.min(18, w * 0.14);
  const padY = Math.min(18, h * 0.14);
  const cy = h / 2;
  const cx = w / 2;

  switch (shapeId) {
    case 'arrow.line':
      return {
        start: { x: padX, y: cy },
        end: { x: w - padX, y: cy },
        mid: null,
        waypoints: [],
        bendMode: 'polyline',
        roundedCorners: false,
        cornerRadius: 14,
        markerStart: 'none',
        markerEnd: 'none',
        strokePattern: 'solid',
      };
    case 'arrow.dashed_right':
      return {
        start: { x: padX, y: cy },
        end: { x: w - padX, y: cy },
        mid: null,
        waypoints: [],
        bendMode: 'polyline',
        roundedCorners: false,
        cornerRadius: 14,
        markerStart: 'none',
        markerEnd: 'arrowclosed',
        strokePattern: 'dashed',
      };
    case 'arrow.left':
      return {
        start: { x: w - padX, y: cy },
        end: { x: padX, y: cy },
        mid: null,
        waypoints: [],
        bendMode: 'polyline',
        roundedCorners: false,
        cornerRadius: 14,
        markerStart: 'none',
        markerEnd: 'arrow',
        strokePattern: 'solid',
      };
    case 'arrow.up':
      return {
        start: { x: cx, y: h - padY },
        end: { x: cx, y: padY },
        mid: null,
        waypoints: [],
        bendMode: 'polyline',
        roundedCorners: false,
        cornerRadius: 14,
        markerStart: 'none',
        markerEnd: 'arrow',
        strokePattern: 'solid',
      };
    case 'arrow.down':
      return {
        start: { x: cx, y: padY },
        end: { x: cx, y: h - padY },
        mid: null,
        waypoints: [],
        bendMode: 'polyline',
        roundedCorners: false,
        cornerRadius: 14,
        markerStart: 'none',
        markerEnd: 'arrow',
        strokePattern: 'solid',
      };
    case 'arrow.bidirectional':
      return {
        start: { x: padX, y: cy },
        end: { x: w - padX, y: cy },
        mid: null,
        waypoints: [],
        bendMode: 'polyline',
        roundedCorners: false,
        cornerRadius: 14,
        markerStart: 'arrow',
        markerEnd: 'arrow',
        strokePattern: 'solid',
      };
    case 'arrow.bidirectional_v':
      return {
        start: { x: cx, y: padY },
        end: { x: cx, y: h - padY },
        mid: null,
        waypoints: [],
        bendMode: 'polyline',
        roundedCorners: false,
        cornerRadius: 14,
        markerStart: 'arrow',
        markerEnd: 'arrow',
        strokePattern: 'solid',
      };
    case 'arrow.filled_right':
      return {
        start: { x: padX, y: cy },
        end: { x: w - padX, y: cy },
        mid: null,
        waypoints: [],
        bendMode: 'polyline',
        roundedCorners: false,
        cornerRadius: 14,
        markerStart: 'none',
        markerEnd: 'arrowclosed',
        strokePattern: 'solid',
      };
    case 'arrow.curved_right':
      return {
        start: { x: padX, y: h * 0.72 },
        end: { x: w - padX, y: h * 0.34 },
        mid: { x: w * 0.46, y: h * 0.22 },
        waypoints: [{ x: w * 0.46, y: h * 0.22 }],
        bendMode: 'arc',
        roundedCorners: false,
        cornerRadius: 14,
        markerStart: 'none',
        markerEnd: 'arrow',
        strokePattern: 'solid',
      };
    case 'arrow.bent_right':
      return {
        start: { x: padX, y: h - padY },
        end: { x: w - padX, y: padY },
        mid: null,
        waypoints: [{ x: padX, y: padY }],
        bendMode: 'polyline',
        roundedCorners: false,
        cornerRadius: 14,
        markerStart: 'none',
        markerEnd: 'arrow',
        strokePattern: 'solid',
      };
    case 'arrow.uturn':
      return {
        start: { x: padX, y: h - padY },
        end: { x: padX, y: padY },
        mid: null,
        waypoints: [
          { x: w - padX, y: h - padY },
          { x: w - padX, y: padY },
        ],
        bendMode: 'polyline',
        roundedCorners: true,
        cornerRadius: Math.max(10, Math.round((h - padY * 2) * 0.45)),
        markerStart: 'none',
        markerEnd: 'arrow',
        strokePattern: 'solid',
      };
    case 'arrow.right':
    default:
      return {
        start: { x: padX, y: cy },
        end: { x: w - padX, y: cy },
        mid: null,
        waypoints: [],
        bendMode: 'polyline',
        roundedCorners: false,
        cornerRadius: 14,
        markerStart: 'none',
        markerEnd: 'arrow',
        strokePattern: 'solid',
      };
  }
}

/** Collapse waypoints to a single center point when switching to `'arc'` mode. */
export function collapseWaypointsForMode(
  waypoints: LinePoint[],
  mode: DiagramLineBendMode,
): LinePoint[] {
  if (mode === 'arc' && waypoints.length > 1) {
    return [waypoints[Math.floor(waypoints.length / 2)]];
  }
  return waypoints;
}

export function resolveLineGeometry(
  shapeId: string,
  width: number,
  height: number,
  sp?: DiagramNodeStyleProps,
): ResolvedLineGeometry {
  const base = defaultLineGeometryForShape(shapeId, width, height);
  const resolvedMid = sp?.lineControl === undefined ? base.mid : sp.lineControl;
  const rawWaypoints =
    sp?.lineWaypoints !== undefined
      ? sp.lineWaypoints
      : resolvedMid
        ? [resolvedMid]
        : [];
  const resolvedBendMode: DiagramLineBendMode =
    sp?.lineBendMode ??
    (sp?.lineWaypoints === undefined && sp?.lineControl ? 'arc' : base.bendMode);
  const resolvedWaypoints = collapseWaypointsForMode(rawWaypoints, resolvedBendMode);

  return {
    start: sp?.lineStart ?? base.start,
    end: sp?.lineEnd ?? base.end,
    mid: resolvedWaypoints[0] ?? resolvedMid,
    waypoints: resolvedWaypoints,
    bendMode: resolvedBendMode,
    roundedCorners: sp?.lineRounded ?? base.roundedCorners,
    cornerRadius: sp?.lineCornerRadius ?? base.cornerRadius,
    markerStart: sp?.lineMarkerStart ?? base.markerStart,
    markerEnd: sp?.lineMarkerEnd ?? base.markerEnd,
    strokePattern: sp?.strokePattern ?? base.strokePattern,
  };
}

/**
 * Compute quadratic Bézier control point `C` such that `B(0.5) = mid`:
 * `C = 2 * mid - 0.5 * (start + end)`.
 */
export function quadraticControlFromMidpoint(
  start: LinePoint,
  end: LinePoint,
  mid: LinePoint,
): LinePoint {
  return {
    x: 2 * mid.x - 0.5 * (start.x + end.x),
    y: 2 * mid.y - 0.5 * (start.y + end.y),
  };
}

function cubicPointAt(
  p1: LinePoint,
  c1: LinePoint,
  c2: LinePoint,
  p2: LinePoint,
  t: number,
): LinePoint {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x:
      mt2 * mt * p1.x +
      3 * mt2 * t * c1.x +
      3 * mt * t2 * c2.x +
      t2 * t * p2.x,
    y:
      mt2 * mt * p1.y +
      3 * mt2 * t * c1.y +
      3 * mt * t2 * c2.y +
      t2 * t * p2.y,
  };
}

function quadPointAt(
  p0: LinePoint,
  ctrl: LinePoint,
  p2: LinePoint,
  t: number,
): LinePoint {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * ctrl.x + t * t * p2.x,
    y: mt * mt * p0.y + 2 * mt * t * ctrl.y + t * t * p2.y,
  };
}

function catmullControls(points: LinePoint[], segIdx: number): { c1: LinePoint; c2: LinePoint } {
  const p0 = points[Math.max(0, segIdx - 1)];
  const p1 = points[segIdx];
  const p2 = points[segIdx + 1];
  const p3 = points[Math.min(points.length - 1, segIdx + 2)];
  return {
    c1: { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 },
    c2: { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 },
  };
}

/**
 * Build an SVG `<path>` `d` string from ordered control vertices (`[start, ...waypoints, end]`)
 * supporting crisp or rounded `'polyline'` bends, single-midpoint `'arc'` curves, or
 * smooth multi-point interpolating `'curve'` splines.
 */
export function buildLinePath(
  points: LinePoint[],
  mode: DiagramLineBendMode = 'polyline',
  cornerRadius = 0,
): string {
  if (points.length < 2) return '';
  const r = (v: number) => Math.round(v * 100) / 100;
  if (points.length === 2) {
    return `M ${r(points[0].x)} ${r(points[0].y)} L ${r(points[1].x)} ${r(points[1].y)}`;
  }

  if (mode === 'arc') {
    const mid = points[Math.floor(points.length / 2)];
    const last = points[points.length - 1];
    const ctrl = quadraticControlFromMidpoint(points[0], last, mid);
    return `M ${r(points[0].x)} ${r(points[0].y)} Q ${r(ctrl.x)} ${r(ctrl.y)} ${r(last.x)} ${r(last.y)}`;
  }

  if (mode === 'polyline') {
    if (cornerRadius <= 0) {
      const segs = points
        .slice(1)
        .map((p) => `L ${r(p.x)} ${r(p.y)}`)
        .join(' ');
      return `M ${r(points[0].x)} ${r(points[0].y)} ${segs}`;
    }

    const parts: string[] = [`M ${r(points[0].x)} ${r(points[0].y)}`];
    for (let i = 1; i < points.length - 1; i++) {
      const prev = points[i - 1];
      const curr = points[i];
      const next = points[i + 1];
      const dx1 = curr.x - prev.x;
      const dy1 = curr.y - prev.y;
      const dx2 = next.x - curr.x;
      const dy2 = next.y - curr.y;
      const len1 = Math.hypot(dx1, dy1);
      const len2 = Math.hypot(dx2, dy2);
      if (len1 < 0.5 || len2 < 0.5) {
        parts.push(`L ${r(curr.x)} ${r(curr.y)}`);
        continue;
      }
      const rad = Math.min(cornerRadius, len1 * 0.45, len2 * 0.45);
      const inPt = { x: curr.x - (dx1 / len1) * rad, y: curr.y - (dy1 / len1) * rad };
      const outPt = { x: curr.x + (dx2 / len2) * rad, y: curr.y + (dy2 / len2) * rad };
      parts.push(`L ${r(inPt.x)} ${r(inPt.y)} Q ${r(curr.x)} ${r(curr.y)} ${r(outPt.x)} ${r(outPt.y)}`);
    }
    const last = points[points.length - 1];
    parts.push(`L ${r(last.x)} ${r(last.y)}`);
    return parts.join(' ');
  }

  if (points.length === 3) {
    const ctrl = quadraticControlFromMidpoint(points[0], points[2], points[1]);
    return `M ${r(points[0].x)} ${r(points[0].y)} Q ${r(ctrl.x)} ${r(ctrl.y)} ${r(points[2].x)} ${r(points[2].y)}`;
  }

  // Smooth Catmull-Rom -> cubic Bezier passing through every waypoint
  const parts: string[] = [`M ${r(points[0].x)} ${r(points[0].y)}`];
  for (let i = 0; i < points.length - 1; i++) {
    const { c1, c2 } = catmullControls(points, i);
    const p2 = points[i + 1];
    parts.push(`C ${r(c1.x)} ${r(c1.y)}, ${r(c2.x)} ${r(c2.y)}, ${r(p2.x)} ${r(p2.y)}`);
  }
  return parts.join(' ');
}

/**
 * Return midpoint split handles directly ON the rendered path for each segment:
 * - `'polyline'`: straight segment midpoints `(P[i] + P[i+1]) / 2`
 * - `'curve'`: exact quadratic `B(0.25) / B(0.75)` or Catmull-Rom cubic `B(0.5)` points
 * - `'arc'`: single center midpoint when unbent (`points.length === 2`), or `[]` when bent
 */
export function computeSegmentMidpoints(
  points: LinePoint[],
  mode: DiagramLineBendMode = 'polyline',
): LinePoint[] {
  if (points.length < 2) return [];
  if (mode === 'arc') {
    if (points.length === 2) {
      return [
        {
          x: (points[0].x + points[1].x) / 2,
          y: (points[0].y + points[1].y) / 2,
        },
      ];
    }
    return [];
  }

  if (mode === 'curve' && points.length === 3) {
    const ctrl = quadraticControlFromMidpoint(points[0], points[2], points[1]);
    return [
      quadPointAt(points[0], ctrl, points[2], 0.25),
      quadPointAt(points[0], ctrl, points[2], 0.75),
    ];
  }

  if (mode === 'curve' && points.length >= 4) {
    const out: LinePoint[] = [];
    for (let i = 0; i < points.length - 1; i++) {
      const { c1, c2 } = catmullControls(points, i);
      out.push(cubicPointAt(points[i], c1, c2, points[i + 1], 0.5));
    }
    return out;
  }

  const out: LinePoint[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    out.push({
      x: (points[i].x + points[i + 1].x) / 2,
      y: (points[i].y + points[i + 1].y) / 2,
    });
  }
  return out;
}

/** Arc-length midpoint along the rendered line/spline, ideal for anchoring line labels. */
export function computePolylineLabelAnchor(
  points: LinePoint[],
  mode: DiagramLineBendMode = 'polyline',
): LinePoint {
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length === 1) return points[0];
  if ((mode === 'arc' && points.length >= 3) || (mode === 'curve' && points.length === 3)) {
    return points[Math.floor(points.length / 2)];
  }

  let samplePts: LinePoint[] = points;
  if (mode === 'curve' && points.length >= 4) {
    samplePts = [points[0]];
    for (let i = 0; i < points.length - 1; i++) {
      const { c1, c2 } = catmullControls(points, i);
      for (let step = 1; step <= 8; step++) {
        samplePts.push(cubicPointAt(points[i], c1, c2, points[i + 1], step / 8));
      }
    }
  }

  let totalLen = 0;
  const segLens: number[] = [];
  for (let i = 0; i < samplePts.length - 1; i++) {
    const len = Math.hypot(
      samplePts[i + 1].x - samplePts[i].x,
      samplePts[i + 1].y - samplePts[i].y,
    );
    segLens.push(len);
    totalLen += len;
  }
  if (totalLen < 1e-4) return samplePts[0];
  const half = totalLen / 2;
  let acc = 0;
  for (let i = 0; i < segLens.length; i++) {
    const len = segLens[i];
    if (acc + len >= half) {
      const t = len > 0 ? (half - acc) / len : 0.5;
      return {
        x: samplePts[i].x + (samplePts[i + 1].x - samplePts[i].x) * t,
        y: samplePts[i].y + (samplePts[i + 1].y - samplePts[i].y) * t,
      };
    }
    acc += len;
  }
  return samplePts[Math.floor(samplePts.length / 2)];
}

/** Distance squared from point `p` to segment `[a, b]`. */
function distSqToSegment(p: LinePoint, a: LinePoint, b: LinePoint): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-6) {
    const dx = p.x - a.x;
    const dy = p.y - a.y;
    return dx * dx + dy * dy;
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / lenSq));
  const projX = a.x + t * vx;
  const projY = a.y + t * vy;
  const dx = p.x - projX;
  const dy = p.y - projY;
  return dx * dx + dy * dy;
}

/** Insert a new interior waypoint into the nearest segment of `fullPoints = [start, ...wps, end]`. */
export function insertWaypointOnNearestSegment(
  fullPoints: LinePoint[],
  target: LinePoint,
): LinePoint[] {
  const existingInterior = fullPoints.slice(1, -1);
  if (fullPoints.length < 2) return [target];
  let bestSegIdx = 0;
  let bestDistSq = Infinity;
  for (let i = 0; i < fullPoints.length - 1; i++) {
    const dSq = distSqToSegment(target, fullPoints[i], fullPoints[i + 1]);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestSegIdx = i;
    }
  }
  const next = [...existingInterior];
  next.splice(bestSegIdx, 0, {
    x: Math.round(target.x * 10) / 10,
    y: Math.round(target.y * 10) / 10,
  });
  return next;
}

export interface NormalizedLineBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  localStart: LinePoint;
  localEnd: LinePoint;
  localMid: LinePoint | null;
}

export interface NormalizedMultiPointLineBounds extends NormalizedLineBounds {
  localWaypoints: LinePoint[];
}

/**
 * Normalize absolute start, end, and zero or more interior waypoints into a
 * compact bounding box enclosing all points, curve extrema, and handles.
 */
export function normalizeMultiPointLineBounds(
  absStart: LinePoint,
  absEnd: LinePoint,
  absWaypoints: LinePoint[],
  mode: DiagramLineBendMode = 'polyline',
  pad = 22,
): NormalizedMultiPointLineBounds {
  const effectiveWps = collapseWaypointsForMode(absWaypoints, mode);
  const pts: LinePoint[] = [absStart, absEnd, ...effectiveWps];
  if ((mode === 'curve' || mode === 'arc') && effectiveWps.length === 1) {
    pts.push(quadraticControlFromMidpoint(absStart, absEnd, effectiveWps[0]));
  } else if (mode === 'curve' && effectiveWps.length >= 2) {
    const full = [absStart, ...effectiveWps, absEnd];
    for (let i = 0; i < full.length - 1; i++) {
      const { c1, c2 } = catmullControls(full, i);
      pts.push(c1, c2);
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const rawW = maxX - minX + pad * 2;
  const rawH = maxY - minY + pad * 2;
  const width = Math.max(44, Math.round(rawW));
  const height = Math.max(44, Math.round(rawH));
  const extraX = (width - rawW) / 2;
  const extraY = (height - rawH) / 2;

  const boxX = Math.round(minX - pad - extraX);
  const boxY = Math.round(minY - pad - extraY);

  const toLocal = (p: LinePoint): LinePoint => ({
    x: Math.round((p.x - boxX) * 10) / 10,
    y: Math.round((p.y - boxY) * 10) / 10,
  });

  const localWaypoints = effectiveWps.map(toLocal);

  return {
    x: boxX,
    y: boxY,
    width,
    height,
    localStart: toLocal(absStart),
    localEnd: toLocal(absEnd),
    localMid: localWaypoints[0] ?? null,
    localWaypoints,
  };
}

/**
 * Legacy single-midpoint helper delegating to `normalizeMultiPointLineBounds`
 * so existing callers behave identically.
 */
export function normalizeLineBounds(
  absStart: LinePoint,
  absEnd: LinePoint,
  absMid: LinePoint | null,
  pad = 22,
): NormalizedLineBounds {
  const res = normalizeMultiPointLineBounds(
    absStart,
    absEnd,
    absMid ? [absMid] : [],
    'curve',
    pad,
  );
  return {
    x: res.x,
    y: res.y,
    width: res.width,
    height: res.height,
    localStart: res.localStart,
    localEnd: res.localEnd,
    localMid: res.localMid,
  };
}

/** Snap `target` relative to `origin` in `snapDeg` (default 15°) steps. */
export function snapAnglePoint(
  origin: LinePoint,
  target: LinePoint,
  snapDeg = 15,
): LinePoint {
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return target;
  const rad = Math.atan2(dy, dx);
  const step = (snapDeg * Math.PI) / 180;
  const snapped = Math.round(rad / step) * step;
  return {
    x: origin.x + dist * Math.cos(snapped),
    y: origin.y + dist * Math.sin(snapped),
  };
}
