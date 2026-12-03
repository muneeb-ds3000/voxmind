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
        bendMode: 'curve',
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
        markerStart: 'none',
        markerEnd: 'arrow',
        strokePattern: 'solid',
      };
  }
}

export function resolveLineGeometry(
  shapeId: string,
  width: number,
  height: number,
  sp?: DiagramNodeStyleProps,
): ResolvedLineGeometry {
  const base = defaultLineGeometryForShape(shapeId, width, height);
  const resolvedMid = sp?.lineControl === undefined ? base.mid : sp.lineControl;
  const resolvedWaypoints =
    sp?.lineWaypoints !== undefined
      ? sp.lineWaypoints
      : resolvedMid
        ? [resolvedMid]
        : [];
  const resolvedBendMode: DiagramLineBendMode =
    sp?.lineBendMode ??
    (sp?.lineWaypoints === undefined && sp?.lineControl ? 'curve' : base.bendMode);

  return {
    start: sp?.lineStart ?? base.start,
    end: sp?.lineEnd ?? base.end,
    mid: resolvedWaypoints[0] ?? resolvedMid,
    waypoints: resolvedWaypoints,
    bendMode: resolvedBendMode,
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

/**
 * Build an SVG `<path>` `d` string from ordered control vertices (`[start, ...waypoints, end]`)
 * supporting crisp angular `'polyline'` segments or smooth interpolating `'curve'` splines.
 */
export function buildLinePath(
  points: LinePoint[],
  mode: DiagramLineBendMode = 'polyline',
): string {
  if (points.length < 2) return '';
  const r = (v: number) => Math.round(v * 100) / 100;
  if (points.length === 2) {
    return `M ${r(points[0].x)} ${r(points[0].y)} L ${r(points[1].x)} ${r(points[1].y)}`;
  }

  if (mode === 'polyline') {
    const segs = points
      .slice(1)
      .map((p) => `L ${r(p.x)} ${r(p.y)}`)
      .join(' ');
    return `M ${r(points[0].x)} ${r(points[0].y)} ${segs}`;
  }

  if (points.length === 3) {
    const ctrl = quadraticControlFromMidpoint(points[0], points[2], points[1]);
    return `M ${r(points[0].x)} ${r(points[0].y)} Q ${r(ctrl.x)} ${r(ctrl.y)} ${r(points[2].x)} ${r(points[2].y)}`;
  }

  // Smooth Catmull-Rom -> cubic Bezier passing through every waypoint
  const parts: string[] = [`M ${r(points[0].x)} ${r(points[0].y)}`];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    parts.push(`C ${r(c1x)} ${r(c1y)}, ${r(c2x)} ${r(c2y)}, ${r(p2.x)} ${r(p2.y)}`);
  }
  return parts.join(' ');
}

/** Return midpoint `(P[i] + P[i+1]) / 2` for every consecutive segment in `points`. */
export function computeSegmentMidpoints(points: LinePoint[]): LinePoint[] {
  const out: LinePoint[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    out.push({
      x: (points[i].x + points[i + 1].x) / 2,
      y: (points[i].y + points[i + 1].y) / 2,
    });
  }
  return out;
}

/** Arc-length midpoint along a multi-point polyline, ideal for anchoring line labels. */
export function computePolylineLabelAnchor(points: LinePoint[]): LinePoint {
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length === 1) return points[0];
  let totalLen = 0;
  const segLens: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const len = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
    segLens.push(len);
    totalLen += len;
  }
  if (totalLen < 1e-4) return points[0];
  const half = totalLen / 2;
  let acc = 0;
  for (let i = 0; i < segLens.length; i++) {
    const len = segLens[i];
    if (acc + len >= half) {
      const t = len > 0 ? (half - acc) / len : 0.5;
      return {
        x: points[i].x + (points[i + 1].x - points[i].x) * t,
        y: points[i].y + (points[i + 1].y - points[i].y) * t,
      };
    }
    acc += len;
  }
  return points[Math.floor(points.length / 2)];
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
  const pts: LinePoint[] = [absStart, absEnd, ...absWaypoints];
  if (mode === 'curve' && absWaypoints.length === 1) {
    pts.push(quadraticControlFromMidpoint(absStart, absEnd, absWaypoints[0]));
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

  const localWaypoints = absWaypoints.map(toLocal);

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
