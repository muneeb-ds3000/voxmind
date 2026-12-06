'use client';

/**
 * Auth state (brief §3.2).
 *
 * Holds the token and the current user. Everything here is UX — the security
 * boundary is the backend, which validates the bearer token on every request
 * and returns 404 (never 403) for another user's records. A guard in this file
 * stops a confusing flash of the wrong screen; it stops nothing else.
 */

import { create } from 'zustand';

import { authApi } from '@/lib/api/endpoints';
import { tokenStore } from '@/lib/api/client';
import { saveLocalProfile } from '@/lib/stores/localProfiles';
import { useLockStore } from '@/lib/stores/lock';
import type { UserRead } from '@/types/api';

interface AuthState {
  user: UserRead | null;
  /** False until the initial session probe finishes — guards must wait for it. */
  ready: boolean;
  isAuthenticated: boolean;

  /** Store a token and load the user it belongs to. */
  signIn: (token: string) => Promise<UserRead>;
  /** Replace the bearer token quietly without resetting UI or queries. */
  refreshToken: (token: string) => void;
  /** Discard the token locally; the server has no session to destroy. */
  signOut: (options?: { notifyServer?: boolean }) => Promise<void>;
  /** Restore a session from localStorage on first paint. */
  hydrate: () => Promise<void>;
  setUser: (user: UserRead) => void;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  ready: false,
  isAuthenticated: false,

  async signIn(token) {
    tokenStore.set(token);
    useLockStore.getState().unlock();
    const user = await authApi.me();
    saveLocalProfile(user);
    set({ user, isAuthenticated: true, ready: true });
    return user;
  },

  refreshToken(token) {
    tokenStore.set(token);
  },

  async signOut({ notifyServer = true } = {}) {
    useLockStore.getState().unlock();
    if (notifyServer && tokenStore.get()) {
      // Courtesy call only — a stateless JWT has nothing to revoke, so a
      // failure here changes nothing and must not block signing out.
      await authApi.logout().catch(() => undefined);
    }
    tokenStore.clear();
    set({ user: null, isAuthenticated: false, ready: true });
  },

  async hydrate() {
    if (get().ready) return;
    const token = tokenStore.get();
    if (!token) {
      set({ ready: true, isAuthenticated: false, user: null });
      return;
    }
    try {
      // skipUnauthorizedHandler: an expired token on a cold load is an ordinary
      // logged-out state, not a session that just ended under the user — firing
      // the global 401 path here would bounce them with a misleading toast.
      const user = await authApi.me({ skipUnauthorizedHandler: true });
      saveLocalProfile(user);
      set({ user, isAuthenticated: true, ready: true });
    } catch {
      tokenStore.clear();
      set({ user: null, isAuthenticated: false, ready: true });
    }
  },

  setUser(user) {
    saveLocalProfile(user);
    set({ user });
  },
}));
