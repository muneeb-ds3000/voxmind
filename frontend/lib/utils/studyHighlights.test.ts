import { describe, expect, it } from 'vitest';

import {
  collectFileBookmarks,
  compileStudyNotesMarkdown,
  formatBookmarkSeconds,
  splitTextByHighlights,
  type HighlightableNote,
} from './studyHighlights';

function makeNote(overrides: Partial<HighlightableNote> = {}): HighlightableNote {
  return {
    id: 'n1',
    mode: 'full_text',
    quote: 'Decorator pattern',
    note: 'Wraps behavior dynamically at runtime.',
    color: 'sunny',
    block_line: 4,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('splitTextByHighlights', () => {
  it('returns plain segment when there are no matching highlights', () => {
    const segments = splitTextByHighlights('Plain study sentence.', [
      makeNote({ quote: 'Something else' }),
    ]);
    expect(segments).toEqual([{ text: 'Plain study sentence.', highlight: null }]);
  });

  it('splits single and multiple disjoint highlights in document order', () => {
    const h1 = makeNote({ id: 'h1', quote: 'Observer', color: 'blue' });
    const h2 = makeNote({ id: 'h2', quote: 'loose coupling', color: 'mint' });
    const segments = splitTextByHighlights(
      'The Observer pattern promotes loose coupling between subjects and listeners.',
      [h1, h2],
    );
    expect(segments.map((s) => [s.text, s.highlight?.id ?? null])).toEqual([
      ['The ', null],
      ['Observer', 'h1'],
      [' pattern promotes ', null],
      ['loose coupling', 'h2'],
      [' between subjects and listeners.', null],
    ]);
  });

  it('prefers the longer highlight when quotes overlap cleanly', () => {
    const shortNote = makeNote({ id: 'short', quote: 'Decorator' });
    const longNote = makeNote({ id: 'long', quote: 'Decorator design pattern', color: 'coral' });
    const segments = splitTextByHighlights(
      'Understanding the Decorator design pattern helps structure extensions.',
      [shortNote, longNote],
    );
    expect(segments.filter((s) => s.highlight !== null).map((s) => s.highlight?.id)).toEqual([
      'long',
    ]);
  });
});

describe('bookmark helpers and Markdown export compiler', () => {
  it('collects only tracks belonging to the requested file sorted by timestamp', () => {
    const collected = collectFileBookmarks(42, {
      '42:full_text': [
        { id: 'b2', time: 125, label: 'Late point', createdAt: '' },
        { id: 'b1', time: 18, label: 'Opening definition', createdAt: '' },
      ],
      '42:summarize': [{ id: 'b3', time: 45, label: 'Key takeaway', createdAt: '' }],
      '99:full_text': [{ id: 'other', time: 10, label: 'Wrong doc', createdAt: '' }],
    });
    expect(collected.map((b) => `${b.mode}:${b.timeLabel}:${b.label}`)).toEqual([
      'full_text:0:18:Opening definition',
      'full_text:2:05:Late point',
      'summarize:0:45:Key takeaway',
    ]);
    expect(formatBookmarkSeconds(0)).toBe('0:00');
  });

  it('compiles highlights, notes, and bookmarks into structured Markdown', () => {
    const md = compileStudyNotesMarkdown(
      'Architecture.pdf',
      [
        makeNote({ id: 'a', mode: 'full_text', quote: 'Open-Closed Principle', note: 'Extend without edits.', color: 'blue' }),
        makeNote({ id: 'b', mode: 'summarize', quote: '', note: 'Review diagram before quiz.', color: 'coral' }),
      ],
      [{ mode: 'full_text', time_label: '1:05', label: 'Important example' }],
    );
    expect(md).toContain('# Architecture.pdf — Study Notes');
    expect(md).toContain('## Full Text');
    expect(md).toContain('> Open-Closed Principle');
    expect(md).toContain('**Study Note:** Extend without edits.');
    expect(md).toContain('## Summary');
    expect(md).toContain('Review diagram before quiz.');
    expect(md).toContain('## Audio Bookmarks');
    expect(md).toContain('**1:05** (Full Text) — Important example');
  });
});
