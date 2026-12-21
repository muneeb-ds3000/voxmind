import { describe, expect, it, vi } from 'vitest';

import {
  beginSyncJob,
  hasActiveSyncJobs,
  hasUnsavedChanges,
  registerUnsavedGuard,
  requestGuardedNavigate,
  trackSyncJob,
} from './unsavedGuard';

describe('v3.32 unsavedGuard & synchronous job tracker', () => {
  it('intercepts programmatic navigation when an unsaved editor guard is active', () => {
    const navigate = vi.fn();
    expect(hasUnsavedChanges()).toBe(false);
    expect(requestGuardedNavigate(navigate)).toBe(true);
    expect(navigate).toHaveBeenCalledTimes(1);

    let capturedProceed: (() => void) | null = null;
    const unregister = registerUnsavedGuard((proceed) => {
      capturedProceed = proceed;
      return true;
    });

    expect(hasUnsavedChanges()).toBe(true);
    expect(requestGuardedNavigate(navigate)).toBe(false);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(capturedProceed).not.toBeNull();

    // Invoking discard confirmation proceeds with the deferred navigation.
    capturedProceed!();
    expect(navigate).toHaveBeenCalledTimes(2);

    unregister();
    expect(hasUnsavedChanges()).toBe(false);
  });

  it('tracks active synchronous Study AI jobs cleanly across success and rejection', async () => {
    expect(hasActiveSyncJobs()).toBe(false);

    const endManual = beginSyncJob();
    expect(hasActiveSyncJobs()).toBe(true);
    endManual();
    endManual(); // idempotent
    expect(hasActiveSyncJobs()).toBe(false);

    let resolveJob!: (v: string) => void;
    const pending = trackSyncJob(
      new Promise<string>((res) => {
        resolveJob = res;
      }),
    );
    expect(hasActiveSyncJobs()).toBe(true);
    resolveJob('done');
    await expect(pending).resolves.toBe('done');
    expect(hasActiveSyncJobs()).toBe(false);

    const failing = trackSyncJob(Promise.reject(new Error('boom')));
    await expect(failing).rejects.toThrow('boom');
    expect(hasActiveSyncJobs()).toBe(false);
  });
});
