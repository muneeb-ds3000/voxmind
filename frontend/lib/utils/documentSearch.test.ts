import { describe, expect, it } from 'vitest';

import {
  findDocumentMatches,
  replaceAllDocumentMatches,
  replaceSingleMatch,
} from './documentSearch';

describe('documentSearch', () => {
  it('supports case-insensitive and case-sensitive search', () => {
    const src = 'Decorator pattern wraps Coffee with Milk. Another decorator.';
    const insensitive = findDocumentMatches(src, 'decorator', {
      caseSensitive: false,
      wholeWord: false,
    });
    expect(insensitive).toHaveLength(2);
    expect(insensitive[0].matchedText).toBe('Decorator');
    expect(insensitive[1].matchedText).toBe('decorator');

    const sensitive = findDocumentMatches(src, 'decorator', {
      caseSensitive: true,
      wholeWord: false,
    });
    expect(sensitive).toHaveLength(1);
    expect(sensitive[0].start).toBe(50);
  });

  it('respects wholeWord boundaries and skips fenced language lines', () => {
    const src = [
      '# Python Decorator',
      '',
      '```python',
      'def python_helper():',
      '    return "python"',
      '```',
      '',
      'pythonic vs python.',
    ].join('\n');

    const wholeHits = findDocumentMatches(src, 'python', {
      caseSensitive: false,
      wholeWord: true,
    });
    // Should match heading "Python" and literal "python" (string + final word),
    // skipping ```python fence line and "python_helper" / "pythonic".
    expect(wholeHits.map((m) => m.matchedText)).toEqual(['Python', 'python', 'python']);
  });

  it('replaces single and all occurrences safely even with $ patterns or self-matches', () => {
    const src = 'cat and cat sat near catalog';
    const matches = findDocumentMatches(src, 'cat', {
      caseSensitive: true,
      wholeWord: true,
    });
    expect(matches).toHaveLength(2);

    const single = replaceSingleMatch(src, matches[1], '$&dog');
    expect(single).toBe('cat and $&dog sat near catalog');

    const replacedAll = replaceAllDocumentMatches(src, matches, 'caterpillar');
    expect(replacedAll).toBe('caterpillar and caterpillar sat near catalog');
  });
});
