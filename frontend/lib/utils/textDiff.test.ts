import { describe, expect, it } from 'vitest';
import { computeTextDiff } from './textDiff';

describe('computeTextDiff', () => {
  it('returns changed=false and a single equal op for identical strings', () => {
    const res = computeTextDiff('Hello world', 'Hello world');
    expect(res.changed).toBe(false);
    expect(res.addedWords).toBe(0);
    expect(res.removedWords).toBe(0);
    expect(res.ops).toEqual([{ type: 'equal', value: 'Hello world' }]);
  });

  it('tracks word additions and removals cleanly', () => {
    const res = computeTextDiff(
      'Operating systems manage old memory.',
      'Operating systems manage virtual memory cleanly.',
    );
    expect(res.changed).toBe(true);
    expect(res.removedWords).toBe(2); // "old" and "memory."
    expect(res.addedWords).toBe(3); // "virtual", "memory", "cleanly."
    expect(res.ops.some((op) => op.type === 'removed' && op.value.includes('old'))).toBe(true);
    expect(res.ops.some((op) => op.type === 'added' && op.value.includes('virtual'))).toBe(true);
  });

  it('falls back cleanly on very large documents without throwing', () => {
    const chunkA = Array.from({ length: 600 }, (_, i) => `wordA${i}`).join(' ');
    const chunkB = Array.from({ length: 600 }, (_, i) =>
      i === 300 ? 'REPLACED' : `wordA${i}`,
    ).join(' ');
    const res = computeTextDiff(chunkA, chunkB);
    expect(res.changed).toBe(true);
    expect(res.addedWords).toBeGreaterThan(0);
    expect(res.removedWords).toBeGreaterThan(0);
  });
});
