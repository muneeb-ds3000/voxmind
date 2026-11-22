/** @vitest-environment happy-dom */

import { beforeEach, describe, expect, it } from 'vitest';

import { getSavedScrollY, saveScrollY } from './readingProgress';

describe('readingProgress', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('persists meaningful scroll offsets per document and mode and ignores near-top noise', () => {
    expect(getSavedScrollY(12, 'full_text')).toBe(0);

    saveScrollY(12, 'full_text', 40);
    expect(getSavedScrollY(12, 'full_text')).toBe(0);

    saveScrollY(12, 'full_text', 640.7);
    saveScrollY(12, 'summarize', 320);
    expect(getSavedScrollY(12, 'full_text')).toBe(641);
    expect(getSavedScrollY(12, 'summarize')).toBe(320);

    saveScrollY(12, 'full_text', 10);
    expect(getSavedScrollY(12, 'full_text')).toBe(0);
  });

  it('caps stored history cleanly at 50 entries', () => {
    for (let i = 1; i <= 60; i++) {
      saveScrollY(i, 'full_text', 200 + i);
    }
    const raw = JSON.parse(window.localStorage.getItem('voxmind.reading.scroll.v1') || '{}');
    expect(Object.keys(raw).length).toBeLessThanOrEqual(50);
    expect(getSavedScrollY(60, 'full_text')).toBe(260);
  });
});
