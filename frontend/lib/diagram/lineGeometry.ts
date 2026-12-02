import type {
  DiagramEdgeMarkerKind,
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
        markerStart: 'none',
        markerEnd: 'none',
        strokePattern: 'solid',
      };
    case 'arrow.dashed_right':
      return {
        start: { x: padX, y: cy },
        end: { x: w - padX, y: cy },
        mid: null,
        markerStart: 'none',
        markerEnd: 'arrowclosed',
        strokePattern: 'dashed',
      };
    case 'arrow.left':
      return {
        start: { x: w - padX, y: cy },
        end: { x: padX, y: cy },
        mid: null,
        markerStart: 'none',
        markerEnd: 'arrow',
        strokePattern: 'solid',
      };
    case 'arrow.up':
      return {
        start: { x: cx, y: h - padY },
        end: { x: cx, y: padY },
        mid: null,
        markerStart: 'none',
        markerEnd: 'arrow',
        strokePattern: 'solid',
      };
    case 'arrow.down':
      return {
        start: { x: cx, y: padY },
        end: { x: cx, y: h - padY },
        mid: null,
        markerStart: 'none',
        markerEnd: 'arrow',
        strokePattern: 'solid',
      };
    case 'arrow.bidirectional':
      return {
        start: { x: padX, y: cy },
        end: { x: w - padX, y: cy },
        mid: null,
        markerStart: 'arrow',
        markerEnd: 'arrow',
        strokePattern: 'solid',
      };
    case 'arrow.bidirectional_v':
      return {
        start: { x: cx, y: padY },
        end: { x: cx, y: h - padY },
        mid: null,
        markerStart: 'arrow',
        markerEnd: 'arrow',
        strokePattern: 'solid',
      };
    case 'arrow.filled_right':
      return {
        start: { x: padX, y: cy },
        end: { x: w - padX, y: cy },
        mid: null,
        markerStart: 'none',
        markerEnd: 'arrowclosed',
        strokePattern: 'solid',
      };
    case 'arrow.curved_right':
      return {
        start: { x: padX, y: h * 0.72 },
        end: { x: w - padX, y: h * 0.34 },
        mid: { x: w * 0.46, y: h * 0.22 },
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
  return {
    start: sp?.lineStart ?? base.start,
    end: sp?.lineEnd ?? base.end,
    mid: sp?.lineControl === undefined ? base.mid : sp.lineControl,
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

export interface NormalizedLineBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  localStart: LinePoint;
  localEnd: LinePoint;
  localMid: LinePoint | null;
}

/**
 * Normalize absolute start, end, and optional curve midpoint into a compact
 * canvas bounding box with padding for arrowheads and handles.
 */
export function normalizeLineBounds(
  absStart: LinePoint,
  absEnd: LinePoint,
  absMid: LinePoint | null,
  pad = 22,
): NormalizedLineBounds {
  const pts: LinePoint[] = [absStart, absEnd];
  if (absMid) {
    pts.push(absMid);
    pts.push(quadraticControlFromMidpoint(absStart, absEnd, absMid));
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

  return {
    x: boxX,
    y: boxY,
    width,
    height,
    localStart: {
      x: Math.round((absStart.x - boxX) * 10) / 10,
      y: Math.round((absStart.y - boxY) * 10) / 10,
    },
    localEnd: {
      x: Math.round((absEnd.x - boxX) * 10) / 10,
      y: Math.round((absEnd.y - boxY) * 10) / 10,
    },
    localMid: absMid
      ? {
          x: Math.round((absMid.x - boxX) * 10) / 10,
          y: Math.round((absMid.y - boxY) * 10) / 10,
        }
      : null,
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
