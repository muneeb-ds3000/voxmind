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

  it('keeps a wrapped sentence apart, and keeps the line it was wrapped on', () => {
    // The danger is the two words fusing. Joining them with a space was the
    // first fix and it went too far: a line is a unit the rest of the app reads,
    // and narration offers the reader a pointer line like "Diagram Important:"
    // to mute on its own. Once that line was absorbed into the sentence below
    // it, muting the pointer would have silenced the content with it.
    const out = roundTrip('A line\nwrapped here.');
    expect(out).not.toContain('A linewrapped here.');
    expect(out).toBe('A line\nwrapped here.');
  });

  it('keeps a pointer line off the sentence it points at', () => {
    const out = roundTrip('Diagram Important:\nProducer and consumer share a buffer.');
    expect(out.split('\n')[0]).toBe('Diagram Important:');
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

describe('opening it twice changes nothing the first open did not', () => {
  // The trip has to reach a fixed point on the first pass, not settle after a
  // few. Anything else means a document keeps shifting each time it is opened,
  // with nobody typing — and every shift invalidates the narration decisions
  // cached against the text.
  const isStable = (markdown: string) => {
    const once = roundTrip(markdown);
    return once === roundTrip(once);
  };

  it('keeps a nested list spaced the way it first wrote it', () => {
    // Eleven documents were unstable and eight of them were only this. Coming
    // back from HTML, one item of a list was tight and its neighbour loose —
    // the same list spaced two ways — because tightness was read from where
    // newlines fell in the editor's HTML. The second open then read those blank
    // lines as meaning and loosened the rest.
    const list = [
      '- **Technical reviews before testing**',
      '  - Many errors are removed before execution testing begins',
      '- **Testing starts small and grows larger**',
      '  - Begin with individual components',
      '  - Gradually integrate into the full system',
    ].join('\n');

    expect(isStable(list)).toBe(true);
    // And it stays tight, which is how extraction writes every list.
    expect(roundTrip(list)).not.toMatch(/\n\n\s+- Begin with/);
  });

  it('does not add a backslash every time an HTML lesson is opened', () => {
    // `<div>` is the subject of these documents, not markup, so Markdown has to
    // escape it. The escape used to be stripped back out, which let the next
    // open re-read the line as raw HTML — and inside raw HTML a backslash is
    // just a character, so it was escaped again: `\*` became `\\\*`, then
    // `\\\\\*`, growing on every open.
    const lesson = ['<div id="header">...</div>', '', '*Problem: divs mean nothing*'].join('\n');

    expect(isStable(lesson)).toBe(true);
  });

  it('keeps a tag on its own line separate from the text above it', () => {
    // A tight list item renders its blocks with no `<p>` around them, so two
    // blocks arrived as one run and came back merged — "Audio:" and the tag
    // below it became a single line.
    const media = ['- width/height = Size in pixels', '**Audio:**', '<audio controls>'].join('\n');
    const out = roundTrip(media);

    expect(out).toContain('<audio controls>');
    expect(out).not.toMatch(/\*\*Audio:\*\*[^\n]*<audio controls>/);
    expect(isStable(media)).toBe(true);
  });

  it('is stable on a document that mixes all of it', () => {
    const document = [
      '## Semantic HTML',
      '',
      '- **Old way**',
      '  - Everything was a div',
      '- **New way**',
      '  - Tags say what they mean',
      '',
      '<section id="main">...</section>',
      '',
      'A note with a *literal* asterisk: 3 \\* 4.',
      '',
      '| Tag | Means |',
      '| --- | --- |',
      '| nav | Navigation |',
      '',
    ].join('\n');

    expect(isStable(document)).toBe(true);
  });
});

describe('an edit to the structure is an edit', () => {
  // These four were judged to be no change at all and dropped on save, without
  // a word, because the comparison collapsed every run of whitespace — which
  // also collapses the difference between one paragraph and two, and between a
  // bullet and a bullet nested under it.
  it.each([
    ['splitting a paragraph in two', 'Hello world', 'Hello\n\nworld'],
    ['joining two paragraphs', 'Hello\n\nworld', 'Hello world'],
    ['indenting a bullet under another', '- a\n- b', '- a\n  - b'],
    ['outdenting a nested bullet', '- a\n  - b', '- a\n- b'],
  ])('counts %s as a change', (_name, before, after) => {
    expect(isMeaningfullyDifferent(before, after)).toBe(true);
  });

  it('still ignores whitespace that carries nothing', () => {
    expect(isMeaningfullyDifferent('a  b', 'a b')).toBe(false);
    expect(isMeaningfullyDifferent('a b   ', '   a b')).toBe(false);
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
