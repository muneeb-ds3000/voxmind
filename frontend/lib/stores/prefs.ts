'use client';

/**
 * Reading, appearance & workspace lock preferences (localStorage-backed).
 */

import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'voxmind.prefs.v1';

export type ReadingSize = 'S' | 'M' | 'L' | 'XL';
export type LineSpacing = '1.0' | '1.5' | '2.0';
export type ReadingFont = 'sans' | 'serif';
export type ReadingWidth = 'focused' | 'wide';
export type ViewMode = 'grid' | 'list';
export type LibraryCardStyle = 'minimal' | 'preview';
export type MotionPref = 'system' | 'reduced';
export type ReadingMode = 'standard' | 'bionic' | 'dyslexic';
export type ReadingLayoutPreset = 'auto' | 'study' | 'academic' | 'book' | 'slides';
export type ReadAlongHighlightColor = 'blue' | 'mint' | 'violet' | 'amber' | 'rose';

const VALID_LAYOUT_PRESETS: ReadonlySet<string> = new Set([
  'auto',
  'study',
  'academic',
  'book',
  'slides',
]);
export type AppTheme = 'paper' | 'sepia' | 'sage' | 'dark' | 'midnight' | 'nord' | 'system';

export interface ReadAlongHighlightMeta {
  id: ReadAlongHighlightColor;
  label: string;
  swatch: string;
  darkSwatch: string;
}

export const READ_ALONG_HIGHLIGHT_COLORS: readonly ReadAlongHighlightMeta[] = [
  { id: 'blue', label: 'Blue', swatch: '#DBEAFE', darkSwatch: '#3B82F6' },
  { id: 'mint', label: 'Mint', swatch: '#D1FAE5', darkSwatch: '#10B981' },
  { id: 'violet', label: 'Violet', swatch: '#EDE9FE', darkSwatch: '#8B5CF6' },
  { id: 'amber', label: 'Amber', swatch: '#FEF08A', darkSwatch: '#F59E0B' },
  { id: 'rose', label: 'Rose', swatch: '#FFE4E6', darkSwatch: '#F43F5E' },
] as const;

const VALID_READ_HIGHLIGHTS: ReadonlySet<string> = new Set([
  'blue',
  'mint',
  'violet',
  'amber',
  'rose',
]);
export type AutoLockMinutes = 0 | 5 | 15 | 30;
export type AutoSignOutHours = 0 | 1 | 8 | 24 | 168;

export interface CuratedThemeMeta {
  id: AppTheme;
  label: string;
  description: string;
  swatchBg: string;
  swatchCard: string;
  swatchAccent: string;
  isDark: boolean;
}

export const CURATED_THEMES: readonly CuratedThemeMeta[] = [
  {
    id: 'paper',
    label: 'Paper',
    description: 'Warm white studio',
    swatchBg: '#FFFDF7',
    swatchCard: '#FFFFFF',
    swatchAccent: '#4D96FF',
    isDark: false,
  },
  {
    id: 'sepia',
    label: 'Warm Sepia',
    description: 'Soft cream book page',
    swatchBg: '#F4ECD8',
    swatchCard: '#FAF4E6',
    swatchAccent: '#2563EB',
    isDark: false,
  },
  {
    id: 'sage',
    label: 'Sage Paper',
    description: 'Low-glare botanical',
    swatchBg: '#EEF3EE',
    swatchCard: '#F8FBF8',
    swatchAccent: '#1E7E62',
    isDark: false,
  },
  {
    id: 'dark',
    label: 'Night Slate',
    description: 'Balanced dark slate',
    swatchBg: '#0F141B',
    swatchCard: '#1C2430',
    swatchAccent: '#60A5FA',
    isDark: true,
  },
  {
    id: 'midnight',
    label: 'Midnight OLED',
    description: 'Deep pitch ink',
    swatchBg: '#07090D',
    swatchCard: '#10141C',
    swatchAccent: '#60A5FA',
    isDark: true,
  },
  {
    id: 'nord',
    label: 'Nord Twilight',
    description: 'Cool arctic slate',
    swatchBg: '#1E2430',
    swatchCard: '#283040',
    swatchAccent: '#88C0D0',
    isDark: true,
  },
  {
    id: 'system',
    label: 'Match OS',
    description: 'Follow Windows theme',
    swatchBg: '#E7ECF2',
    swatchCard: '#1C2430',
    swatchAccent: '#4D96FF',
    isDark: false,
  },
] as const;

export const DARK_THEMES: ReadonlySet<string> = new Set(['dark', 'midnight', 'nord']);

export function resolveThemeName(theme: AppTheme): Exclude<AppTheme, 'system'> {
  if (theme !== 'system') return theme;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'paper';
}

export interface Prefs {
  readingSize: ReadingSize;
  lineSpacing: LineSpacing;
  readingFont: ReadingFont;
  readingWidth: ReadingWidth;
  playbackSpeed: number;
  audioVolume: number;
  defaultMode: 'full_text' | 'summarize' | 'explain';
  autoAnalyzeImages: boolean;
  reduceMotion: MotionPref;
  libraryView: ViewMode;
  libraryCardStyle: LibraryCardStyle;
  readingMode: ReadingMode;
  readingLayoutPreset: ReadingLayoutPreset;
  readAlongHighlightColor: ReadAlongHighlightColor;
  theme: AppTheme;
  autoLockMinutes: AutoLockMinutes;
  autoSignOutHours: AutoSignOutHours;
}

