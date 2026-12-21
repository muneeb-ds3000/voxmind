import { Window } from 'happy-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/endpoints', () => ({
  audioApi: {
    streamUrl: vi.fn(),
    liveChunkUrl: vi.fn(),
  },
}));

import { tokenStore } from '../api/client';
import { useAudioStore } from './audio';
import { useLockStore, WORKSPACE_LOCK_STORAGE_KEY } from './lock';

describe('v3.31 workspace lock persistence & audio deletion cleanup', () => {
  let domWin: Window;
  const savedGlobals: Record<string, unknown> = {};

  beforeEach(() => {
    domWin = new Window({ url: 'http://127.0.0.1:3000/app' });
    savedGlobals.window = (globalThis as Record<string, unknown>).window;
    savedGlobals.document = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).window = domWin;
    (globalThis as Record<string, unknown>).document = domWin.document;
    domWin.localStorage.clear();
    useLockStore.getState().unlock();
    useAudioStore.getState().clear();
    useAudioStore.getState().clearQueue();
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).window = savedGlobals.window;
    (globalThis as Record<string, unknown>).document = savedGlobals.document;
    domWin.close();
  });

  it('persists workspace lock to localStorage and clears it on unlock or tokenStore.clear()', () => {
    expect(useLockStore.getState().locked).toBe(false);
    expect(window.localStorage.getItem(WORKSPACE_LOCK_STORAGE_KEY)).toBeNull();

    useLockStore.getState().lock();
    expect(useLockStore.getState().locked).toBe(true);
    expect(window.localStorage.getItem(WORKSPACE_LOCK_STORAGE_KEY)).toBe('1');

    // Simulating logout / 401 session clear automatically unlocks the workspace.
    tokenStore.clear();
    expect(useLockStore.getState().locked).toBe(false);
    expect(window.localStorage.getItem(WORKSPACE_LOCK_STORAGE_KEY)).toBeNull();
  });

  it('purges active track and queued items when deleted file IDs are removed', () => {
    useAudioStore.setState({
      track: {
        fileId: 42,
        filename: 'deleted.pdf',
        mode: 'full_text',
        objectUrl: 'http://127.0.0.1:8000/audio/42',
        durationSeconds: 120,
      },
      isPlaying: true,
      queue: [
        { fileId: 42, filename: 'deleted.pdf', mode: 'summarize' },
        { fileId: 99, filename: 'keep.pdf', mode: 'full_text' },
      ],
    });

    useAudioStore.getState().removeFiles([42]);

    const state = useAudioStore.getState();
    expect(state.track).toBeNull();
    expect(state.isPlaying).toBe(false);
    expect(state.queue).toEqual([
      { fileId: 99, filename: 'keep.pdf', mode: 'full_text' },
    ]);
  });

  it('reloads audio track when load() is called after a playback error on the same file', async () => {
    const { audioApi } = await import('@/lib/api/endpoints');
    vi.mocked(audioApi.streamUrl).mockResolvedValue('http://127.0.0.1:8000/api/files/7/audio?mt=fresh');

    useAudioStore.setState({
      track: {
        fileId: 7,
        filename: 'book.pdf',
        mode: 'full_text',
        objectUrl: 'http://127.0.0.1:8000/api/files/7/audio?mt=expired',
        durationSeconds: 300,
      },
      isPlaying: false,
      error: 'Audio stream interrupted. Try reloading playback.',
    });

    await useAudioStore.getState().load({
      fileId: 7,
      filename: 'book.pdf',
      mode: 'full_text',
      durationSeconds: 300,
    });

    const state = useAudioStore.getState();
    expect(state.error).toBeNull();
    expect(state.track?.objectUrl).toBe('http://127.0.0.1:8000/api/files/7/audio?mt=fresh');
    expect(state.isPlaying).toBe(true);
  });
});
