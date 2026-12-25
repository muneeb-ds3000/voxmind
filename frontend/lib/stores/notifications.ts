'use client';

import { create } from 'zustand';

import { tokenStore } from '../api/client';
import type { DesktopDownloadEvent } from '../utils/apiBaseUrl';

export type NotificationKind = 'download' | 'ai' | 'audio' | 'system';

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  description?: string;
  createdAt: string;
  read: boolean;
  filePath?: string;
  filename?: string;
  sizeBytes?: number;
  href?: string;
  dedupeKey?: string;
}

export interface ActiveDownloadPopup {
  id: string;
  notificationId: string;
  filename: string;
  filePath: string;
  sizeBytes: number;
  completedAt: string;
}

export interface PushNotificationInput {
  kind: NotificationKind;
  title: string;
  description?: string;
  filePath?: string;
  filename?: string;
  sizeBytes?: number;
  href?: string;
  dedupeKey?: string;
  createdAt?: string;
}

const LEGACY_STORAGE_KEY = 'voxmind.notifications.v1';
const USER_STORAGE_PREFIX = 'voxmind.notifications.v2:user:';
const MAX_NOTIFICATIONS = 50;

function storageKeyForUser(userId: number | null): string {
  return userId !== null ? `${USER_STORAGE_PREFIX}${userId}` : LEGACY_STORAGE_KEY;
}

function makeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function formatNotificationBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return '';
  }
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(1)} GB`;
}

export function extractFolderName(filePath?: string): string {
  if (!filePath) return '';
  const trimmed = filePath.trim();
  if (!trimmed) return '';
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  if (parts.length < 2) return '';
  return parts[parts.length - 2] ?? '';
}

export function formatRelativeTime(iso: string, nowMs = Date.now()): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return 'Yesterday';
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function readStoredNotifications(userId: number | null): AppNotification[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(storageKeyForUser(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is AppNotification =>
          Boolean(entry) &&
          typeof entry === 'object' &&
          typeof entry.id === 'string' &&
          typeof entry.kind === 'string' &&
          typeof entry.title === 'string' &&
          typeof entry.createdAt === 'string',
      )
      .slice(0, MAX_NOTIFICATIONS);
  } catch {
    return [];
  }
}

function persistNotifications(userId: number | null, items: AppNotification[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      storageKeyForUser(userId),
      JSON.stringify(items.slice(0, MAX_NOTIFICATIONS)),
    );
  } catch {
    // Ignore storage quota / privacy mode failures cleanly.
  }
}

interface NotificationsState {
  items: AppNotification[];
  hydrated: boolean;
  scopeUserId: number | null;
  activeDownloadPopup: ActiveDownloadPopup | null;
  setScopeUser: (userId: number | null) => void;
  resetForSignOut: () => void;
  hydrate: () => void;
  pushNotification: (input: PushNotificationInput) => AppNotification;
  recordDownload: (payload: DesktopDownloadEvent) => AppNotification;
  dismissDownloadPopup: () => void;
  markRead: (id: string) => void;
  markAllRead: () => void;
  removeNotification: (id: string) => void;
  clearAll: () => void;
}

export const useNotificationsStore = create<NotificationsState>()((set, get) => ({
  items: [],
  hydrated: false,
  scopeUserId: null,
  activeDownloadPopup: null,

  setScopeUser: (userId) => {
    if (get().scopeUserId === userId && get().hydrated) return;
    if (userId === null) {
      set({ items: [], hydrated: false, scopeUserId: null, activeDownloadPopup: null });
      return;
    }
    const stored = readStoredNotifications(userId);
    set({
      items: stored,
      hydrated: true,
      scopeUserId: userId,
      activeDownloadPopup: null,
    });
  },

  resetForSignOut: () => {
    set({
      items: [],
      hydrated: false,
      scopeUserId: null,
      activeDownloadPopup: null,
    });
  },

  hydrate: () => {
    if (get().hydrated) return;
    const stored = readStoredNotifications(get().scopeUserId);
    set({ items: stored, hydrated: true });
  },

  pushNotification: (input) => {
    const uid = get().scopeUserId;
    const current = get().hydrated ? get().items : readStoredNotifications(uid);
    if (input.dedupeKey) {
      const existing = current.find((item) => item.dedupeKey === input.dedupeKey);
      if (existing) {
        if (!get().hydrated) set({ items: current, hydrated: true });
        return existing;
      }
    }

    const created: AppNotification = {
      id: makeId('ntf'),
      kind: input.kind,
      title: input.title,
      description: input.description,
      createdAt: input.createdAt ?? new Date().toISOString(),
      read: false,
      filePath: input.filePath,
      filename: input.filename,
      sizeBytes: input.sizeBytes,
      href: input.href,
      dedupeKey: input.dedupeKey,
    };

    const next = [created, ...current].slice(0, MAX_NOTIFICATIONS);
    persistNotifications(uid, next);
    set({ items: next, hydrated: true });
    return created;
  },

  recordDownload: (payload) => {
    const sizeText = formatNotificationBytes(payload.totalBytes);
    const folder = extractFolderName(payload.filePath);
    const meta = [sizeText, folder].filter(Boolean).join(' · ');

    const created = get().pushNotification({
      kind: 'download',
      title: payload.filename || 'Downloaded file',
      description: meta || 'Saved to disk',
      filePath: payload.filePath,
      filename: payload.filename,
      sizeBytes: payload.totalBytes,
      createdAt: payload.completedAt || new Date().toISOString(),
    });

    set({
      activeDownloadPopup: {
        id: makeId('dlpop'),
        notificationId: created.id,
        filename: payload.filename,
        filePath: payload.filePath,
        sizeBytes: payload.totalBytes,
        completedAt: created.createdAt,
      },
    });

    return created;
  },

  dismissDownloadPopup: () => set({ activeDownloadPopup: null }),

  markRead: (id) => {
    const next = get().items.map((item) =>
      item.id === id && !item.read ? { ...item, read: true } : item,
    );
    persistNotifications(get().scopeUserId, next);
    set({ items: next });
  },

  markAllRead: () => {
    const next = get().items.map((item) =>
      item.read ? item : { ...item, read: true },
    );
    persistNotifications(get().scopeUserId, next);
    set({ items: next });
  },

  removeNotification: (id) => {
    const next = get().items.filter((item) => item.id !== id);
    persistNotifications(get().scopeUserId, next);
    set((state) => ({
      items: next,
      activeDownloadPopup:
        state.activeDownloadPopup?.notificationId === id
          ? null
          : state.activeDownloadPopup,
    }));
  },

  clearAll: () => {
    persistNotifications(get().scopeUserId, []);
    set({ items: [], activeDownloadPopup: null });
  },
}));

tokenStore.onClear?.(() => {
  useNotificationsStore.getState().resetForSignOut();
});
