'use client';

/**
 * Per-account persistent registry of documents whose optional image-analysis
 * prompt has been skipped.
 *
 * Skipping the prompt hides `ImageAnalysisCard` permanently for that document
 * across page reloads and desktop app restarts. The user always retains an
 * explicit re-entry point via the header "N Visuals Pending" badge or the
 * "Analyze images and redo" link next to the "Text only" provenance chip,
 * which calls `unskipImageAnalysis(fileId)` so they can preview/select images
 * or click Skip again.
 *
 * Scoped per user ID (`voxmind.skippedImages.v2:user:<id>`) so separate local
 * accounts on a shared machine never leak dismissal state across profiles.
 */

import { useCallback, useSyncExternalStore } from 'react';

const LEGACY_SESSION_KEY = 'voxmind.skippedImages.v1';
const USER_STORAGE_PREFIX = 'voxmind.skippedImages.v2:user:';
const FALLBACK_STORAGE_KEY = 'voxmind.skippedImages.v2:default';

let activeUserId: number | null = null;
const listeners = new Set<() => void>();

function storageKeyForUser(userId: number | null): string {
  return userId !== null ? `${USER_STORAGE_PREFIX}${userId}` : FALLBACK_STORAGE_KEY;
}

function parseIds(raw: string | null): number[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? Array.from(
          new Set(
            parsed.filter(
              (n): n is number => typeof n === 'number' && Number.isFinite(n),
            ),
          ),
        )
      : [];
  } catch {
    return [];
  }
}

function read(userId: number | null = activeUserId): number[] {
  if (typeof window === 'undefined') return [];
  try {
    return parseIds(window.localStorage.getItem(storageKeyForUser(userId)));
  } catch {
    // A storage failure must never cost the reader the page.
    return [];
  }
}

function write(ids: number[], userId: number | null = activeUserId): void {
  if (typeof window === 'undefined') return;
  const deduped = Array.from(
    new Set(ids.filter((n) => typeof n === 'number' && Number.isFinite(n))),
  );
  try {
    window.localStorage.setItem(storageKeyForUser(userId), JSON.stringify(deduped));
  } catch {
    // Ignore: storage failure must not throw out of a click handler.
  }
}

function migrateLegacySessionSkips(userId: number | null): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = window.sessionStorage.getItem(LEGACY_SESSION_KEY);
    if (!raw) return;
    const legacyIds = parseIds(raw);
    window.sessionStorage.removeItem(LEGACY_SESSION_KEY);
    if (legacyIds.length === 0) return;
    const existing = read(userId);
    write([...existing, ...legacyIds], userId);
  } catch {
    // Best-effort migration only.
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

/**
 * Scope skipped-image dismissals to the currently signed-in local account.
 * Called from AppLayout whenever `user?.id` changes.
 */
export function setSkippedImagesUser(userId: number | null): void {
  const changed = activeUserId !== userId;
  activeUserId = userId;
  migrateLegacySessionSkips(userId);
  if (changed) emit();
}

export function isImageAnalysisSkipped(fileId: number): boolean {
  return read().includes(fileId);
}

export function skipImageAnalysis(fileId: number): void {
  if (typeof window === 'undefined') return;
  write([...read(), fileId]);
  emit();
}

export function unskipImageAnalysis(fileId: number): void {
  if (typeof window === 'undefined') return;
  const current = read();
  if (!current.includes(fileId)) return;
  write(current.filter((id) => id !== fileId));
  emit();
}

/** Remove deleted file IDs so localStorage never accumulates stale entries. */
export function clearSkippedImages(fileIds: number[]): void {
  if (typeof window === 'undefined' || fileIds.length === 0) return;
  const drop = new Set(fileIds);
  const current = read();
  const next = current.filter((id) => !drop.has(id));
  if (next.length === current.length) return;
  write(next);
  emit();
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** Whether this document's image prompt has been dismissed, and how to skip/unskip it. */
export function useImageAnalysisSkipped(
  fileId: number,
): [boolean, () => void, () => void] {
  const skipped = useSyncExternalStore(
    subscribe,
    () => read().includes(fileId),
    // Server snapshot: nothing skipped during SSR; showing the prompt is safe default.
    () => false,
  );
  const skip = useCallback(() => skipImageAnalysis(fileId), [fileId]);
  const unskip = useCallback(() => unskipImageAnalysis(fileId), [fileId]);
  return [skipped, skip, unskip];
}
