/**
 * @vitest-environment happy-dom
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { tokenStore } from './client';
import { mediaTokenStore } from './mediaToken';

describe('mediaTokenStore', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    tokenStore.clear();
  });

  it('caches fetched scoped tokens, refreshes on force, and clears on tokenStore.clear()', async () => {
    tokenStore.set('session-jwt');

    let counter = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      counter += 1;
      return new Response(
        JSON.stringify({
          media_token: `scoped-media-${counter}`,
          token_type: 'bearer',
          expires_in: 300,
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    });

    const first = await mediaTokenStore.ensure();
    const cached = await mediaTokenStore.ensure();
    expect(first).toBe('scoped-media-1');
    expect(cached).toBe('scoped-media-1');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const refreshed = await mediaTokenStore.ensure(true);
    expect(refreshed).toBe('scoped-media-2');
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    tokenStore.clear();
    expect(mediaTokenStore.getCached()).toBeNull();
  });
});
