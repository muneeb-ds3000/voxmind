import { describe, expect, it } from 'vitest';

import { fileDetailHref, isViewingFileDetail } from './routes';

describe('static-export route helpers (A7)', () => {
  it('builds query-based /app/files/view?id=... URLs', () => {
    expect(fileDetailHref(42)).toBe('/app/files/view?id=42');
    expect(fileDetailHref('7')).toBe('/app/files/view?id=7');
  });

  it('detects active file detail route across static view and legacy dynamic paths', () => {
    expect(isViewingFileDetail('/app/files/view', 42, '?id=42')).toBe(true);
    expect(isViewingFileDetail('/app/files/view', 42, '?tab=summary&id=42')).toBe(true);
    expect(isViewingFileDetail('/app/files/view', 42, '?id=99')).toBe(false);
    expect(isViewingFileDetail('/app/files/42', 42, '')).toBe(true);
    expect(isViewingFileDetail('/app/files/99', 42, '')).toBe(false);
    expect(isViewingFileDetail('/app/files', 42, '?id=42')).toBe(false);
  });
});
