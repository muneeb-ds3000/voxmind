'use client';

import { create } from 'zustand';

import { tokenStore } from '../api/client';

export const WORKSPACE_LOCK_STORAGE_KEY = 'voxmind.workspace.locked.v1';

function readPersistedLock(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(WORKSPACE_LOCK_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writePersistedLock(locked: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (locked) {
      window.localStorage.setItem(WORKSPACE_LOCK_STORAGE_KEY, '1');
    } else {
      window.localStorage.removeItem(WORKSPACE_LOCK_STORAGE_KEY);
    }
  } catch {
    /* ignore storage quota / privacy mode failures */
  }
}

interface LockState {
  locked: boolean;
  lock: () => void;
  unlock: () => void;
}

export const useLockStore = create<LockState>((set) => ({
  locked: readPersistedLock(),
  lock: () => {
    writePersistedLock(true);
    set({ locked: true });
  },
  unlock: () => {
    writePersistedLock(false);
    set({ locked: false });
  },
}));

// Signing out or losing session clears any workspace lock so a subsequent
// profile login does not inherit the previous user's lock state.
tokenStore.onClear(() => {
  if (useLockStore.getState().locked || readPersistedLock()) {
    useLockStore.getState().unlock();
  }
});
