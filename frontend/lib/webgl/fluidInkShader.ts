/**
 * Lightweight zero-dependency WebGL2 Paper-Ink fluid shader program.
 *
 * Renders soft domain-warped watercolor/ink currents across all curated
 * VoxMind themes (`paper`, `sepia`, `sage`, `dark`, `midnight`, `nord`),
 * driven by lerped pointer coordinates and velocity wake impulses.
 */

export type ResolvedThemeId =
  | 'paper'
  | 'sepia'
  | 'sage'
  | 'dark'
  | 'midnight'
  | 'nord';

export interface ThemeShaderPalette {
  base: [number, number, number];
  inkA: [number, number, number];
  inkB: [number, number, number];
  inkC: [number, number, number];
  washCap: number;
  grain: number;
}

export const THEME_SHADER_PALETTES: Record<ResolvedThemeId, ThemeShaderPalette> = {
  paper: {
    base: [1.0, 0.9922, 0.9686], // #FFFDF7
    inkA: [0.302, 0.588, 1.0], // #4D96FF
    inkB: [0.388, 0.784, 0.608], // #63C89B
    inkC: [1.0, 0.824, 0.247], // #FFD23F
    washCap: 0.32,
    grain: 0.012,
  },
  sepia: {
    base: [0.9569, 0.9255, 0.8471], // #F4ECD8
    inkA: [0.145, 0.388, 0.922], // #2563EB
    inkB: [0.180, 0.545, 0.404], // #2E8B67
    inkC: [0.851, 0.467, 0.024], // #D97706
    washCap: 0.24,
    grain: 0.012,
  },
  sage: {
    base: [0.9333, 0.9529, 0.9333], // #EEF3EE
    inkA: [0.118, 0.494, 0.384], // #1E7E62
    inkB: [0.302, 0.588, 1.0], // #4D96FF
    inkC: [0.388, 0.784, 0.608], // #63C89B
    washCap: 0.24,
    grain: 0.011,
  },
  dark: {
    base: [0.0588, 0.0784, 0.1059], // #0F141B
    inkA: [0.376, 0.647, 0.980], // #60A5FA
    inkB: [0.204, 0.827, 0.600], // #34D399
    inkC: [0.506, 0.549, 0.973], // #818CF8
    washCap: 0.22,
    grain: 0.008,
  },
  midnight: {
    base: [0.0275, 0.0353, 0.0510], // #07090D
    inkA: [0.231, 0.510, 0.965], // #3B82F6
    inkB: [0.063, 0.725, 0.506], // #10B981
    inkC: [0.388, 0.400, 0.945], // #6366F1
    washCap: 0.18,
    grain: 0.007,
  },
  nord: {
    base: [0.1176, 0.1412, 0.1882], // #1E2430
    inkA: [0.533, 0.753, 0.816], // #88C0D0
    inkB: [0.506, 0.631, 0.757], // #81A1C1
    inkC: [0.639, 0.745, 0.549], // #A3BE8C
    washCap: 0.22,
    grain: 0.009,
  },
};

export const PAPER_INK_VERTEX_SHADER = `#version 300 es
in vec2 aPosition;
out vec2 vUv;

void main() {
  vUv = aPosition * 0.5 + 0.5;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

export const PAPER_INK_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2 uResolution;
uniform float uTime;
uniform vec2 uMouse;
uniform vec2 uVelocity;
// Up to 10 recent pointer impulses: xy = uv pos, z = speed strength, w = age (0..1)
uniform vec4 uTrails[10];
uniform vec3 uBase;
uniform vec3 uInkA;
uniform vec3 uInkB;
uniform vec3 uInkC;
uniform float uWashCap;
uniform float uGrain;

// Hash & 2D simplex-style value noise
float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float value = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    value += amp * noise(p);
    p = rot * p * 2.02 + vec2(17.1, 31.7);
    amp *= 0.5;
  }
  return value;
}

void main() {
  float aspect = uResolution.x / max(1.0, uResolution.y);
  vec2 uv = vUv;
  vec2 p = vec2((uv.x - 0.5) * aspect, uv.y - 0.5);
  vec2 mouseP = vec2((uMouse.x - 0.5) * aspect, uMouse.y - 0.5);

  // Subtle fluid wake deformation from recent pointer trail impulses
  vec2 flowOffset = vec2(0.0);
  float wakeEnergy = 0.0;
  for (int i = 0; i < 10; i++) {
    vec4 tr = uTrails[i];
    if (tr.z > 0.001 && tr.w < 1.0) {
      vec2 tp = vec2((tr.x - 0.5) * aspect, tr.y - 0.5);
      vec2 diff = p - tp;
      float dist2 = dot(diff, diff);
      float life = (1.0 - tr.w);
      float influence = exp(-dist2 * (14.0 + tr.w * 18.0)) * tr.z * life;
      // Swirl curl perpendicular + outward ripple
      vec2 perp = vec2(-diff.y, diff.x);
      flowOffset += (diff * 0.45 + perp * 0.65) * influence * 0.28;
      wakeEnergy += influence;
    }
  }

  // Soft live pointer pull
  vec2 mDiff = p - mouseP;
  float mGlow = exp(-dot(mDiff, mDiff) * 5.2);
  flowOffset += uVelocity * mGlow * 0.14;

  // Two-stage domain-warped organic watercolor motion
  float t = uTime * 0.16;
  vec2 q = vec2(
    fbm(p * 1.85 + flowOffset + vec2(t, -t * 0.6)),
    fbm(p * 1.85 + flowOffset + vec2(-t * 0.5, t * 0.9) + vec2(5.2, 1.3))
  );
  vec2 r = vec2(
    fbm(p * 2.15 + 1.35 * q + flowOffset * 1.4 + vec2(1.7, 9.2) + t * 0.4),
    fbm(p * 2.15 + 1.35 * q - flowOffset * 1.1 + vec2(8.3, 2.8) - t * 0.3)
  );
  float f = fbm(p * 1.7 + 1.1 * r);

  // Gentle wash distributions preserving crisp ink legibility across light & dark themes
  float blueMask = smoothstep(0.28, 0.82, f * 0.85 + r.x * 0.32);
  float mintMask = smoothstep(0.36, 0.86, q.y * 0.75 + (1.0 - f) * 0.35);
  float sunnyMask = smoothstep(0.55, 0.92, r.y * 0.7 + wakeEnergy * 0.45);

  // Vignette concentrates richness slightly toward right showcase & top edges
  float topRightBias = smoothstep(-0.35, 0.65, p.x * 0.6 + p.y * 0.5);
  float washStrength = mix(0.08, 0.19, topRightBias) + min(0.16, wakeEnergy * 0.22 + mGlow * 0.05);

  vec3 inkBlend = mix(uInkA, uInkB, mintMask * 0.65);
  inkBlend = mix(inkBlend, uInkC, sunnyMask * 0.35);

  vec3 color = mix(uBase, mix(uBase, inkBlend, 0.85), clamp(blueMask * washStrength * 1.35, 0.0, uWashCap));
  // Subtle surface grain so light & dark themes alike feel tactile rather than flat digital
  float grain = (hash(gl_FragCoord.xy + fract(uTime) * 100.0) - 0.5) * uGrain;
  color = clamp(color + grain, 0.0, 1.0);

  fragColor = vec4(color, 1.0);
}
`;

export function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function createPaperInkProgram(
  gl: WebGL2RenderingContext,
): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, PAPER_INK_VERTEX_SHADER);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, PAPER_INK_FRAGMENT_SHADER);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }

  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}
