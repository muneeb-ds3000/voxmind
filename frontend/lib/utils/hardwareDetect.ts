/**
 * Lightweight client-side hardware classification for pre-auth UI badges.
 *
 * When authenticated, Slide 3 enriches/overrides this with exact telemetry from
 * `GET /api/system/tier`. Before sign-in, WebGL renderer introspection +
 * `navigator.deviceMemory` / `hardwareConcurrency` let VoxMind surface the
 * likely hardware tier immediately without exposing unauthenticated host endpoints.
 */

import { getDesktopBridge } from './apiBaseUrl';

export interface DetectedHardware {
  tier: 'A' | 'B' | 'C';
  gpuLabel: string | null;
  ramGb: number | null;
  vramGb: number | null;
  source: 'backend' | 'desktop' | 'webgl' | 'fallback';
  summary: string;
}

/** Strips ANGLE/Direct3D/hex boilerplate from WebGL UNMASKED_RENDERER strings. */
export function cleanWebGLRenderer(raw: string): string {
  if (!raw) return '';
  let text = raw.trim();

  const angleMatch = text.match(/^ANGLE\s*\((.+)\)$/i);
  if (angleMatch?.[1]) {
    const inner = angleMatch[1].trim();
    const parts = inner.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const vendor = parts[0]!;
      const rest = parts[1]!;
      text = rest.toLowerCase().startsWith(vendor.toLowerCase())
        ? rest
        : `${vendor} ${rest}`;
    } else {
      text = inner;
    }
  }

  text = text
    .replace(/\bDirect3D\d*\b.*$/i, '')
    .replace(/\bD3D\d+\b.*$/i, '')
    .replace(/\bOpenGL\s*(Engine|[\d.]+)?\b.*$/i, '')
    .replace(/\bVulkan\b.*$/i, '')
    .replace(/\bvs_\d+_\d+\b.*$/i, '')
    .replace(/\(0x[0-9a-f]+\)/gi, '')
    .replace(/\(R\)|\(TM\)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return text;
}

const TIER_A_PATTERNS = [
  /\brtx\s*(?:30[6-9]0|40[6-9]0|50[6-9]0)\b/i,
  /\brtx\s*(?:a[456]000|\d{4}\s*ada)\b/i,
  /\brx\s*(?:6800|6900|6950|7800|7900|9070)\b/i,
  /\bapple\s*m[1-5]\s*(?:pro|max|ultra)\b/i,
];

const TIER_B_PATTERNS = [
  /\brtx\s*(?:20[5-8]0|3050|4050|5050)\b/i,
  /\bgtx\s*(?:10[78]0|16[56]0)\b/i,
  /\brx\s*(?:6[67]00|7[67]00)\b/i,
  /\bintel\s*arc\b/i,
  /\bapple\s*m[1-5]\b/i,
];

const INTEGRATED_OR_SOFTWARE_PATTERN =
  /(?:swiftshader|llvmpipe|microsoft basic render|intel.*(?:uhd|hd|iris)|radeon\s+graphics\b)/i;

/** Classifies a client GPU renderer + RAM/CPU hints into Tier A, B, or C. */
export function classifyHardwareClient(
  renderer: string | null,
  deviceMemoryGb: number | null,
  cores: number | null,
  exactHostRamGb: number | null = null,
): DetectedHardware {
  const gpuLabel = renderer ? cleanWebGLRenderer(renderer) || null : null;

  if (typeof exactHostRamGb === 'number' && Number.isFinite(exactHostRamGb) && exactHostRamGb > 0) {
    const tier: 'A' | 'B' | 'C' =
      exactHostRamGb >= 15 ? 'A' : exactHostRamGb >= 7 ? 'B' : 'C';
    const computeLabel =
      gpuLabel && !INTEGRATED_OR_SOFTWARE_PATTERN.test(gpuLabel)
        ? gpuLabel
        : 'CPU Mode';
    return {
      tier,
      gpuLabel,
      ramGb: exactHostRamGb,
      vramGb: null,
      source: 'desktop',
      summary: `${computeLabel} · ${Math.round(exactHostRamGb)} GB RAM`,
    };
  }

  const ramGb =
    typeof deviceMemoryGb === 'number' && Number.isFinite(deviceMemoryGb) && deviceMemoryGb > 0
      ? deviceMemoryGb
      : null;

  let tier: 'A' | 'B' | 'C' = 'C';
  if (gpuLabel && TIER_A_PATTERNS.some((re) => re.test(gpuLabel))) {
    tier = 'A';
  } else if (gpuLabel && INTEGRATED_OR_SOFTWARE_PATTERN.test(gpuLabel)) {
    tier = 'C';
  } else if (gpuLabel && TIER_B_PATTERNS.some((re) => re.test(gpuLabel))) {
    tier = 'B';
  } else if (
    gpuLabel &&
    /(?:nvidia|geforce|quadro|radeon\s+rx|radeon\s+pro)/i.test(gpuLabel) &&
    (ramGb === null || ramGb >= 8) &&
    (cores === null || cores >= 8)
  ) {
    tier = 'B';
  } else if (
    !gpuLabel &&
    ramGb !== null &&
    ramGb >= 16 &&
    cores !== null &&
    cores >= 8
  ) {
    tier = 'B';
  }

  const summaryParts: string[] = [];
  if (gpuLabel && !/swiftshader|basic render/i.test(gpuLabel)) {
    summaryParts.push(gpuLabel);
  } else if (tier === 'C') {
    summaryParts.push(gpuLabel ?? 'CPU Mode');
  }
  if (ramGb !== null) {
    summaryParts.push(`${ramGb} GB RAM`);
  }

  return {
    tier,
    gpuLabel,
    ramGb,
    vramGb: null,
    source: gpuLabel ? 'webgl' : 'fallback',
    summary: summaryParts.join(' · ') || `Tier ${tier} local profile`,
  };
}

/** Reads client WebGL renderer + navigator memory hints safely. */
export function detectClientHardware(): DetectedHardware {
  if (typeof window === 'undefined') {
    return classifyHardwareClient(null, null, null);
  }

  let renderer: string | null = null;
  try {
    const canvas = document.createElement('canvas');
    const gl =
      (canvas.getContext('webgl2') as WebGL2RenderingContext | null) ||
      (canvas.getContext('webgl') as WebGLRenderingContext | null) ||
      (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
    if (gl) {
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      if (debugInfo) {
        const raw = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
        if (typeof raw === 'string' && raw.trim()) {
          renderer = raw;
        }
      }
      if (!renderer) {
        const fallback = gl.getParameter(gl.RENDERER);
        if (typeof fallback === 'string' && fallback.trim()) {
          renderer = fallback;
        }
      }
      const loseCtx = gl.getExtension('WEBGL_lose_context');
      loseCtx?.loseContext();
    }
  } catch {
    renderer = null;
  }

  const nav = navigator as Navigator & { deviceMemory?: number };
  const ramGb = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null;
  const cores =
    typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null;
  const exactHostRamGb = getDesktopBridge()?.systemRamGb ?? null;

  return classifyHardwareClient(renderer, ramGb, cores, exactHostRamGb);
}
