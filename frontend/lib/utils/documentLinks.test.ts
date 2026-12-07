import { describe, expect, it } from 'vitest';

import {
  formatLinkTooltip,
  linkifyDocumentMarkdown,
  normalizeExternalHref,
} from './documentLinks';

describe('documentLinks', () => {
  it('links bare domain paths, bare domains, www URLs, and emails while preserving line numbers', () => {
    const input = [
      'Scan the code or go to infobooks.org',
      'Thousands of PDF books: infobooks.org/free-pdf-books/.',
      'Other languages: In Spanish: infolibros.org/libro/la-metamorfosis-franz-kafka/ In French: infolivres.org/livro/a/',
      'Contact support@infobooks.org or visit https://www.example.com/docs?q=1.',
      'Code ref `infobooks.org/in-code` and filenames main.ts app.py v1.0 e.g. Node.js stay plain.',
    ].join('\n');

    const output = linkifyDocumentMarkdown(input);
    const outLines = output.split('\n');
    expect(outLines).toHaveLength(5);

    expect(outLines[0]).toBe('Scan the code or go to [infobooks.org](https://infobooks.org)');
    expect(outLines[1]).toBe(
      'Thousands of PDF books: [infobooks.org/free-pdf-books/](https://infobooks.org/free-pdf-books/).',
    );
    expect(outLines[2]).toContain(
      '[infolibros.org/libro/la-metamorfosis-franz-kafka/](https://infolibros.org/libro/la-metamorfosis-franz-kafka/)',
    );
    expect(outLines[3]).toContain('[support@infobooks.org](mailto:support@infobooks.org)');
    expect(outLines[3]).toContain('[https://www.example.com/docs?q=1](https://www.example.com/docs?q=1).');
    expect(outLines[4]).toContain('`infobooks.org/in-code`');
    expect(outLines[4]).toContain('main.ts app.py v1.0 e.g. Node.js');
  });

  it('skips fenced code blocks and embedded image blocks', () => {
    const input = [
      '```ts',
      'const u = "https://example.com/test";',
      '```',
      '[Embedded image 1: Cover shows infobooks.org]',
    ].join('\n');

    expect(linkifyDocumentMarkdown(input)).toBe(input);
  });

  it('normalizes safe hrefs and blocks unsafe schemes', () => {
    expect(normalizeExternalHref('infobooks.org')).toBe('https://infobooks.org');
    expect(normalizeExternalHref('user@example.com')).toBe('mailto:user@example.com');
    expect(normalizeExternalHref('mailto:user@example.com')).toBe('mailto:user@example.com');
    expect(normalizeExternalHref('tel:+15551234')).toBe('tel:+15551234');
    expect(normalizeExternalHref('javascript:alert(1)')).toBeNull();
    expect(normalizeExternalHref('file:///C:/secret.txt')).toBeNull();
    expect(formatLinkTooltip('mailto:user@example.com')).toBe('Ctrl+Click to email user@example.com');
  });
});
