import { describe, expect, it } from 'vitest';

import {
  formatEta,
  formatTransferSize,
  formatTransferSpeed,
} from './downloadProgress';

describe('downloadProgress helpers', () => {
  it('formats byte sizes cleanly across B, KB, MB, and GB ranges', () => {
    expect(formatTransferSize(0)).toBe('0 B');
    expect(formatTransferSize(512)).toBe('512 B');
    expect(formatTransferSize(50 * 1024)).toBe('50 KB');
    expect(formatTransferSize(4.5 * 1024 * 1024)).toBe('4.5 MB');
    expect(formatTransferSize(350 * 1024 * 1024)).toBe('350 MB');
    expect(formatTransferSize(3.3 * 1024 * 1024 * 1024)).toBe('3.30 GB');
  });

  it('formats transfer speeds cleanly and omits zero/negative rates', () => {
    expect(formatTransferSpeed(0)).toBe('');
    expect(formatTransferSpeed(-100)).toBe('');
    expect(formatTransferSpeed(640 * 1024)).toBe('640 KB/s');
    expect(formatTransferSpeed(8.4 * 1024 * 1024)).toBe('8.4 MB/s');
    expect(formatTransferSpeed(25 * 1024 * 1024)).toBe('25 MB/s');
  });

  it('formats ETA across estimating, seconds, minutes, and hours', () => {
    expect(formatEta(null)).toBe('Estimating time…');
    expect(formatEta(undefined)).toBe('Estimating time…');
    expect(formatEta(0)).toBe('Finishing…');
    expect(formatEta(42)).toBe('~42s left');
    expect(formatEta(120)).toBe('~2m left');
    expect(formatEta(125)).toBe('~2m 5s left');
    expect(formatEta(3660)).toBe('~1h 1m left');
  });
});
