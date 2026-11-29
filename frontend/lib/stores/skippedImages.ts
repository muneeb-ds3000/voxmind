'use client';

/**
 * Which documents the reader has waved off the image-analysis prompt for.
 *
 * "Skip for now" used to call a scroll handler pointed at the images section —
 * a section that, by definition, does not exist yet: it is rendered from the
 * `[Embedded image N: …]` markers that analysis itself produces. So the button
 * looked up nothing, scrolled nowhere, and appeared broken, because it was.
 *
 * What it should do is dismiss the prompt. That also settles why "Analyze
 * images" appeared twice: the card is the *decision* and the provenance badge
 * beside the output is the *label with a remedy attached* ("Text only — 2
 * images not included · Analyze images and redo"). They were never meant to
 * share the screen; the card simply had no way to leave. Now it does, and the
 * badge stays as the quiet, permanent way back in.
 *
 * `sessionStorage`, deliberately. "For now" is exactly a session: the answer
 * survives a reload and moving between documents, and is gone next time the app
 * is opened — so a skip is never a decision the reader has to remember making,
 * and nothing accumulates in storage for files that no longer exist.
 */

import { useCallback, useSyncExternalStore } from 'react';

const STORAGE_KEY = 'voxmind.skippedImages.v1';

const listeners = new Set<() => void>();

function read(): number[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((n) => typeof n === 'number') : [];
  } catch {
    // A storage failure must never cost the reader the page. Private-mode
    // browsers throw on access, and the honest answer there is "nothing skipped".
    return [];
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

export function skipImageAnalysis(fileId: number): void {
  if (typeof window === 'undefined') return;
  const next = Array.from(new Set([...read(), fileId]));
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore: the dismissal simply will not outlive this render. Better than
    // throwing out of a click handler.
  }
  emit();
}

export function unskipImageAnalysis(fileId: number): void {
  if (typeof window === 'undefined') return;
  const next = read().filter((id) => id !== fileId);
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore: storage failure must not throw out of a click handler.
  }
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
    // The server renders nothing skipped: there is no sessionStorage during
    // SSR, and showing the prompt is the safe default to hydrate from.
    () => false,
  );
  const skip = useCallback(() => skipImageAnalysis(fileId), [fileId]);
  const unskip = useCallback(() => unskipImageAnalysis(fileId), [fileId]);
  return [skipped, skip, unskip];
}
