import type { DiagramCanvasBackground } from '../api/endpoints';
import { computeFixedGridLayers, MAJOR_GRID_GAP, MINOR_GRID_GAP } from './cartesianGrid';

export const DEFAULT_CANVAS_BACKGROUND: DiagramCanvasBackground = {
  enabled: true,
  mode: 'grid',
};

export interface CanvasBgPreset {
  id: string;
  label: string;
  color?: string;
  swatch: string;
}

export const CANVAS_BG_PRESETS: readonly CanvasBgPreset[] = [
  { id: 'auto', label: 'Theme Auto', color: undefined, swatch: 'auto' },
  { id: 'white', label: 'Pure White', color: '#ffffff', swatch: '#ffffff' },
  { id: 'paper', label: 'Warm Paper', color: '#fffdf7', swatch: '#fffdf7' },
  { id: 'slate-light', label: 'Soft Gray', color: '#f1f5f9', swatch: '#f1f5f9' },
  { id: 'slate-dark', label: 'Dark Slate', color: '#0f141b', swatch: '#0f141b' },
  { id: 'midnight', label: 'Midnight', color: '#07090d', swatch: '#07090d' },
] as const;

export const CANVAS_LIGHT_TOKEN_OVERRIDES: Record<string, string> = {
  '--paper': '#FFFDF7',
  '--card': '#FFFFFF',
  '--paper-alt': '#FBFDFF',
  '--line': '#EFEAE0',
  '--ink': '#2A2A32',
  '--muted': '#7A7A85',
  '--blue': '#4D96FF',
  '--blue-ink': '#1F62D6',
  '--blue-wash': '#EEF5FF',
  '--mint': '#63C89B',
  '--mint-ink': '#1F8A5F',
  '--mint-wash': '#E9F8F0',
  '--sunny': '#FFD23F',
  '--sunny-wash': '#FFF9E9',
  '--amber-ink': '#A16207',
  '--coral': '#FF6B6B',
  '--coral-ink': '#D6455B',
  '--coral-wash': '#FFEFEF',
  '--color-paper': '#FFFDF7',
  '--color-card': '#FFFFFF',
  '--color-paper-alt': '#FBFDFF',
  '--color-line': '#EFEAE0',
  '--color-ink': '#2A2A32',
  '--color-muted': '#7A7A85',
  '--color-blue': '#4D96FF',
  '--color-mint': '#63C89B',
  '--color-sunny': '#FFD23F',
  '--color-coral': '#FF6B6B',
  '--vm-shape-shadow':
    'drop-shadow(0 6px 12px rgba(15, 23, 42, 0.24)) drop-shadow(0 2px 4px rgba(15, 23, 42, 0.14))',
};

export const CANVAS_DARK_TOKEN_OVERRIDES: Record<string, string> = {
  '--paper': '#0F141B',
  '--card': '#1C2430',
  '--paper-alt': '#171E28',
  '--line': '#2C3748',
  '--ink': '#E8EDF4',
  '--muted': '#98A5B8',
  '--blue': '#60A5FA',
  '--blue-ink': '#93C5FD',
  '--blue-wash': '#1A2B45',
  '--mint': '#34D399',
  '--mint-ink': '#6EE7B7',
  '--mint-wash': '#143329',
  '--sunny': '#FBBF24',
  '--sunny-wash': '#382B14',
  '--amber-ink': '#FCD34D',
  '--coral': '#F87171',
  '--coral-ink': '#FCA5A5',
  '--coral-wash': '#3D1A1F',
  '--color-paper': '#0F141B',
  '--color-card': '#1C2430',
  '--color-paper-alt': '#171E28',
  '--color-line': '#2C3748',
  '--color-ink': '#E8EDF4',
  '--color-muted': '#98A5B8',
  '--color-blue': '#60A5FA',
  '--color-mint': '#34D399',
  '--color-sunny': '#FBBF24',
  '--color-coral': '#F87171',
  '--vm-shape-shadow':
    'drop-shadow(0 8px 18px rgba(0, 0, 0, 0.88)) drop-shadow(0 0 10px rgba(96, 165, 250, 0.28))',
};

export const DIAGRAM_THEME_VAR_NAMES = Object.keys(CANVAS_LIGHT_TOKEN_OVERRIDES);

export function isHexColorDark(hex?: string | null): boolean | null {
  if (!hex) return null;
  const clean = hex.trim();
  const match = clean.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  if (!match) return null;
  const raw = match[1];
  const full =
    raw.length === 3
      ? `${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`
      : raw;
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  // Perceived luminance threshold (~140 / 255 keeps mid-darks readable with light text)
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  return luminance < 140;
}

