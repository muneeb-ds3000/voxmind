import { describe, expect, it } from 'vitest';

import { mergeCodeBlocksInMarkdown } from './codeBlockMerge';

describe('mergeCodeBlocksInMarkdown', () => {
  const sample = [
    '# Decorator Pattern',
    '',
    '```python',
    'class Coffee:',
    '    pass',
    '```',
    '',
    'Some explanation text.',
    '',
    '```python',
    'class MilkDecorator(Coffee):',
    '    pass',
    '```',
  ].join('\n');

  it('attaches an earlier code block after a later code block', () => {
    const merged = mergeCodeBlocksInMarkdown(
      sample,
      { startLine: 3, endLine: 6 },
      { startLine: 10, endLine: 13 },
      'after',
    );
    expect(merged).not.toBeNull();
    expect(merged).toContain(
      '```python\nclass MilkDecorator(Coffee):\n    pass\n\nclass Coffee:\n    pass\n```',
    );
    expect(merged).toContain('Some explanation text.');
    expect(merged!.match(/```python/g)).toHaveLength(1);
  });

  it('attaches a later code block before an earlier code block', () => {
    const merged = mergeCodeBlocksInMarkdown(
      sample,
      { startLine: 10, endLine: 13 },
      { startLine: 3, endLine: 6 },
      'before',
    );
    expect(merged).not.toBeNull();
    expect(merged).toContain(
      '```python\nclass MilkDecorator(Coffee):\n    pass\n\nclass Coffee:\n    pass\n```',
    );
    expect(merged!.match(/```python/g)).toHaveLength(1);
  });

  it('returns null when merging a block onto itself or non-fence lines', () => {
    expect(
      mergeCodeBlocksInMarkdown(
        sample,
        { startLine: 3, endLine: 6 },
        { startLine: 3, endLine: 6 },
        'after',
      ),
    ).toBeNull();
    expect(
      mergeCodeBlocksInMarkdown(
        sample,
        { startLine: 1, endLine: 2 },
        { startLine: 10, endLine: 13 },
        'after',
      ),
    ).toBeNull();
  });
});
