import { describe, expect, it } from 'vitest';
import {
  findRegionAtLine,
  replaceMarkdownRegion,
  sliceEditableRegions,
} from './markdownSections';

describe('markdownSections', () => {
  it('splits a document by ATX headings while ignoring # comments inside code fences', () => {
    const doc = [
      'Intro line before headings.',
      '',
      '## First Topic',
      'Some details.',
      '',
      '```python',
      '# This is a comment inside code, not a heading',
      'x = 1',
      '```',
      '',
      '## Second Topic',
      'Final line.',
    ].join('\n');

    const regions = sliceEditableRegions(doc);
    expect(regions).toHaveLength(3);
    expect(regions[0].title).toBeNull();
    expect(regions[0].content).toBe('Intro line before headings.');

    expect(regions[1].title).toBe('First Topic');
    expect(regions[1].level).toBe(2);
    expect(regions[1].content).toContain('# This is a comment inside code');

    expect(regions[2].title).toBe('Second Topic');
    expect(regions[2].content).toContain('Final line.');
  });

  it('splices an edited heading section back without altering sibling sections', () => {
    const doc = [
      '## Alpha',
      'Unchanged alpha.',
      '',
      '## Beta',
      'Original beta.',
      '',
      '## Gamma',
      'Unchanged gamma.',
    ].join('\n');

    const regions = sliceEditableRegions(doc);
    const beta = findRegionAtLine(regions, 5);
    expect(beta?.title).toBe('Beta');

    const updated = replaceMarkdownRegion(doc, beta!, '## Beta\nUpdated beta line 1.\n\nUpdated beta line 2.');
    expect(updated).toContain('## Alpha\nUnchanged alpha.');
    expect(updated).toContain('## Beta\nUpdated beta line 1.\n\nUpdated beta line 2.');
    expect(updated).toContain('## Gamma\nUnchanged gamma.');
  });

  it('falls back to blank-line blocks when a document has no headings', () => {
    const doc = [
      'Paragraph one.',
      '',
      'Paragraph two line a.',
      'Paragraph two line b.',
      '',
      '```js',
      'const y = 2;',
      '',
      'console.log(y);',
      '```',
    ].join('\n');

    const regions = sliceEditableRegions(doc);
    expect(regions).toHaveLength(3);
    expect(regions[1].content).toBe('Paragraph two line a.\nParagraph two line b.');
    expect(regions[2].content).toContain('console.log(y);');
  });
});