export interface EffectiveCanvasSurface {
  enabled: boolean;
  mode: 'grid' | 'solid';
  isDarkCanvas: boolean;
  surfaceColor: string;
}

export function resolveEffectiveCanvasSurface(
  bg: DiagramCanvasBackground | null | undefined,
  appIsDark: boolean,
): EffectiveCanvasSurface {
  const normalized: DiagramCanvasBackground = bg ?? DEFAULT_CANVAS_BACKGROUND;
  if (!normalized.enabled) {
    return {
      enabled: false,
      mode: normalized.mode ?? 'grid',
      isDarkCanvas: appIsDark,
      surfaceColor: 'transparent',
    };
  }
  const explicitColor = normalized.color?.trim() || '';
  if (explicitColor) {
    return {
      enabled: true,
      mode: normalized.mode === 'solid' ? 'solid' : 'grid',
      isDarkCanvas: isHexColorDark(explicitColor) ?? appIsDark,
      surfaceColor: explicitColor,
    };
  }
  return {
    enabled: true,
    mode: normalized.mode === 'solid' ? 'solid' : 'grid',
    isDarkCanvas: appIsDark,
    surfaceColor: appIsDark ? '#0f141b' : '#fffdf7',
  };
}

/**
 * Find a balanced `var(--name[, fallback])` occurrence starting at `var(` and return its end index + parts.
 */