const DEFAULTS: Prefs = {
  readingSize: 'M',
  lineSpacing: '1.5',
  readingFont: 'sans',
  readingWidth: 'wide',
  playbackSpeed: 1,
  audioVolume: 1,
  defaultMode: 'full_text',
  autoAnalyzeImages: false,
  reduceMotion: 'system',
  libraryView: 'grid',
  libraryCardStyle: 'minimal',
  readingMode: 'standard',
  readingLayoutPreset: 'auto',
  readAlongHighlightColor: 'blue',
  theme: 'paper',
  autoLockMinutes: 0,
  autoSignOutHours: 0,
};

const READING_SIZE_REM: Record<ReadingSize, string> = {
  S: '0.9375rem',
  M: '1.0625rem',
  L: '1.25rem',
  XL: '1.5rem',
};

let cache: Prefs = DEFAULTS;
let hydrated = false;
let osThemeListenerBound = false;
let unloadListenerBound = false;
let lastSentTheme: string | null = null;
let themeIpcTimer: ReturnType<typeof setTimeout> | null = null;
let storageWriteTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function getClientSnapshot(): Prefs {
  if (!hydrated && typeof window !== 'undefined') {
    hydrated = true;
    cache = read();
  }
  return cache;
}

function read(): Prefs {
  if (typeof window === 'undefined') return DEFAULTS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<Prefs>;
    const merged = { ...DEFAULTS, ...parsed };
    if (
      merged.audioVolume < 0 ||
      merged.audioVolume > 1 ||
      !Number.isFinite(merged.audioVolume)
    ) {
      merged.audioVolume = 1;
    }
    if (
      typeof merged.readAlongHighlightColor !== 'string' ||
      !VALID_READ_HIGHLIGHTS.has(merged.readAlongHighlightColor)
    ) {
      merged.readAlongHighlightColor = 'blue';
    }
    if (
      merged.libraryCardStyle !== 'minimal' &&
      merged.libraryCardStyle !== 'preview'
    ) {
      merged.libraryCardStyle = 'minimal';
    }
    if (
      typeof merged.readingLayoutPreset !== 'string' ||
      !VALID_LAYOUT_PRESETS.has(merged.readingLayoutPreset)
    ) {
      merged.readingLayoutPreset = 'auto';
    }
    return merged;
  } catch {
    return DEFAULTS;
  }
}

function applyToDom(prefs: Prefs): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const resolvedTheme = resolveThemeName(prefs.theme);

  root.style.setProperty('--reading-size', READING_SIZE_REM[prefs.readingSize]);
  root.style.setProperty('--reading-leading', prefs.lineSpacing);
  root.style.setProperty(
    '--reading-font',
    prefs.readingFont === 'serif'
      ? "Georgia, Cambria, 'Times New Roman', serif"
      : 'var(--font-body)',
  );
  root.style.setProperty(
    '--reading-width',
    prefs.readingWidth === 'focused' ? '72ch' : '100%',
  );
  root.dataset.theme = resolvedTheme;
  root.dataset.readHighlight = VALID_READ_HIGHLIGHTS.has(prefs.readAlongHighlightColor)
    ? prefs.readAlongHighlightColor
    : 'blue';

  if (prefs.readingMode === 'dyslexic') {
    root.classList.add('font-dyslexic-active');
  } else {
    root.classList.remove('font-dyslexic-active');
  }

  if (prefs.theme !== lastSentTheme) {
    const themeToSend = prefs.theme;
    if (themeIpcTimer !== null) clearTimeout(themeIpcTimer);
    themeIpcTimer = setTimeout(() => {
      themeIpcTimer = null;
      if (lastSentTheme === themeToSend) return;
      lastSentTheme = themeToSend;
      try {
        const bridge = (
          window as Window & {
            voxmindDesktop?: { setTheme?: (theme: string) => Promise<boolean> | void };
          }
        ).voxmindDesktop;
        void bridge?.setTheme?.(themeToSend);
      } catch {
        /* ignore IPC notification errors outside Electron */
      }
    }, 25);
  }
}

function writePrefsToStorage(next: Prefs): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* storage full or blocked — the in-memory cache still holds this session */
  }
}

function flushPendingStorageWrite(): void {
  if (storageWriteTimer !== null) {
    clearTimeout(storageWriteTimer);
    storageWriteTimer = null;
    if (typeof window !== 'undefined') {
      writePrefsToStorage(cache);
    }
  }
}

/** Call once on the client to hydrate the cache from storage and paint the DOM. */
export function initPrefs(): void {
  hydrated = true;
  cache = read();
  applyToDom(cache);
  listeners.forEach((fn) => fn());

  if (!unloadListenerBound && typeof window !== 'undefined') {
    unloadListenerBound = true;
    window.addEventListener('beforeunload', flushPendingStorageWrite);
  }

  if (!osThemeListenerBound && typeof window !== 'undefined' && window.matchMedia) {
    osThemeListenerBound = true;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', () => {
      if (cache.theme === 'system') {
        applyToDom(cache);
        listeners.forEach((fn) => fn());
      }
    });
  }
}

function persist(next: Prefs, { debounced = false }: { debounced?: boolean } = {}): void {
  hydrated = true;
  cache = next;
  applyToDom(next);
  if (debounced) {
    if (storageWriteTimer !== null) clearTimeout(storageWriteTimer);
    storageWriteTimer = setTimeout(() => {
      storageWriteTimer = null;
      writePrefsToStorage(cache);
    }, 150);
  } else {
    if (storageWriteTimer !== null) {
      clearTimeout(storageWriteTimer);
      storageWriteTimer = null;
    }
    writePrefsToStorage(next);
  }
  listeners.forEach((fn) => fn());
}

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
  persist({ ...getClientSnapshot(), [key]: value }, { debounced: key === 'audioVolume' });
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Read prefs reactively. SSR returns defaults; the client hydrates on mount. */
export function usePrefs(): Prefs {
  return useSyncExternalStore(
    subscribe,
    getClientSnapshot,
    () => DEFAULTS,
  );
}
