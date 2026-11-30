import { describe, expect, it } from 'vitest';

import {
  formatDocumentForClipboard,
  markdownToPlainText,
  markdownToWordHtml,
  markdownToWordRtf,
} from './wordClipboard';

describe('wordClipboard', () => {
  it('renders Word-friendly HTML matching docx typography, headings, lists, and bordered tables', () => {
    const md = [
      '## Decorator Pattern',
      '',
      'A paragraph with **bold** and wrapped',
      'lines that should reflow.',
      '',
      '- First item',
      '- Second item',
      '',
      '| Role | Responsibility |',
      '| --- | --- |',
      '| Component | Base interface |',
    ].join('\n');

    const html = markdownToWordHtml(md);
    expect(html).toContain('color:#000000;');
    expect(html).toContain('<h2 style=');
    expect(html).toContain('font-weight:700;color:#000000;');
    expect(html).toContain('wrapped lines that should reflow.');
    expect(html).toContain('<ul style=');
    expect(html).toContain('border:1px solid #cbd5e1');
  });

  it('builds valid Microsoft Word RTF with stylesheet, bold headings, Unicode escapes, and tables', () => {
    const md = [
      '# Overview — Notes',
      '',
      'Use **Decorator** with `getCost()`.',
      '',
      '- Item one',
      '',
      '| Name | Role |',
      '| --- | --- |',
      '| Pizza | Base |',
    ].join('\n');

    const rtf = markdownToWordRtf(md);
    expect(rtf).toContain('{\\rtf1\\ansi');
    expect(rtf).toContain('{\\stylesheet');
    expect(rtf).toContain('\\s1\\sb');
    expect(rtf).toContain('\\u8212?');
    expect(rtf).toContain('{\\b Decorator}');
    expect(rtf).toContain('\\f1\\fs22 getCost()');
    expect(rtf).toContain('\\trowd');
    expect(rtf).toContain('\\cell\\row');
  });

  it('strips raw Markdown syntax when generating clean plain text', () => {
    const md = [
      '## Study Notes',
      '',
      '> Quoted **important** concept from [chapter](https://example.com).',
      '',
      '| Term | Meaning |',
      '| --- | --- |',
      '| API | Interface |',
    ].join('\n');

    const plain = markdownToPlainText(md);
    expect(plain).not.toContain('##');
    expect(plain).not.toContain('**');
    expect(plain).not.toContain('> ');
    expect(plain).not.toContain('| --- |');
    expect(plain).toContain('Study Notes');
    expect(plain).toContain('Quoted important concept from chapter.');
    expect(plain).toContain('API\tInterface');
  });

  it('formats embedded diagram notes cleanly instead of leaking raw markers', () => {
    const raw =
      'Intro text.\n\n[Embedded image 1: Oval diagram showing Pizza wrapped by Capsicum. Text inside image: "Pizza getCost()"]';
    const formatted = formatDocumentForClipboard(raw, true);
    expect(formatted).not.toContain('[Embedded image 1:');
    expect(formatted).toContain('Intro text.');
    expect(formatted).toContain('### Diagram / Image 1');
    expect(formatted).toContain('Oval diagram showing Pizza wrapped by Capsicum.');
  });
});