function findNextCssVarCall(
  input: string,
  fromIndex: number,
): { start: number; end: number; name: string; fallback?: string } | null {
  const start = input.indexOf('var(', fromIndex);
  if (start === -1) return null;
  let depth = 1;
  let i = start + 4;
  let commaIdx = -1;
  while (i < input.length && depth > 0) {
    const ch = input[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (ch === ',' && depth === 1 && commaIdx === -1) commaIdx = i;
    i += 1;
  }
  if (depth !== 0) return null;
  const innerEnd = i - 1;
  const rawName = (commaIdx === -1 ? input.slice(start + 4, innerEnd) : input.slice(start + 4, commaIdx)).trim();
  const fallback = commaIdx === -1 ? undefined : input.slice(commaIdx + 1, innerEnd).trim();
  return { start, end: i, name: rawName, fallback };
}

/**
 * Resolve all CSS `var(--name[, fallback])` calls in a CSS value or XML attribute string.
 */
export function resolveCssVarExpression(
  value: string,
  lookup: (varName: string) => string | undefined,
  depth = 0,
): string {
  if (!value || !value.includes('var(') || depth > 6) return value;
  let out = '';
  let cursor = 0;
  while (cursor < value.length) {
    const match = findNextCssVarCall(value, cursor);
    if (!match) {
      out += value.slice(cursor);
      break;
    }
    out += value.slice(cursor, match.start);
    const lookedUp = match.name.startsWith('--') ? lookup(match.name)?.trim() : undefined;
    const candidate = lookedUp || match.fallback || '';
    const resolved = candidate
      ? resolveCssVarExpression(candidate, lookup, depth + 1)
      : value.slice(match.start, match.end);
    out += resolved;
    cursor = match.end;
  }
  return out;
}

/**
 * Resolve all CSS `var(--...)` references inside an exported SVG XML document string,
 * and inject concrete `:root` / `svg` CSS variable definitions for embedded HTML labels.
 */
export function resolveSvgCssVars(
  svgMarkup: string,
  varMap: Record<string, string>,
  fallbackOverrides?: Record<string, string>,
): string {
  const lookup = (varName: string): string | undefined => {
    const direct = varMap[varName]?.trim();
    if (direct) return direct;
    const fb = fallbackOverrides?.[varName]?.trim();
    return fb || undefined;
  };

  let resolved = resolveCssVarExpression(svgMarkup, lookup, 0);

  const mergedVars: Record<string, string> = {
    ...(fallbackOverrides ?? {}),
    ...varMap,
  };
  const cssVarDecls = Object.entries(mergedVars)
    .filter(([k, v]) => k.startsWith('--') && Boolean(v?.trim()))
    .map(([k, v]) => `${k}: ${resolveCssVarExpression(v, lookup, 0)};`)
    .join(' ');

  if (cssVarDecls) {
    const styleBlock = `<style data-vm-export-vars="true">:root, svg { ${cssVarDecls} }</style>`;
    const openMatch = resolved.match(/<svg\b[^>]*>/i);
    if (openMatch && openMatch.index !== undefined) {
      const insertAt = openMatch.index + openMatch[0].length;
      resolved = `${resolved.slice(0, insertAt)}${styleBlock}${resolved.slice(insertAt)}`;
    }
  }
  return resolved;
}

/**
 * Temporarily inline computed CSS custom properties (`--vm-node-fill`, `--card`, `--muted`, etc.)
 * inside SVG presentation & inline style attributes of `rootEl` before `toSvg` serialization.
 * Returns a synchronous `restore()` callback that reverts every mutation cleanly.
 */
export function inlineElementSvgCssVars(
  rootEl: Element,
  fallbackOverrides?: Record<string, string>,
): () => void {
  const restores: Array<() => void> = [];
  const SVG_ATTRS = ['fill', 'stroke', 'stop-color', 'flood-color', 'color', 'style'] as const;

  const elements: Element[] = [rootEl, ...Array.from(rootEl.querySelectorAll('*'))];
  for (const el of elements) {
    const isSvg = el instanceof SVGElement;
    const styleAttr = el.getAttribute('style');
    const hasVarAttr =
      (isSvg && SVG_ATTRS.some((attr) => Boolean(el.getAttribute(attr)?.includes('var(')))) ||
      Boolean(styleAttr?.includes('var('));
    if (!hasVarAttr) continue;

    const cs = window.getComputedStyle(el);
    const lookup = (varName: string): string | undefined => {
      const local = cs.getPropertyValue(varName)?.trim();
      if (local) return local;
      return fallbackOverrides?.[varName]?.trim() || undefined;
    };

    const attrsToCheck = isSvg ? SVG_ATTRS : (['style'] as const);
    for (const attr of attrsToCheck) {
      const orig = el.getAttribute(attr);
      if (!orig || !orig.includes('var(')) continue;
      const next = resolveCssVarExpression(orig, lookup, 0);
      if (next !== orig) {
        el.setAttribute(attr, next);
        restores.push(() => el.setAttribute(attr, orig));
      }
    }
  }

  return () => {
    for (let i = restores.length - 1; i >= 0; i -= 1) {
      restores[i]();
    }
  };
}

/**
 * Inject transparent, solid-color, or vector 4x4 Cartesian grid background
 * directly into an exported SVG string.
 */
export function injectExportBackground(
  svgMarkup: string,
  opts: {
    width: number;
    height: number;
    background: DiagramCanvasBackground;
    isDarkCanvas: boolean;
    surfaceColor: string;
    viewport?: { x: number; y: number; zoom: number };
  },
): string {
  const openMatch = svgMarkup.match(/<svg\b[^>]*>/i);
  if (!openMatch || openMatch.index === undefined) return svgMarkup;

  const openTag = openMatch[0];
  let cleanedSvg = svgMarkup;
  if (!opts.background.enabled) {
    // Strip any background-color on the root <svg> style so export stays pure alpha transparent
    const cleanedTag = openTag.replace(/background-color\s*:\s*[^;"']+;?/gi, '');
    cleanedSvg =
      svgMarkup.slice(0, openMatch.index) +
      cleanedTag +
      svgMarkup.slice(openMatch.index + openTag.length);
    return cleanedSvg;
  }

  const w = Math.max(1, Math.round(opts.width));
  const h = Math.max(1, Math.round(opts.height));
  const insertPos = openMatch.index + openTag.length;
  const fill = opts.surfaceColor && opts.surfaceColor !== 'transparent'
    ? opts.surfaceColor
    : opts.isDarkCanvas
      ? '#0f141b'
      : '#fffdf7';

  if (opts.background.mode === 'solid') {
    const solidLayer = `<rect data-vm-export-bg="solid" x="0" y="0" width="${w}" height="${h}" fill="${fill}" />`;
    return `${cleanedSvg.slice(0, insertPos)}${solidLayer}${cleanedSvg.slice(insertPos)}`;
  }

  // Exact vector 4x4 Cartesian grid matching `CartesianGridBackground.tsx`
  const vp = opts.viewport ?? { x: 0, y: 0, zoom: 1 };
  const zoom = Math.max(0.05, vp.zoom || 1);
  const layers = computeFixedGridLayers(zoom);
  const minorLayer = layers[0];
  const majorLayer = layers[1];
  const rgb = opts.isDarkCanvas ? '148, 163, 184' : '100, 116, 139';
  const minorOpacity = minorLayer ? Number((minorLayer.opacity * (opts.isDarkCanvas ? 0.085 : 0.115)).toFixed(3)) : 0;
  const majorOpacity = majorLayer ? Number((majorLayer.opacity * (opts.isDarkCanvas ? 0.21 : 0.26)).toFixed(3)) : 0.22;

  const minorGap = MINOR_GRID_GAP * zoom;
  const majorGap = MAJOR_GRID_GAP * zoom;
  const patX = vp.x;
  const patY = vp.y;

  const gridDefs = [
    `<defs data-vm-export-bg="grid-defs">`,
    minorOpacity > 0.005
      ? `<pattern id="vm-export-grid-minor" width="${minorGap}" height="${minorGap}" x="${patX}" y="${patY}" patternUnits="userSpaceOnUse"><path d="M ${minorGap} 0 L 0 0 0 ${minorGap}" fill="none" stroke="rgba(${rgb}, ${minorOpacity})" stroke-width="${minorLayer?.lineWidth ?? 0.65}" /></pattern>`
      : '',
    majorOpacity > 0.005
      ? `<pattern id="vm-export-grid-major" width="${majorGap}" height="${majorGap}" x="${patX}" y="${patY}" patternUnits="userSpaceOnUse"><path d="M ${majorGap} 0 L 0 0 0 ${majorGap}" fill="none" stroke="rgba(${rgb}, ${majorOpacity})" stroke-width="${majorLayer?.lineWidth ?? 1.05}" /></pattern>`
      : '',
    `</defs>`,
  ].join('');

  const gridRects = [
    `<rect data-vm-export-bg="base" x="0" y="0" width="${w}" height="${h}" fill="${fill}" />`,
    minorOpacity > 0.005
      ? `<rect data-vm-export-bg="grid-minor" x="0" y="0" width="${w}" height="${h}" fill="url(#vm-export-grid-minor)" />`
      : '',
    majorOpacity > 0.005
      ? `<rect data-vm-export-bg="grid-major" x="0" y="0" width="${w}" height="${h}" fill="url(#vm-export-grid-major)" />`
      : '',
  ].join('');

  return `${cleanedSvg.slice(0, insertPos)}${gridDefs}${gridRects}${cleanedSvg.slice(insertPos)}`;
}

/**
 * Filter helper for `html-to-image` that strips interactive resize handles, ports,
 * rotation buttons, and UI-only badges from captured exports.
 */
export function exportNodeFilter(dom: HTMLElement): boolean {
  if (!(dom instanceof Element)) return true;
  if (
    dom.classList.contains('react-flow__handle') ||
    dom.classList.contains('vm-resize-handle') ||
    dom.classList.contains('vm-resize-line') ||
    dom.classList.contains('vm-rotate-handle') ||
    dom.getAttribute('data-export-ignore') === 'true'
  ) {
    return false;
  }
  return true;
}

export function extractSvgFromDataUrl(dataUrl: string): string {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return dataUrl;
  const header = dataUrl.slice(0, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  if (header.includes(';base64')) {
    return atob(body);
  }
  return decodeURIComponent(body);
}

export function svgMarkupToDataUrl(svgMarkup: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
}

export async function svgMarkupToPngBlob(
  svgMarkup: string,
  width: number,
  height: number,
  pixelRatio = 2,
): Promise<Blob> {
  const svgUrl = svgMarkupToDataUrl(svgMarkup);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Failed to decode SVG for PNG export'));
    el.src = svgUrl;
  });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * pixelRatio));
  canvas.height = Math.max(1, Math.round(height * pixelRatio));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.scale(pixelRatio, pixelRatio);
  ctx.drawImage(img, 0, 0, width, height);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/png'),
  );
  if (!blob) throw new Error('PNG encoding returned empty blob');
  return blob;
}

export async function svgMarkupToPngDataUrl(
  svgMarkup: string,
  width: number,
  height: number,
  pixelRatio = 2,
): Promise<string> {
  const svgUrl = svgMarkupToDataUrl(svgMarkup);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Failed to decode SVG for PNG export'));
    el.src = svgUrl;
  });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * pixelRatio));
  canvas.height = Math.max(1, Math.round(height * pixelRatio));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.scale(pixelRatio, pixelRatio);
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL('image/png');
}

export function collectComputedThemeVars(rootEl: Element): Record<string, string> {
  const cs = window.getComputedStyle(rootEl);
  const map: Record<string, string> = {};
  for (const varName of DIAGRAM_THEME_VAR_NAMES) {
    const val = cs.getPropertyValue(varName)?.trim();
    if (val) map[varName] = val;
  }
  return map;
}
