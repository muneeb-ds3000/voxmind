/**
 * Lightweight client-side hardware classification for pre-auth UI badges.
 *
 * When authenticated, Slide 2/3 enriches/overrides this with exact telemetry
 * from `GET /api/system/tier`. Before sign-in, WebGL renderer introspection +
 * `window.voxmindDesktop.systemRamGb` / `hardwareConcurrency` let VoxMind
 * estimate Tier A / B / C / D immediately without exposing host endpoints.
 */

import { getDesktopBridge } from './apiBaseUrl';

export interface DetectedHardware {
  tier: 'A' | 'B' | 'C' | 'D';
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

// 12 GB+ discrete GPUs & high-memory Apple Silicon
const TIER_A_PATTERNS = [
  /\brtx\s*(?:3060\s*12|3080|3090|4070|4080|4090|5060\s*ti|5070|5080|5090)\b/i,
  /\brtx\s*(?:a[456]000|\d{4}\s*ada)\b/i,
  /\brx\s*(?:6700\s*xt|6750|6800|6900|6950|7700|7800|7900|9070)\b/i,
  /\bintel\s*arc\s*(?:a770|b580)\b/i,
  /\bapple\s*m[1-5]\s*(?:pro|max|ultra)\b/i,
];

// 6-8 GB mid-range discrete GPUs
const TIER_B_PATTERNS = [
  /\brtx\s*(?:20[6-8]0|3060|3070|4050|4060|5050|5060)\b/i,
  /\bgtx\s*(?:10[78]0|1660)\b/i,
  /\brx\s*(?:6600|6650|7600)\b/i,
  /\bintel\s*arc\s*(?:a580|a750|b570)\b/i,
  /\bapple\s*m[1-5]\b/i,
];

// 4 GB entry discrete GPUs
const TIER_C_GPU_PATTERNS = [
  /\b(?:gtx\s*1650|rtx\s*(?:2050|3050)|rx\s*(?:6400|6500))\b/i,
];

const INTEGRATED_OR_SOFTWARE_PATTERN =
  /(?:swiftshader|llvmpipe|microsoft basic render|intel.*(?:uhd|hd|iris)|radeon(?:\(tm\))?\s+graphics\b|vega\s+\d+\s+graphics\b)/i;

const DISCRETE_GPU_PATTERN =
  /(?:nvidia|geforce|quadro|radeon\s+rx|radeon\s+pro|intel\s*arc|apple\s*m\d)/i;

const APPLE_SILICON_PATTERN = /\bapple\s*m\d/i;

function classifyGpuOnly(gpuLabel: string | null): 'A' | 'B' | 'C' | 'NONE' {
  if (!gpuLabel || INTEGRATED_OR_SOFTWARE_PATTERN.test(gpuLabel)) return 'NONE';
  if (TIER_A_PATTERNS.some((re) => re.test(gpuLabel))) return 'A';
  if (TIER_B_PATTERNS.some((re) => re.test(gpuLabel))) return 'B';
  if (TIER_C_GPU_PATTERNS.some((re) => re.test(gpuLabel))) return 'C';
  if (DISCRETE_GPU_PATTERN.test(gpuLabel)) return 'B';
  return 'NONE';
}

/** Classifies a client GPU renderer + RAM/CPU hints into Tier A, B, C, or D. */
export function classifyHardwareClient(
  renderer: string | null,
  deviceMemoryGb: number | null,
  cores: number | null,
  exactHostRamGb: number | null = null,
): DetectedHardware {
  const gpuLabel = renderer ? cleanWebGLRenderer(renderer) || null : null;
  const gpuClass = classifyGpuOnly(gpuLabel);
  const isAppleSilicon = Boolean(gpuLabel && APPLE_SILICON_PATTERN.test(gpuLabel));
  const quadOrUnknown = cores === null || cores >= 4;

  if (typeof exactHostRamGb === 'number' && Number.isFinite(exactHostRamGb) && exactHostRamGb > 0) {
    let tier: 'A' | 'B' | 'C' | 'D' = 'D';
    if (isAppleSilicon) {
      tier =
        exactHostRamGb >= 23
          ? 'A'
          : exactHostRamGb >= 15
            ? 'B'
            : exactHostRamGb >= 7
              ? 'C'
              : 'D';
    } else if (gpuClass === 'A' && exactHostRamGb >= 15) {
      tier = 'A';
    } else if (
      (gpuClass === 'A' || gpuClass === 'B') &&
      exactHostRamGb >= 7
    ) {
      tier = 'B';
    } else if (gpuClass === 'C' && exactHostRamGb >= 7) {
      tier = exactHostRamGb >= 11.5 && quadOrUnknown ? 'B' : 'C';
    } else if (exactHostRamGb >= 11.5 && quadOrUnknown) {
      tier = 'B';
    } else if (exactHostRamGb >= 7 && quadOrUnknown) {
      tier = 'C';
    } else {
      tier = 'D';
    }

    const computeLabel =
      gpuLabel && gpuClass !== 'NONE' ? gpuLabel : 'CPU Mode';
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

  let tier: 'A' | 'B' | 'C' | 'D' = 'D';
  if (gpuClass === 'A') {
    tier = ramGb !== null && ramGb < 8 ? 'B' : 'A';
  } else if (gpuClass === 'B') {
    tier = ramGb !== null && ramGb < 4 ? 'D' : 'B';
  } else if (gpuClass === 'C') {
    tier = 'C';
  } else if (ramGb !== null && ramGb >= 12 && quadOrUnknown) {
    tier = 'B';
  } else if (ramGb !== null && ramGb >= 8 && quadOrUnknown) {
    tier = 'C';
  }

  const summaryParts: string[] = [];
  if (gpuLabel && !/swiftshader|basic render/i.test(gpuLabel)) {
    summaryParts.push(gpuLabel);
  } else if (tier === 'D') {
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
