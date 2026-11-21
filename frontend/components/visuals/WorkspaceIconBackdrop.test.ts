import { describe, expect, it } from 'vitest';

import { WORKSPACE_BACKDROP_ICONS } from './WorkspaceIconBackdrop';

describe('WorkspaceIconBackdrop', () => {
  it('defines unique, softly blurred, low-opacity deterministic icon entries covering all format assets', () => {
    const ids = new Set<string>();
    const assets = new Set<string>();

    expect(WORKSPACE_BACKDROP_ICONS.length).toBeGreaterThanOrEqual(20);

    for (const item of WORKSPACE_BACKDROP_ICONS) {
      expect(ids.has(item.id)).toBe(false);
      ids.add(item.id);
      assets.add(item.src);

      expect(item.blurPx).toBeGreaterThan(0);
      expect(item.opacity).toBeGreaterThan(0);
      expect(item.opacity).toBeLessThanOrEqual(0.35);
      expect(item.sizePx).toBeGreaterThanOrEqual(24);
      expect(item.left !== undefined || item.right !== undefined).toBe(true);
    }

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
});
