'use client';

/**
 * In-memory store for short-lived media-scoped JWTs (`scope: "media"`).
 *
 * Stored strictly in JS memory (never `localStorage` or `document.cookie`), and
 * accepted only on read-only media/preview routes (`?mt=`) so full-session
 * bearer tokens never appear in `<img>`, `<iframe>`, or `<audio>` URLs.
 */

import { useEffect, useSyncExternalStore } from 'react';

import type { MediaToken } from '../../types/api';
import { api, tokenStore } from './client';

const REFRESH_BEFORE_MS = 210_000; // 3.5 minutes (tokens live 5 minutes)
const HARD_EXPIRE_MS = 295_000; // Treat token as expired before 300s backend TTL
const AUTO_REFRESH_MS = 210_000;

let cachedToken: string | null = null;
let issuedAtMs = 0;
let inflight: Promise<string | null> | null = null;
let refreshInterval: number | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

async function fetchFreshMediaToken(force = false): Promise<string | null> {
  if (typeof window === 'undefined' || !tokenStore.get()) {
    return null;
  }
  try {
    const res = await api.post<MediaToken>('/api/auth/media-token', undefined, {
      skipUnauthorizedHandler: true,
    });
    if (res?.media_token) {
      cachedToken = res.media_token;
      issuedAtMs = Date.now();
      notify();
      return cachedToken;
    }
  } catch {
    /* ignore transient failure; never hand back an expired token */
  }
  const expired = !cachedToken || Date.now() - issuedAtMs >= HARD_EXPIRE_MS;
  if (force || expired) {
    const hadToken = cachedToken !== null;
    cachedToken = null;
    issuedAtMs = 0;
    if (hadToken) notify();
    return null;
  }
  return cachedToken;
}

export const mediaTokenStore = {
  getCached(): string | null {
    if (cachedToken && Date.now() - issuedAtMs >= HARD_EXPIRE_MS) {
      return null;
    }
    return cachedToken;
  },

  async ensure(force = false): Promise<string | null> {
    if (typeof window === 'undefined' || !tokenStore.get()) {
      return null;
    }
    const age = Date.now() - issuedAtMs;
    if (!force && cachedToken && age < REFRESH_BEFORE_MS) {
      return cachedToken;
    }
    if (!inflight) {
      inflight = fetchFreshMediaToken(force).finally(() => {
        inflight = null;
      });
    }
    return inflight;
  },

  clear(): void {
    const hadToken = cachedToken !== null;
    cachedToken = null;
    issuedAtMs = 0;
    if (refreshInterval !== null && typeof window !== 'undefined') {
      window.clearInterval(refreshInterval);
      refreshInterval = null;
    }
    if (hadToken) notify();
  },

  startAutoRefresh(): () => void {
    if (typeof window === 'undefined') return () => {};
    void mediaTokenStore.ensure();
    if (refreshInterval !== null) {
      window.clearInterval(refreshInterval);
    }
    refreshInterval = window.setInterval(() => {
      if (tokenStore.get()) {
        void mediaTokenStore.ensure(true);
      } else {
        mediaTokenStore.clear();
      }
    }, AUTO_REFRESH_MS);
    return () => {
      if (refreshInterval !== null) {
        window.clearInterval(refreshInterval);
        refreshInterval = null;
      }
    };
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

tokenStore.onClear?.(() => {
  mediaTokenStore.clear();
});

export function useMediaToken(): string | null {
  const token = useSyncExternalStore(
    mediaTokenStore.subscribe,
    mediaTokenStore.getCached,
    () => null,
  );

  useEffect(() => {
    if (!token && tokenStore.get()) {
      void mediaTokenStore.ensure();
    }
  }, [token]);

  return token;
}
