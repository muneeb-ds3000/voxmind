/**
 * @vitest-environment happy-dom
 */

import { afterEach, describe, expect, it } from 'vitest';

import { buildPodcastAudioUrl, resolveApiBaseUrl } from './apiBaseUrl';

describe('resolveApiBaseUrl', () => {
  it('prefers the Electron desktop bridge URL and strips trailing slashes', () => {
    expect(
      resolveApiBaseUrl(
        { apiBaseUrl: 'http://127.0.0.1:49152/' },
        'http://localhost:8000',
      ),
    ).toBe('http://127.0.0.1:49152');
  });

  it('falls back to NEXT_PUBLIC_API_BASE_URL outside Electron', () => {
    expect(resolveApiBaseUrl(undefined, 'http://localhost:8010/')).toBe(
      'http://localhost:8010',
    );
  });

  it('falls back to localhost:8000 when neither bridge nor env var is set', () => {
    expect(resolveApiBaseUrl(null, '')).toBe('http://localhost:8000');
  });
});

describe('buildPodcastAudioUrl', () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).voxmindDesktop;
  });

  it('uses the dynamic Electron desktop backend port when voxmindDesktop is present', () => {
    (window as unknown as { voxmindDesktop?: { isDesktop: boolean; apiBaseUrl: string } }).voxmindDesktop = {
      isDesktop: true,
      apiBaseUrl: 'http://127.0.0.1:54321/',
    };

    expect(buildPodcastAudioUrl(42, 'tok a/b')).toBe(
      'http://127.0.0.1:54321/api/files/42/podcast/audio?token=tok%20a%2Fb',
    );
    expect(buildPodcastAudioUrl(42)).toBe(
      'http://127.0.0.1:54321/api/files/42/podcast/audio',
    );
  });
});
