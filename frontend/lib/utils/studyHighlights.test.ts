import { describe, expect, it } from 'vitest';

import {
  collectFileBookmarks,
  compileStudyNotesMarkdown,
  computeAnchoredHighlightIds,
  findHighlightSpans,
  formatBookmarkSeconds,
  isSavedStudyNote,
  resolveAnchoredHighlightLines,
  selectHighlightsForBlock,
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

  it('matches wrapped PDF lines and extra whitespace transparently', () => {
    const hl = makeNote({
      id: 'wrap',
      quote: 'dynamically attach responsibilities to objects',
      color: 'blue',
    });
    const segments = splitTextByHighlights(
      'You can dynamically attach\nresponsibilities   to objects at runtime.',
      [hl],
    );
    expect(segments.filter((s) => s.highlight !== null).map((s) => s.highlight?.id)).toEqual([
      'wrap',
    ]);
  });

  it('prefers the newer highlight when two highlights match the exact same quote', () => {
    const older = makeNote({ id: 'old', quote: 'Decorator pattern', color: 'sunny' });
    const newer = makeNote({ id: 'new', quote: 'Decorator pattern', color: 'blue' });
    const segments = splitTextByHighlights('The Decorator pattern is structural.', [older, newer]);
    expect(segments.filter((s) => s.highlight !== null).map((s) => s.highlight?.id)).toEqual([
      'new',
    ]);
  });

  it('supports multi-line quotes via allowLineParts across blocks', () => {
    const multi = makeNote({
      id: 'multi',
      quote: 'First block statement\nSecond block follow-up',
      color: 'blue',
    });
    const spans = findHighlightSpans(
      'Second block follow-up appears inside this block.',
      [multi],
      { allowLineParts: true },
    );
    expect(spans).toHaveLength(1);
    expect(spans[0]?.highlight.id).toBe('multi');
  });
});

describe('isSavedStudyNote & block anchoring', () => {
  it('distinguishes note-less highlights from saved study notes', () => {
    expect(isSavedStudyNote(makeNote({ note: '' }))).toBe(false);
    expect(isSavedStudyNote(makeNote({ note: '   \n  ' }))).toBe(false);
    expect(isSavedStudyNote(makeNote({ note: 'Important definition' }))).toBe(true);
  });

  it('scopes anchored highlights to their target block and falls back when lines shift', () => {
    const source = ['First paragraph here.', '', '**Core Concept:** Repeated phrase here.', '', 'Repeated phrase here again.'].join('\n');
    const anchoredNote = makeNote({
      id: 'anchored',
      quote: 'Core Concept: Repeated phrase',
      block_line: 3,
      color: 'blue',
    });
    const shiftedNote = makeNote({
      id: 'shifted',
      quote: 'Repeated phrase',
      block_line: 99,
      color: 'mint',
    });

    const anchoredIds = computeAnchoredHighlightIds(source, [anchoredNote, shiftedNote]);
    expect(anchoredIds.has('anchored')).toBe(true);
    expect(anchoredIds.has('shifted')).toBe(false);

    const block3 = selectHighlightsForBlock([anchoredNote, shiftedNote], anchoredIds, 3, 3);
    const block5 = selectHighlightsForBlock([anchoredNote, shiftedNote], anchoredIds, 5, 5);
    expect(block3.map((n) => n.id)).toEqual(['anchored', 'shifted']);
    expect(block5.map((n) => n.id)).toEqual(['shifted']);
  });

  it('re-anchors highlights shifted >30 lines to the single nearest matching block without polluting duplicates', () => {
    const padding = Array.from({ length: 45 }, (_, i) => `Padding line ${i + 1}.`);
    const lines = [
      ...padding,
      'Repeated phrase appears here first.',
      'Middle filler line.',
      'Repeated phrase appears here later.',
    ];
    const source = lines.join('\n');
    const shifted = makeNote({
      id: 'moved',
      quote: 'Repeated phrase',
      block_line: 4, // originally near top, shifted down 42 lines after an edit
      color: 'sunny',
    });

    const resolved = resolveAnchoredHighlightLines(source, [shifted]);
    // Nearest match is line 46 (first occurrence), NOT line 48.
    expect(resolved.get('moved')).toBe(46);

    expect(selectHighlightsForBlock([shifted], resolved, 46, 46).map((n) => n.id)).toEqual(['moved']);
    expect(selectHighlightsForBlock([shifted], resolved, 48, 48)).toEqual([]);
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
