/** @vitest-environment happy-dom */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { tokenStore } from '../api/client';
import {
  extractFolderName,
  formatNotificationBytes,
  formatRelativeTime,
  useNotificationsStore,
} from './notifications';

describe('notifications store & helpers', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useNotificationsStore.setState({
      items: [],
      hydrated: false,
      scopeUserId: null,
      activeDownloadPopup: null,
    });
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it('formats sizes, folder names, and relative timestamps cleanly', () => {
    expect(formatNotificationBytes(0)).toBe('');
    expect(formatNotificationBytes(512)).toBe('512 B');
    expect(formatNotificationBytes(1536)).toBe('1.5 KB');
    expect(formatNotificationBytes(2_500_000)).toBe('2.4 MB');

    expect(extractFolderName('C:\\Users\\Muneeb\\Downloads\\Notes.docx')).toBe('Downloads');
    expect(extractFolderName('/home/user/Documents/pack.docx')).toBe('Documents');
    expect(extractFolderName('')).toBe('');

    const now = Date.parse('2026-12-01T12:00:00Z');
    expect(formatRelativeTime('2026-12-01T11:59:35Z', now)).toBe('Just now');
    expect(formatRelativeTime('2026-12-01T11:55:00Z', now)).toBe('5m ago');
    expect(formatRelativeTime('2026-12-01T09:00:00Z', now)).toBe('3h ago');
    expect(formatRelativeTime('2026-11-30T10:00:00Z', now)).toBe('Yesterday');
  });

  it('persists notifications, enforces cap of 50, and honors dedupeKey', () => {
    const store = useNotificationsStore.getState();

    const first = store.pushNotification({
      kind: 'system',
      title: 'Update available',
      dedupeKey: 'update:available:1.1.0',
    });
    const dup = store.pushNotification({
      kind: 'system',
      title: 'Update available',
      dedupeKey: 'update:available:1.1.0',
    });
    expect(dup.id).toBe(first.id);
    expect(useNotificationsStore.getState().items).toHaveLength(1);

    for (let i = 0; i < 60; i += 1) {
      store.pushNotification({ kind: 'ai', title: `Summary ${i}` });
    }
    expect(useNotificationsStore.getState().items).toHaveLength(50);

    // Re-hydrating into a fresh store snapshot restores persisted items
    useNotificationsStore.setState({ items: [], hydrated: false });
    useNotificationsStore.getState().hydrate();
    expect(useNotificationsStore.getState().items).toHaveLength(50);
  });

  it('records desktop downloads, activates floating popup, and manages read/clear actions', () => {
    const store = useNotificationsStore.getState();
    const ntf = store.recordDownload({
      filename: 'Design Patterns — Summary.docx',
      filePath: 'C:\\Users\\Muneeb\\Downloads\\Design Patterns — Summary.docx',
      totalBytes: 24576,
      completedAt: '2026-12-01T12:00:00Z',
    });

    const state = useNotificationsStore.getState();
    expect(state.items[0]?.id).toBe(ntf.id);
    expect(state.items[0]?.kind).toBe('download');
    expect(state.items[0]?.description).toContain('Downloads');
    expect(state.items[0]?.description).toContain('24.0 KB');
    expect(state.activeDownloadPopup?.filename).toBe('Design Patterns — Summary.docx');
    expect(state.activeDownloadPopup?.filePath).toContain('Design Patterns — Summary.docx');

    store.markRead(ntf.id);
    expect(useNotificationsStore.getState().items[0]?.read).toBe(true);

    store.pushNotification({ kind: 'audio', title: 'Podcast ready' });
    store.markAllRead();
    expect(useNotificationsStore.getState().items.every((i) => i.read)).toBe(true);

    store.dismissDownloadPopup();
    expect(useNotificationsStore.getState().activeDownloadPopup).toBeNull();

    store.clearAll();
    expect(useNotificationsStore.getState().items).toHaveLength(0);
  });

  it('isolates notifications strictly per user profile and clears on sign-out', () => {
    const store = useNotificationsStore.getState();

    // User 1 logs in and receives private document notifications
    store.setScopeUser(1);
    store.pushNotification({ kind: 'ai', title: 'Private Tax Return Ready' });
    expect(useNotificationsStore.getState().items).toHaveLength(1);

    // User 1 signs out -> in-memory notifications clear immediately
    tokenStore.clear();
    expect(useNotificationsStore.getState().items).toHaveLength(0);
    expect(useNotificationsStore.getState().scopeUserId).toBeNull();

    // User 2 logs in on the same PC -> zero leakage from User 1
    store.setScopeUser(2);
    expect(useNotificationsStore.getState().items).toHaveLength(0);
    store.pushNotification({ kind: 'audio', title: 'User 2 Lecture Audio' });
    expect(useNotificationsStore.getState().items).toHaveLength(1);
    expect(useNotificationsStore.getState().items[0]?.title).toBe('User 2 Lecture Audio');

    // Switching back to User 1 restores only User 1's own notifications
    store.setScopeUser(1);
    expect(useNotificationsStore.getState().items).toHaveLength(1);
    expect(useNotificationsStore.getState().items[0]?.title).toBe('Private Tax Return Ready');
  });
});
