import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  MarkdownView,
  splitMarkdownStreamingBlocks,
} from '../MarkdownView';

describe('MarkdownView O(1) incremental streaming (A4)', () => {
  it('splits top-level paragraphs while keeping fenced code blocks intact', () => {
    const md = [
      '## Heading One',
      '',
      'First paragraph line.',
      '',
      '```python',
      'def greet():',
      '',
      '    return "hi"',
      '```',
      '',
      'Trailing active paragraph being streamed',
    ].join('\n');

    const blocks = splitMarkdownStreamingBlocks(md);
    expect(blocks).toHaveLength(4);
    expect(blocks[0]).toBe('## Heading One');
    expect(blocks[1]).toBe('First paragraph line.');
    expect(blocks[2]).toContain('def greet():\n\n    return "hi"');
    expect(blocks[3]).toBe('Trailing active paragraph being streamed');
  });

  it('renders streaming Markdown blocks cleanly', () => {
    const html = renderToStaticMarkup(
      <MarkdownView streaming>
        {'## Summary\n\nFirst completed point.\n\nSecond streaming point'}
      </MarkdownView>,
    );
    expect(html).toContain('Summary');
    expect(html).toContain('First completed point.');
    expect(html).toContain('Second streaming point');
  });
});
