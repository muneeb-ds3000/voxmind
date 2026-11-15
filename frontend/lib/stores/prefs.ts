'use client';

/**
 * Reading & audio preferences (brief §9.6, Decision 11).
 *
 * These are DISPLAY preferences, not account data, so they live in localStorage
 * under one versioned key — no backend, no schema change, and they apply
 * instantly. The reading-size and line-spacing values are pushed to CSS custom
 * properties on :root so the reading column (and only the reading column)
 * responds; UI chrome is never resized, because resizing the interface is the
 * browser's job.
 *
 * The library view mode (grid/list) is a display preference too, so it rides
 * here rather than in component state that would forget on reload.
 */

import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'voxmind.prefs.v1';

export type ReadingSize = 'S' | 'M' | 'L' | 'XL';
export type LineSpacing = '1.0' | '1.5' | '2.0';
export type ViewMode = 'grid' | 'list';
export type MotionPref = 'system' | 'reduced';
export type ReadingMode = 'standard' | 'bionic' | 'dyslexic';
export type AppTheme = 'paper' | 'sepia' | 'dark';

export interface Prefs {
  readingSize: ReadingSize;
  lineSpacing: LineSpacing;
  playbackSpeed: number;
  defaultMode: 'full_text' | 'summarize' | 'explain';
  /** Optional path (brief §8.4): auto-run the OPTIONAL embedded-image analysis
   *  after upload. Off by default — that pass costs real local compute. The
   *  required OCR path auto-triggers regardless; this only affects enrichment. */
  autoAnalyzeImages: boolean;
  reduceMotion: MotionPref;
  libraryView: ViewMode;
  readingMode: ReadingMode;
  theme: AppTheme;
}

const DEFAULTS: Prefs = {
  readingSize: 'M',
  lineSpacing: '1.5',
  playbackSpeed: 1,
  defaultMode: 'full_text',
  autoAnalyzeImages: false,
  reduceMotion: 'system',
  libraryView: 'grid',
  readingMode: 'standard',
  theme: 'paper',
};

const READING_SIZE_REM: Record<ReadingSize, string> = {
  S: '0.9375rem',
  M: '1.0625rem',
  L: '1.25rem',
  XL: '1.5rem',
};

let cache: Prefs = DEFAULTS;
const listeners = new Set<() => void>();

function read(): Prefs {
  if (typeof window === 'undefined') return DEFAULTS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    // Merge over defaults so a stored blob from an older build (missing a key)
    // never yields `undefined` for a preference.
    return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Prefs>) };
  } catch {
    return DEFAULTS;
  }
}

function applyToDom(prefs: Prefs): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--reading-size', READING_SIZE_REM[prefs.readingSize]);
  root.style.setProperty('--reading-leading', prefs.lineSpacing);
  root.dataset.theme = prefs.theme;
  if (prefs.readingMode === 'dyslexic') {
    root.classList.add('font-dyslexic-active');
  } else {
    root.classList.remove('font-dyslexic-active');
  }
}

/** Call once on the client to hydrate the cache from storage and paint the DOM. */
export function initPrefs(): void {
  cache = read();
  applyToDom(cache);
}

function persist(next: Prefs): void {
  cache = next;
  applyToDom(next);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* storage full or blocked — the in-memory cache still holds this session */
  }
  listeners.forEach((fn) => fn());
}

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
  persist({ ...cache, [key]: value });
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Read prefs reactively. SSR returns defaults; the client hydrates on mount. */
export function usePrefs(): Prefs {
  return useSyncExternalStore(
    subscribe,
    () => cache,
    () => DEFAULTS,
  );
}
