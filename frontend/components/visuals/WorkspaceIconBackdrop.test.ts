import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  WORKSPACE_BACKDROP_ICONS,
  WORKSPACE_ICON_BLUR_PX,
  WORKSPACE_ICON_OPACITY,
  WorkspaceIconBackdrop,
} from './WorkspaceIconBackdrop';

describe('WorkspaceIconBackdrop', () => {
  it('scatters unique icons evenly across 2D canvas with uniform blur and opacity', () => {
    const ids = new Set<string>();
    const assets = new Set<string>();
    let leftBandCount = 0;
    let middleBandCount = 0;
    let rightBandCount = 0;

    expect(WORKSPACE_BACKDROP_ICONS.length).toBeGreaterThanOrEqual(24);

    for (const item of WORKSPACE_BACKDROP_ICONS) {
      expect(ids.has(item.id)).toBe(false);
      ids.add(item.id);
      assets.add(item.src);

      expect(item.blurPx).toBe(WORKSPACE_ICON_BLUR_PX);
      expect(item.opacity).toBe(WORKSPACE_ICON_OPACITY);
      expect(item.sizePx).toBeGreaterThanOrEqual(30);
      expect(item.xPct).toBeGreaterThanOrEqual(5);
      expect(item.xPct).toBeLessThanOrEqual(95);
      expect(item.yPct).toBeGreaterThanOrEqual(5);
      expect(item.yPct).toBeLessThanOrEqual(95);

      if (item.xPct < 20) leftBandCount += 1;
      else if (item.xPct > 80) rightBandCount += 1;
      else middleBandCount += 1;
    }

    expect(leftBandCount).toBeGreaterThanOrEqual(4);
    expect(rightBandCount).toBeGreaterThanOrEqual(4);
    expect(middleBandCount).toBeGreaterThanOrEqual(12);

    expect(assets).toEqual(
      new Set([
        '/icons/floating/pdf.png',
        '/icons/floating/docx.png',
        '/icons/floating/pptx.png',
        '/icons/floating/ocr.png',
        '/icons/floating/txt.png',
        '/icons/floating/wave.png',
        '/icons/floating/speaker.png',
      ]),
    );
  });

  it('pins backdrop to viewport so growing documents do not scatter icons', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceIconBackdrop));
    expect(html).toContain('fixed inset-x-0 bottom-0 top-14');
    expect(html).toContain('lg:left-60');
    expect(html).not.toContain('absolute inset-0');
  });
});
