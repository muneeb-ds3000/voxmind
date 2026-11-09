'use client';

/**
 * Global audio player state (brief §4.2, Decision 4).
 *
 * This lives in a store rather than in the dock component for a concrete
 * technical reason, not tidiness: audio is fetched as a BLOB with the
 * Authorization header and wrapped in an object URL, because a bearer token
 * cannot ride on a raw `<audio src>`. If the `<audio>` element lived inside a
 * route, every navigation would unmount it and restart playback — so the
 * element sits above the route tree and this store drives it.
 *
 * Object URLs are revoked on every track change. Skipping that leaks the whole
 * decoded WAV per file played, which on a long session is real memory.
 */

import { create } from 'zustand';

import { audioApi } from '@/lib/api/endpoints';
import type { OutputMode } from '@/types/api';

interface AudioTrack {
  fileId: number;
  filename: string;
  mode: OutputMode;
  objectUrl: string;
  durationSeconds: number | null;
}

interface AudioState {
  track: AudioTrack | null;
  isPlaying: boolean;
  /** True while the blob is downloading — the dock shows this, not silence. */
  isLoading: boolean;
  error: string | null;
  currentTime: number;
  duration: number;
  playbackRate: number;
  seekTarget: number | null;

  load: (args: {
    fileId: number;
    filename: string;
    mode: OutputMode;
    durationSeconds?: number | null;
    autoPlay?: boolean;
  }) => Promise<void>;
  clear: () => void;
  setPlaying: (playing: boolean) => void;
  setProgress: (currentTime: number, duration: number) => void;
  setPlaybackRate: (rate: number) => void;
  seekTo: (time: number) => void;
  clearSeekTarget: () => void;
  setError: (message: string | null) => void;
}

export const useAudioStore = create<AudioState>((set, get) => ({
  track: null,
  isPlaying: false,
  isLoading: false,
  error: null,
  currentTime: 0,
  duration: 0,
  playbackRate: 1,
  seekTarget: null,

  async load({ fileId, filename, mode, durationSeconds = null, autoPlay = true }) {
    const previous = get().track;
    // Re-loading the same track is a no-op; restarting it would be hostile to
    // someone who clicked play twice.
    if (previous?.fileId === fileId && previous.mode === mode) {
      set({ isPlaying: autoPlay });
      return;
    }

    set({ isLoading: true, error: null });
    try {
      const objectUrl = await audioApi.streamUrl(fileId, mode);
      if (previous) URL.revokeObjectURL(previous.objectUrl);
      set({
        track: { fileId, filename, mode, objectUrl, durationSeconds },
        isLoading: false,
        isPlaying: autoPlay,
        currentTime: 0,
        duration: durationSeconds ?? 0,
      });
    } catch {
      set({
        isLoading: false,
        error: 'Couldn’t load the audio. Try generating it again.',
      });
    }
  },

  clear() {
    const { track } = get();
    if (track) URL.revokeObjectURL(track.objectUrl);
    set({
      track: null,
      isPlaying: false,
      currentTime: 0,
      duration: 0,
      error: null,
    });
  },

  setPlaying: (isPlaying) => {
    const { track } = get();
    set({ isPlaying: track !== null ? isPlaying : false });
  },
  setProgress: (currentTime, duration) => set({ currentTime, duration }),
  setPlaybackRate: (playbackRate) => set({ playbackRate }),
  seekTo: (time) => {
    const { track } = get();
    set({ seekTarget: time, isPlaying: track !== null });
  },
  clearSeekTarget: () => set({ seekTarget: null }),
  setError: (error) => set({ error }),
}));
