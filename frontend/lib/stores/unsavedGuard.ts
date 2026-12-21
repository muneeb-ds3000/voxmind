'use client';

/**
 * Lightweight coordination registry for:
 * 1. Guarding programmatic `router.push(...)` navigations (Command Palette,
 *    Notification Center, AudioDock "Jump to line") when an active editor has
 *    unsaved changes.
 * 2. Tracking active synchronous Study AI jobs (podcast synthesis, study pack,
 *    diagram generation, chat, rewrite) so idle Auto Sign-Out never fires mid-job.
 */

type NavigationGuard = (proceed: () => void) => boolean;

const navGuards = new Set<NavigationGuard>();
let activeSyncJobCount = 0;

export function registerUnsavedGuard(guard: NavigationGuard): () => void {
  navGuards.add(guard);
  return () => {
    navGuards.delete(guard);
  };
}

export function requestGuardedNavigate(proceed: () => void): boolean {
  for (const guard of navGuards) {
    if (guard(proceed)) {
      return false;
    }
  }
  proceed();
  return true;
}

export function hasUnsavedChanges(): boolean {
  return navGuards.size > 0;
}

export function beginSyncJob(): () => void {
  activeSyncJobCount += 1;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    activeSyncJobCount = Math.max(0, activeSyncJobCount - 1);
  };
}

export function trackSyncJob<T>(promise: Promise<T>): Promise<T> {
  const end = beginSyncJob();
  return promise.finally(end);
}

export function hasActiveSyncJobs(): boolean {
  return activeSyncJobCount > 0;
}
