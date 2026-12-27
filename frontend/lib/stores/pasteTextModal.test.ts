/** @vitest-environment happy-dom */

import { describe, expect, it } from 'vitest';

import {
  buildPastedDocumentFile,
  derivePastedTitle,
  measurePastedText,
  sanitizePastedFilename,
  usePasteTextModalStore,
} from './pasteTextModal';

describe('pasteTextModal helpers & store', () => {
  it('derives clean titles from explicit input, Markdown headings, or fallback date', () => {
    const fixedDate = new Date(2026, 11, 27); // 2026-12-27 local

    expect(derivePastedTitle('Lecture 4 Notes', 'Body text', fixedDate)).toBe(
      'Lecture 4 Notes',
    );
    expect(
      derivePastedTitle('', '\n\n## **Software Testing Strategies:**\nDetails...', fixedDate),
    ).toBe('Software Testing Strategies');
    expect(derivePastedTitle('', '   - Bullet lead line\nMore text', fixedDate)).toBe(
      'Bullet lead line',
    );
    expect(derivePastedTitle('', '   ***\n   ', fixedDate)).toBe(
      'Pasted Note — 2026-12-27',
    );
  });

  it('sanitizes illegal Windows characters, duplicate extensions, and reserved names', () => {
    expect(sanitizePastedFilename('Chapter 17: Testing / QA?')).toBe(
      'Chapter 17 Testing QA.md',
    );
    expect(sanitizePastedFilename('my-notes.md')).toBe('my-notes.md');
    expect(sanitizePastedFilename('draft.txt')).toBe('draft.md');
    expect(sanitizePastedFilename('CON')).toBe('Pasted Note.md');
    expect(sanitizePastedFilename('trailing dots...  ')).toBe('trailing dots.md');
  });

  it('builds a UTF-8 Markdown File and measures words, read, and listen minutes', async () => {
    const body = '# Distributed Systems\r\n\r\nConsensus protocols keep replicas aligned.';
    const { file, filename, metrics } = buildPastedDocumentFile('', body);

    expect(filename).toBe('Distributed Systems.md');
    expect(file.name).toBe('Distributed Systems.md');
    expect(file.type).toContain('text/markdown');
    expect(metrics.wordCount).toBe(7);
    expect(metrics.readMinutes).toBe(1);
    expect(metrics.listenMinutes).toBe(1);

    const text = await file.text();
    expect(text).toBe('# Distributed Systems\n\nConsensus protocols keep replicas aligned.');
  });

  it('tracks empty metrics and modal open/close with optional folder preselection', () => {
    expect(measurePastedText('   ')).toEqual({
      wordCount: 0,
      charCount: 0,
      byteLength: 0,
      readMinutes: 0,
      listenMinutes: 0,
    });

    const store = usePasteTextModalStore.getState();
    store.open({ collectionId: 12 });
    expect(usePasteTextModalStore.getState().isOpen).toBe(true);
    expect(usePasteTextModalStore.getState().defaultCollectionId).toBe(12);

    store.close();
    expect(usePasteTextModalStore.getState().isOpen).toBe(false);
    expect(usePasteTextModalStore.getState().defaultCollectionId).toBeNull();
  });
});
