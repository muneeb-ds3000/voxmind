'use client';

import { create } from 'zustand';

/** Maximum UTF-8 byte size accepted in the Paste Text modal (well under 50 MB backend cap). */
export const MAX_PASTE_BYTES = 10 * 1024 * 1024;

const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

export interface PasteTextModalState {
  isOpen: boolean;
  defaultCollectionId: number | null;
  setDefaultCollectionId: (collectionId: number | null) => void;
  open: (options?: { collectionId?: number | null }) => void;
  close: () => void;
}

export const usePasteTextModalStore = create<PasteTextModalState>((set) => ({
  isOpen: false,
  defaultCollectionId: null,
  setDefaultCollectionId: (collectionId) => set({ defaultCollectionId: collectionId }),
  open: (options) =>
    set({
      isOpen: true,
      defaultCollectionId:
        typeof options?.collectionId === 'number' ? options.collectionId : null,
    }),
  close: () => set({ isOpen: false, defaultCollectionId: null }),
}));

function formatFallbackDate(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Derive a clean human title from either the user's explicit title input or
 * the first meaningful line of pasted content.
 */
export function derivePastedTitle(
  explicitTitle: string,
  body: string,
  now: Date = new Date(),
): string {
  const manual = explicitTitle.trim();
  if (manual) return manual;

  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  for (const rawLine of lines) {
    const cleaned = rawLine
      // Strip leading Markdown headings, blockquote markers, and list bullets.
      .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+•]\s+|\d+[.)]\s+)+/, '')
      // Strip wrapping Markdown emphasis/code markers for a clean filename.
      .replace(/[*_`~]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[:;,.!?]+$/, '')
      .trim();

    if (cleaned.length >= 2 && /[A-Za-z0-9]/.test(cleaned)) {
      if (cleaned.length <= 60) return cleaned;
      const sliced = cleaned.slice(0, 60);
      const lastSpace = sliced.lastIndexOf(' ');
      return (lastSpace >= 20 ? sliced.slice(0, lastSpace) : sliced).trim();
    }
  }

  return `Pasted Note — ${formatFallbackDate(now)}`;
}

/**
 * Convert an arbitrary title string into a safe `.md` filename across Windows
 * and POSIX filesystems.
 */
export function sanitizePastedFilename(rawTitle: string): string {
  let base = rawTitle
    .trim()
    // Strip an explicit .md / .markdown / .txt extension so we don't double-suffix.
    .replace(/\.(?:md|markdown|txt)$/i, '')
    // Replace illegal filename characters and control chars.
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // Windows rejects trailing dots and spaces on filenames.
    .replace(/[. ]+$/g, '')
    .trim();

  if (base.length > 80) {
    base = base.slice(0, 80).replace(/[. ]+$/g, '').trim();
  }

  if (!base || WINDOWS_RESERVED_NAMES.has(base.toUpperCase())) {
    base = 'Pasted Note';
  }

  return `${base}.md`;
}

export interface PastedTextMetrics {
  wordCount: number;
  charCount: number;
  byteLength: number;
  readMinutes: number;
  listenMinutes: number;
}

export function measurePastedText(body: string): PastedTextMetrics {
  const normalized = body.replace(/\r\n?/g, '\n').trim();
  if (!normalized) {
    return {
      wordCount: 0,
      charCount: 0,
      byteLength: 0,
      readMinutes: 0,
      listenMinutes: 0,
    };
  }
  const wordCount = normalized
    .split(/\s+/)
    .filter((tok) => /[\p{L}\p{N}]/u.test(tok)).length;
  const charCount = normalized.length;
  const byteLength =
    typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(normalized).byteLength
      : normalized.length;
  return {
    wordCount,
    charCount,
    byteLength,
    readMinutes: wordCount > 0 ? Math.max(1, Math.round(wordCount / 220)) : 0,
    listenMinutes: wordCount > 0 ? Math.max(1, Math.round(wordCount / 155)) : 0,
  };
}

/**
 * Wrap pasted text into a UTF-8 `.md` `File` so it flows straight through
 * VoxMind's existing upload, deduplication, Unified structuring, RAG indexing,
 * TTS, Summary, Explain, Study Pack, and Diagram Studio pipelines.
 */
export function buildPastedDocumentFile(
  explicitTitle: string,
  body: string,
  now: Date = new Date(),
): {
  file: File;
  filename: string;
  metrics: PastedTextMetrics;
} {
  const normalizedBody = body.replace(/\r\n?/g, '\n').trim();
  const title = derivePastedTitle(explicitTitle, normalizedBody, now);
  const filename = sanitizePastedFilename(title);
  const metrics = measurePastedText(normalizedBody);
  const file = new File([normalizedBody], filename, {
    type: 'text/markdown;charset=utf-8',
  });
  return { file, filename, metrics };
}
