/**
 * Persist and restore vertical reading scroll position per document & output mode.
 */

import type { OutputMode } from '@/types/api';

const STORAGE_KEY = 'voxmind.reading.scroll.v1';
const MAX_ENTRIES = 50;

interface ScrollEntry {
  y: number;
  updatedAt: number;
}

function entryKey(fileId: number, mode: OutputMode): string {
  return `${fileId}:${mode}`;
}

function readMap(): Record<string, ScrollEntry> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, ScrollEntry>) : {};
  } catch {
    return {};
  }
}

export function getSavedScrollY(fileId: number, mode: OutputMode): number {
  if (!Number.isFinite(fileId)) return 0;
  const entry = readMap()[entryKey(fileId, mode)];
  if (!entry || typeof entry.y !== 'number' || !Number.isFinite(entry.y) || entry.y < 80) {
    return 0;
  }
  return Math.round(entry.y);
}

export function saveScrollY(fileId: number, mode: OutputMode, y: number): void {
  if (typeof window === 'undefined' || !Number.isFinite(fileId) || !Number.isFinite(y)) return;
  const map = readMap();
  const key = entryKey(fileId, mode);
  if (y < 80) {
    if (key in map) {
      delete map[key];
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
      } catch {
        /* ignore storage quota failures */
      }
    }
    return;
  }

  if (key in map) delete map[key];
  map[key] = { y: Math.round(y), updatedAt: Date.now() };
  const keys = Object.keys(map);
  if (keys.length > MAX_ENTRIES) {
    const excess = keys.length - MAX_ENTRIES;
    keys
      .map((k, idx) => ({ k, idx, ts: map[k]?.updatedAt ?? 0 }))
      .sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.idx - b.idx))
      .slice(0, excess)
      .forEach((entry) => {
        delete map[entry.k];
      });
  }

  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* ignore storage quota failures */
  }
}
