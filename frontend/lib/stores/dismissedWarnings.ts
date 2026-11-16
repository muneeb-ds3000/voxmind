'use client';

/**
 * Persistent per-file dismissal for stale-output and stale-audio notices.
 *
 * Keyed by `(fileId, warnKey) -> staleSignature` in `localStorage` so closing a
 * banner keeps it hidden permanently across document revisits and browser reloads,
 * while automatically reappearing only if a subsequent edit or enrichment creates
 * a new mismatch signature.
 */

import { useCallback, useSyncExternalStore } from 'react';

const STORAGE_KEY = 'voxmind.dismissedWarnings.v1';

const listeners = new Set<() => void>();

function readAll(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, string>;
  } catch {
    return {};
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

export function dismissWarningSignature(
  fileId: number,
  warnKey: string,
  signature: string,
): void {
  if (typeof window === 'undefined' || !signature) return;
  const fullKey = `${fileId}:${warnKey}`;
  const next = { ...readAll(), [fullKey]: signature };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage quota failures */
  }
  emit();
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** Whether `warnKey` for `fileId` was dismissed for `signature`, plus a dismiss callback. */
export function useDismissedWarning(
  fileId: number,
  warnKey: string,
  signature: string,
): [boolean, () => void] {
  const fullKey = `${fileId}:${warnKey}`;
  const dismissed = useSyncExternalStore(
    subscribe,
    () => Boolean(signature && readAll()[fullKey] === signature),
    () => false,
  );
  const dismiss = useCallback(
    () => dismissWarningSignature(fileId, warnKey, signature),
    [fileId, warnKey, signature],
  );
  return [dismissed, dismiss];
}
