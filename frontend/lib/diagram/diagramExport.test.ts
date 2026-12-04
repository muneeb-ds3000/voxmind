/** @vitest-environment happy-dom */

import { describe, expect, it } from 'vitest';

import {
  CANVAS_DARK_TOKEN_OVERRIDES,
  CANVAS_LIGHT_TOKEN_OVERRIDES,
  injectExportBackground,
  isHexColorDark,
  resolveCssVarExpression,
  resolveEffectiveCanvasSurface,
  resolveSvgCssVars,
} from './diagramExport';

describe('diagramExport', () => {
  it('detects hex color luminance accurately across light and dark shades', () => {
    expect(isHexColorDark('#ffffff')).toBe(false);
    expect(isHexColorDark('#fffdf7')).toBe(false);
    expect(isHexColorDark('#f1f5f9')).toBe(false);
    expect(isHexColorDark('#0f141b')).toBe(true);
    expect(isHexColorDark('#07090d')).toBe(true);
    expect(isHexColorDark('#000')).toBe(true);
    expect(isHexColorDark('#fff')).toBe(false);
    expect(isHexColorDark('invalid')).toBeNull();
  });

  it('adapts canvas surface polarity when custom color contrasts with app theme', () => {
    const transparentOnDark = resolveEffectiveCanvasSurface(
      { enabled: false, mode: 'grid' },
      true,
    );
    expect(transparentOnDark.enabled).toBe(false);
    expect(transparentOnDark.surfaceColor).toBe('transparent');
    expect(transparentOnDark.isDarkCanvas).toBe(true);

    const whiteOnDarkTheme = resolveEffectiveCanvasSurface(
      { enabled: true, mode: 'solid', color: '#ffffff' },
      true,
    );
    expect(whiteOnDarkTheme.isDarkCanvas).toBe(false);
    expect(whiteOnDarkTheme.surfaceColor).toBe('#ffffff');

    const midnightOnLightTheme = resolveEffectiveCanvasSurface(
      { enabled: true, mode: 'grid', color: '#07090d' },
      false,
    );
    expect(midnightOnLightTheme.isDarkCanvas).toBe(true);
    expect(midnightOnLightTheme.surfaceColor).toBe('#07090d');
  });

  it('recursively resolves nested CSS var() expressions and fallbacks', () => {
    const map: Record<string, string> = {
      '--card': '#1C2430',
      '--vm-node-fill': 'var(--card)',
      '--blue': '#60A5FA',
      '--muted': '#98A5B8',
    };
    const lookup = (k: string) => map[k];

    expect(resolveCssVarExpression('var(--vm-node-fill)', lookup)).toBe('#1C2430');
    expect(resolveCssVarExpression('var(--missing, var(--blue))', lookup)).toBe('#60A5FA');
    expect(
      resolveCssVarExpression('drop-shadow(0 2px 4px var(--muted))', lookup),
    ).toBe('drop-shadow(0 2px 4px #98A5B8)');
  });

  it('eliminates CSS custom properties inside SVG markup and injects concrete variable rules', () => {
    const rawSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><g><path d="M 0 0 L 10 10" stroke="var(--muted)" /><rect fill="var(--card)" stroke="var(--blue)" /><polygon fill="var(--coral)" /></g></svg>';
    const resolved = resolveSvgCssVars(rawSvg, CANVAS_DARK_TOKEN_OVERRIDES);

    expect(resolved).not.toContain('var(--muted)');
    expect(resolved).not.toContain('var(--card)');
    expect(resolved).not.toContain('var(--blue)');
    expect(resolved).not.toContain('var(--coral)');
    expect(resolved).toContain('stroke="#98A5B8"');
    expect(resolved).toContain('fill="#1C2430"');
    expect(resolved).toContain('stroke="#60A5FA"');
    expect(resolved).toContain('fill="#F87171"');
    expect(resolved).toContain('data-vm-export-vars="true"');
  });

  it('injects transparent, solid, and 4x4 grid export backgrounds cleanly', () => {
    const sample =
      '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" style="background-color: rgb(15, 20, 27);"><g /></svg>';

    const clearOut = injectExportBackground(sample, {
      width: 800,
      height: 600,
      background: { enabled: false, mode: 'grid' },
      isDarkCanvas: true,
      surfaceColor: 'transparent',
    });
    expect(clearOut).not.toContain('background-color');
    expect(clearOut).not.toContain('data-vm-export-bg');

    const solidOut = injectExportBackground(sample, {
      width: 800,
      height: 600,
      background: { enabled: true, mode: 'solid', color: '#ffffff' },
      isDarkCanvas: false,
      surfaceColor: '#ffffff',
    });
    expect(solidOut).toContain('data-vm-export-bg="solid"');
    expect(solidOut).toContain('fill="#ffffff"');

    const gridOut = injectExportBackground(sample, {
      width: 800,
      height: 600,
      background: { enabled: true, mode: 'grid', color: '#fffdf7' },
      isDarkCanvas: false,
      surfaceColor: '#fffdf7',
      viewport: { x: 40, y: 20, zoom: 1.5 },
    });
    expect(gridOut).toContain('id="vm-export-grid-minor"');
    expect(gridOut).toContain('id="vm-export-grid-major"');
    expect(gridOut).toContain('width="15" height="15"');
    expect(gridOut).toContain('width="60" height="60"');
    expect(gridOut).toContain('x="40" y="20"');
    expect(CANVAS_LIGHT_TOKEN_OVERRIDES['--card']).toBe('#FFFFFF');
  });
});
