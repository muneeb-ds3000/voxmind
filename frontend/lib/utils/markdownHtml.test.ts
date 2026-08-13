/**
 * The rich editor cannot hold Markdown, so text makes a round trip through HTML
 * every time someone opens it. Everything downstream reads that Markdown — the
 * viewer, the Word export, the narrator — and two sessions went into getting its
 * tables, nested lists and recovered emphasis right.
 *
 * So these are not tests of a helper. They are the guarantee that opening the
 * editor cannot quietly cost a table.
 */

import { describe, expect, it } from 'vitest';

import { htmlToMarkdown, isMeaningfullyDifferent, markdownToHtml } from './markdownHtml';

/** What the editor does when you open it and press Save without typing. */
const roundTrip = (markdown: string) => htmlToMarkdown(markdownToHtml(markdown));

/** Visible words only, so reformatting passes and a lost word does not. */
const content = (markdown: string) =>
  markdown
    .replace(/[#*_`|>-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

describe('two words never become one', () => {
  // The bug this pins cost a real document. "**a**\n**b**" is two bold runs
  // separated by a soft line break, which Markdown means as a space. Left as a
  // newline it became a whitespace-only text node, ProseMirror dropped it and
  // merged the now-adjacent marks, and "external fragmentation" + "Still has:"
  // came back as "external fragmentationStill has:".
  //
  // It also survived the first round of testing, because that comparison joined
  // text nodes with a space — re-inserting the very character being lost. These
  // assertions look at the string.
  it('keeps a space between bold runs split across lines', () => {
    const out = roundTrip('**external fragmentation**\n**Still has:**');
    expect(out).not.toContain('fragmentationStill');
    expect(out).toMatch(/fragmentation\*\*\s+\*\*Still/);
  });

  it('keeps a space between bold runs inside a list item', () => {
    const out = roundTrip('- **external fragmentation**\n**Still has:**');
    expect(out).not.toContain('fragmentationStill');
  });

  it('joins a wrapped sentence with a space, not nothing', () => {
    expect(roundTrip('A line\nwrapped here.')).toContain('A line wrapped here.');
  });

  it('leaves a fenced code block alone', () => {
    // Its newlines are content, not wrapping — the fix must not reach them.
    const out = roundTrip('```\nline one\nline two\n```');
    expect(out).toContain('line one\nline two');
  });
});

describe('the round trip keeps the structure', () => {
  it('keeps a heading', () => {
    expect(roundTrip('## Risk Event')).toContain('## Risk Event');
  });

  it('keeps a bulleted list', () => {
    const out = roundTrip('- First point\n- Second point\n');
    expect(out).toContain('- First point');
    expect(out).toContain('- Second point');
  });

  it('keeps a nested list at its depth', () => {
    const out = roundTrip('- Top level\n  - Nested under it\n');
    expect(out).toMatch(/-\s+Top level/);
    expect(out).toMatch(/\n\s+[-*]\s+Nested under it/);
  });

  it('keeps a numbered list numbered', () => {
    expect(roundTrip('1. First\n2. Second\n')).toMatch(/1\.\s+First/);
  });

  it('keeps a table a table', () => {
    const table = '| Type | Covers |\n| --- | --- |\n| Fire | Property |\n';
    const out = roundTrip(table);
    expect(out).toContain('Type');
    expect(out).toContain('Covers');
    expect(out).toContain('Fire');
    expect(out).toContain('Property');
    // Still a pipe table, not prose — which is what the Word export and the
    // narrator both read to find a grid.
    expect(out.split('\n').filter((l) => l.trim().startsWith('|')).length)
      .toBeGreaterThanOrEqual(3);
  });

  it('keeps bold and italic', () => {
    const out = roundTrip('A **bold** and an *italic* word.');
    expect(out).toMatch(/\*\*bold\*\*/);
    expect(out).toMatch(/(?<!\*)\*italic\*(?!\*)/);
  });

  it('keeps a blockquote', () => {
    expect(roundTrip('> A quoted remark.')).toContain('> A quoted remark.');
  });

  it('keeps every word of a mixed document', () => {
    const document = [
      '## Risk Management',
      '',
      'A risk event may affect the project, **for better or worse**.',
      '',
      '- Visibility — a structured approach lets you see the risks',
      '  - Nested detail that must survive',
      '',
      '| Type | Covers |',
      '| --- | --- |',
      '| Fire | Property |',
      '',
      '### Formula',
      '',
      'Score = 0.9 x 0.1 = 0.09.',
      '',
    ].join('\n');

    expect(content(roundTrip(document))).toBe(content(document));
  });
});

describe('opening and closing is not an edit', () => {
  it('reports no meaningful change when only whitespace differs', () => {
    expect(isMeaningfullyDifferent('A  line', 'A line')).toBe(false);
    expect(isMeaningfullyDifferent('A line\n', ' A line ')).toBe(false);
  });

  it('reports a change when a word changes', () => {
    expect(isMeaningfullyDifferent('A line', 'A different line')).toBe(true);
  });

  it('a document that made the round trip untouched still counts as unchanged', () => {
    // The cost of a false positive here is real: a save invalidates the
    // narration decisions cached against the text and orphans muted passages.
    const document = '## Heading\n\nSome prose about memory.\n\n- One\n- Two\n';
    expect(isMeaningfullyDifferent(document, roundTrip(document))).toBe(false);
  });
});
