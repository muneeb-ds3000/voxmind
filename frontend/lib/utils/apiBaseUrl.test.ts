import { describe, expect, it } from 'vitest';

import { resolveApiBaseUrl } from './apiBaseUrl';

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
