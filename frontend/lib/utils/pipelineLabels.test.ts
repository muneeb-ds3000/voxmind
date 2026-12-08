import { describe, expect, it } from 'vitest';

import {
  formatDuration,
  formatElapsed,
  formatRemainingEta,
  getCompletionLabel,
} from './pipelineLabels';

describe('pipelineLabels completion formatting', () => {
  it('formats elapsed live timers cleanly', () => {
    expect(formatElapsed(0)).toBe('Active');
    expect(formatElapsed(9)).toBe('9s');
    expect(formatElapsed(75)).toBe('1m 15s');
  });

  it('formats remaining ETA strings cleanly', () => {
    expect(formatRemainingEta(null)).toBeNull();
    expect(formatRemainingEta(0)).toBeNull();
    expect(formatRemainingEta(3)).toBe('~<5s left');
    expect(formatRemainingEta(42)).toBe('~42s left');
    expect(formatRemainingEta(125)).toBe('~2m left');
    expect(formatRemainingEta(145)).toBe('~2m 25s left');
    expect(formatRemainingEta(3900)).toBe('~1h 5m left');
  });

  it('formats completion durations including sub-second runs', () => {
    expect(formatDuration(0)).toBe('<1s');
    expect(formatDuration(0.4)).toBe('<1s');
    expect(formatDuration(14)).toBe('14s');
    expect(formatDuration(60)).toBe('1m');
    expect(formatDuration(72)).toBe('1m 12s');
  });

  it('maps single-chunk, multi-chunk, explain, refine, and audio stages to user-facing labels', () => {
    expect(getCompletionLabel('Summarizing', 9)).toBe('Summary generated in 9s');
    expect(getCompletionLabel('Combining summary', 23)).toBe('Summary generated in 23s');
    expect(getCompletionLabel('Combining', 23)).toBe('Summary generated in 23s');
    expect(getCompletionLabel('Explaining', 14)).toBe('Explanation generated in 14s');
    expect(getCompletionLabel('Refining summary', 6)).toBe('Summary refined in 6s');
    expect(getCompletionLabel('Refining explanation', 11)).toBe('Explanation refined in 11s');
    expect(getCompletionLabel('Generating audio', 65)).toBe('Audio generated in 1m 5s');
    expect(getCompletionLabel('Summarizing', 0)).toBe('Summary generated in <1s');
  });
});
