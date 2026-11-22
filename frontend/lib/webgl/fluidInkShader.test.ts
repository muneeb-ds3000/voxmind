import { describe, expect, it, vi } from 'vitest';

// Relative, not `@/` — vitest runs without Next's path aliases.
import {
  createPaperInkProgram,
  PAPER_INK_FRAGMENT_SHADER,
  PAPER_INK_VERTEX_SHADER,
  THEME_SHADER_PALETTES,
} from './fluidInkShader';

describe('fluidInkShader', () => {
  it('defines WebGL2 GLSL 300 es shaders with pointer and theme uniforms', () => {
    expect(PAPER_INK_VERTEX_SHADER).toContain('#version 300 es');
    expect(PAPER_INK_FRAGMENT_SHADER).toContain('#version 300 es');
    expect(PAPER_INK_FRAGMENT_SHADER).toContain('uniform vec2 uMouse;');
    expect(PAPER_INK_FRAGMENT_SHADER).toContain('uniform vec2 uVelocity;');
    expect(PAPER_INK_FRAGMENT_SHADER).toContain('uniform vec4 uTrails[10];');
    expect(PAPER_INK_FRAGMENT_SHADER).toContain('uniform vec3 uBase;');
    expect(PAPER_INK_FRAGMENT_SHADER).toContain('uniform vec3 uInkA;');
    expect(PAPER_INK_FRAGMENT_SHADER).toContain('uniform float uWashCap;');
    expect(Object.keys(THEME_SHADER_PALETTES)).toEqual([
      'paper',
      'sepia',
      'sage',
      'dark',
      'midnight',
      'nord',
    ]);
  });

  it('returns null gracefully when shader compilation fails', () => {
    const mockGl = {
      VERTEX_SHADER: 35633,
      FRAGMENT_SHADER: 35632,
      COMPILE_STATUS: 35713,
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => false),
      deleteShader: vi.fn(),
    } as unknown as WebGL2RenderingContext;

    expect(createPaperInkProgram(mockGl)).toBeNull();
  });
});
