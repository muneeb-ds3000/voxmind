import { useSyncExternalStore } from 'react';

import type { NormalizedPort } from './types';

export interface MeasuredSvgContour {
  mainPorts: NormalizedPort[];
  perimeterPorts: NormalizedPort[];
  viewBox: [number, number, number, number];
  contentBox: [number, number, number, number];
}

const contourCache = new Map<string, MeasuredSvgContour>();
const listeners = new Set<() => void>();
let contourVersion = 0;

function notifyListenersSoon(): void {
  queueMicrotask(() => {
    listeners.forEach((cb) => cb());
  });
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function getSnapshot(): number {
  return contourVersion;
}

function getServerSnapshot(): number {
  return 0;
}

/**
 * Subscribe to asynchronous SVG contour measurement completions so DiagramNode
 * updates port positions cleanly without synchronous setState-in-effect warnings.
 */
export function useSvgContourVersion(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export function getCachedSvgContour(key: string): MeasuredSvgContour | undefined {
  return contourCache.get(key);
}

export function parseViewBox(
  vb?: string | null,
): [number, number, number, number] | null {
  if (!vb) return null;
  const parts = vb
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  if (parts[2] <= 0 || parts[3] <= 0) return null;
  return [parts[0], parts[1], parts[2], parts[3]];
}

interface SamplePt {
  x: number;
  y: number;
}

function isElementVisible(el: SVGGeometryElement): boolean {
  if (el.closest('defs, clipPath, mask, marker, symbol')) return false;
  const display = el.getAttribute('display');
  if (display === 'none') return false;
  const visibility = el.getAttribute('visibility');
  if (visibility === 'hidden' || visibility === 'collapse') return false;
  const op = el.getAttribute('opacity');
  if (op === '0') return false;

  const fill = (el.getAttribute('fill') || '').trim().toLowerCase();
  const stroke = (el.getAttribute('stroke') || '').trim().toLowerCase();
  if (fill === 'none' && (!stroke || stroke === 'none' || stroke === 'transparent')) {
    return false;
  }
  if (fill === 'transparent' && (!stroke || stroke === 'none' || stroke === 'transparent')) {
    return false;
  }
  return true;
}

/**
 * Sample visible geometry primitives of a rendered `<svg>` into its own root `viewBox`
 * coordinates (`[vx, vy, vw, vh]`) and derive outer-hull cardinal (`n/e/s/w`) and
 * perimeter ports directly along the real drawn silhouette.
 */
export function ensureSvgContourMeasured(
  key: string,
  svgEl: SVGSVGElement | null,
  viewBoxStr?: string | null,
): boolean {
  if (!key || contourCache.has(key) || !svgEl || typeof window === 'undefined') {
    return false;
  }

  let vb = parseViewBox(viewBoxStr);
  if (!vb && svgEl.viewBox?.baseVal && svgEl.viewBox.baseVal.width > 0 && svgEl.viewBox.baseVal.height > 0) {
    const b = svgEl.viewBox.baseVal;
    vb = [b.x, b.y, b.width, b.height];
  }
  if (!vb) return false;
  const [vx, vy, vw, vh] = vb;

  const rawGeoms = Array.from(
    svgEl.querySelectorAll('path, rect, circle, ellipse, polygon, polyline, line'),
  ) as SVGGeometryElement[];

  let rootInvCtm: DOMMatrix | null = null;
  try {
    const rootCtm = typeof svgEl.getCTM === 'function' ? svgEl.getCTM() : null;
    if (rootCtm) rootInvCtm = rootCtm.inverse();
  } catch {
    rootInvCtm = null;
  }

  const perimItems: Array<{ el: SVGGeometryElement; len: number; toRoot: DOMMatrix | null }> = [];
  let totalLen = 0;

  for (const el of rawGeoms) {
    if (!isElementVisible(el)) continue;
    if (typeof el.getTotalLength !== 'function' || typeof el.getPointAtLength !== 'function') {
      continue;
    }
    try {
      const len = el.getTotalLength();
      if (!Number.isFinite(len) || len <= 0.5) continue;
      let toRoot: DOMMatrix | null = null;
      if (rootInvCtm && typeof el.getCTM === 'function') {
        const elCtm = el.getCTM();
        if (elCtm) {
          toRoot = rootInvCtm.multiply(elCtm);
        }
      }
      perimItems.push({ el, len, toRoot });
      totalLen += len;
    } catch {
      // Ignore unmeasurable geometry elements (e.g. happy-dom / empty path)
    }
  }

  if (perimItems.length === 0 || totalLen <= 0.5) {
    return false;
  }

  const samples: SamplePt[] = [];
  const targetTotalSamples = 200;
  const minXBound = vx - vw * 0.05;
  const maxXBound = vx + vw * 1.05;
  const minYBound = vy - vh * 0.05;
  const maxYBound = vy + vh * 1.05;

  for (const item of perimItems) {
    const count = Math.max(
      12,
      Math.min(72, Math.round((item.len / totalLen) * targetTotalSamples)),
    );
    for (let i = 0; i < count; i++) {
      try {
        const pt = item.el.getPointAtLength((i / count) * item.len);
        let px = pt.x;
        let py = pt.y;
        if (item.toRoot) {
          px = item.toRoot.a * pt.x + item.toRoot.c * pt.y + item.toRoot.e;
          py = item.toRoot.b * pt.x + item.toRoot.d * pt.y + item.toRoot.f;
        }
        if (
          Number.isFinite(px) &&
          Number.isFinite(py) &&
          px >= minXBound &&
          px <= maxXBound &&
          py >= minYBound &&
          py <= maxYBound
        ) {
          samples.push({ x: px, y: py });
        }
      } catch {
        // Ignore single sample read errors
      }
    }
  }

  if (samples.length < 4) return false;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of samples) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const bw = Math.max(1e-3, maxX - minX);
  const bh = Math.max(1e-3, maxY - minY);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const toNorm = (pt: SamplePt) => ({
    x: clamp01((pt.x - vx) / vw),
    y: clamp01((pt.y - vy) / vh),
  });

  const pickExtreme = (
    axis: 'x' | 'y',
    dir: 'min' | 'max',
    coordTarget: number,
    span: number,
    fallback: SamplePt,
  ): SamplePt => {
    const ortho: 'x' | 'y' = axis === 'x' ? 'y' : 'x';
    for (const bandFrac of [0.1, 0.25]) {
      const band = span * bandFrac;
      let best: SamplePt | null = null;
      let bestScore = dir === 'min' ? Infinity : -Infinity;
      for (const s of samples) {
        if (Math.abs(s[ortho] - coordTarget) > band) continue;
        if (dir === 'min' ? s[axis] < bestScore : s[axis] > bestScore) {
          bestScore = s[axis];
          best = s;
        }
      }
      if (best) return best;
    }
    let nearest = fallback;
    let bestD = Infinity;
    for (const s of samples) {
      const d = Math.hypot(s.x - fallback.x, s.y - fallback.y);
      if (d < bestD) {
        bestD = d;
        nearest = s;
      }
    }
    return nearest;
  };

  const nPt = pickExtreme('y', 'min', cx, bw, { x: cx, y: minY });
  const sPt = pickExtreme('y', 'max', cx, bw, { x: cx, y: maxY });
  const wPt = pickExtreme('x', 'min', cy, bh, { x: minX, y: cy });
  const ePt = pickExtreme('x', 'max', cy, bh, { x: maxX, y: cy });

  const mainPorts: NormalizedPort[] = [
    { id: 'n', ...toNorm(nPt), side: 'top' },
    { id: 'e', ...toNorm(ePt), side: 'right' },
    { id: 's', ...toNorm(sPt), side: 'bottom' },
    { id: 'w', ...toNorm(wPt), side: 'left' },
  ];

  const perimeterPorts: NormalizedPort[] = [];
  const probes = [0.16, 0.33, 0.67, 0.84];

  probes.forEach((t, idx) => {
    const px = minX + bw * t;
    const py = minY + bh * t;

    const topPt = pickExtreme('y', 'min', px, bw * 0.8, { x: px, y: minY });
    const botPt = pickExtreme('y', 'max', px, bw * 0.8, { x: px, y: maxY });
    const leftPt = pickExtreme('x', 'min', py, bh * 0.8, { x: minX, y: py });
    const rightPt = pickExtreme('x', 'max', py, bh * 0.8, { x: maxX, y: py });

    perimeterPorts.push({ id: `top-s${idx + 1}`, ...toNorm(topPt), side: 'top' });
    perimeterPorts.push({ id: `bottom-s${idx + 1}`, ...toNorm(botPt), side: 'bottom' });
    perimeterPorts.push({ id: `left-s${idx + 1}`, ...toNorm(leftPt), side: 'left' });
    perimeterPorts.push({ id: `right-s${idx + 1}`, ...toNorm(rightPt), side: 'right' });
  });

  contourCache.set(key, {
    mainPorts,
    perimeterPorts,
    viewBox: vb,
    contentBox: [
      clamp01((minX - vx) / vw),
      clamp01((minY - vy) / vh),
      clamp01(bw / vw),
      clamp01(bh / vh),
    ],
  });
  contourVersion += 1;
  notifyListenersSoon();
  return true;
}
