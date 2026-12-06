'use client';

/**
 * Global audio player state (brief §4.2, Decision 4) + persistent resume
 * positions, study bookmarks, and Up Next queue.
 */

import { create } from 'zustand';

import { audioApi } from '@/lib/api/endpoints';
import type { OutputMode } from '@/types/api';

const RESUME_KEY = 'voxmind.audio.resume.v1';
const BOOKMARKS_KEY = 'voxmind.audio.bookmarks.v1';

export interface AudioTrack {
  fileId: number;
  filename: string;
  mode: OutputMode;
  objectUrl: string;
  durationSeconds: number | null;
}

export interface QueuedAudioTrack {
  fileId: number;
  filename: string;
  mode: OutputMode;
  durationSeconds?: number | null;
}

export interface AudioBookmark {
  id: string;
  time: number;
  label: string;
  createdAt: string;
}

export interface ActiveSentenceSnapshot {
  fileId: number;
  mode: OutputMode;
  text: string;
  startTime: number;
  endTime: number;
  startLine?: number;
}

export interface ActiveSentenceJumpRequest {
  fileId: number;
  mode: OutputMode;
  line?: number;
  nonce: number;
}

function trackKey(fileId: number, mode: OutputMode): string {
  return `${fileId}:${mode}`;
}

function revokeUrlIfBlob(url: string | null | undefined): void {
  if (url && url.startsWith('blob:')) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* ignore */
    }
  }
}

function readJsonMap<T>(storageKey: string): Record<string, T> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, T>) : {};
  } catch {
    return {};
  }
}

function writeJsonMap(storageKey: string, map: Record<string, unknown>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(map));
  } catch {
    /* ignore storage quota failures */
  }
}

let lastResumePersistAt = 0;
let loadSeq = 0;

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
  queue: QueuedAudioTrack[];
  bookmarksByTrack: Record<string, AudioBookmark[]>;
  resumePositions: Record<string, number>;
  activeSentence: ActiveSentenceSnapshot | null;
  jumpRequest: ActiveSentenceJumpRequest | null;

  load: (args: {
    fileId: number;
    filename: string;
    mode: OutputMode;
    durationSeconds?: number | null;
    autoPlay?: boolean;
    ignoreSavedResume?: boolean;
    forceReload?: boolean;
  }) => Promise<void>;
  clear: () => void;
  setPlaying: (playing: boolean) => void;
  setProgress: (currentTime: number, duration: number) => void;
  setPlaybackRate: (rate: number) => void;
  seekTo: (time: number) => void;
  clearSeekTarget: () => void;
  setError: (message: string | null) => void;
  updateTrackUrl: (fileId: number, mode: OutputMode, objectUrl: string) => void;
  setActiveSentence: (sentence: ActiveSentenceSnapshot | null) => void;
  requestJumpToActive: () => void;
  clearJumpRequest: () => void;
  enqueue: (item: QueuedAudioTrack) => boolean;
  removeFromQueue: (index: number) => void;
  clearQueue: () => void;
  playNext: () => Promise<void>;
  addBookmark: (label?: string) => void;
  removeBookmark: (bookmarkId: string, target?: { fileId: number; mode: OutputMode }) => void;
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
  queue: [],
  bookmarksByTrack: readJsonMap<AudioBookmark[]>(BOOKMARKS_KEY),
  resumePositions: readJsonMap<number>(RESUME_KEY),
  activeSentence: null,
  jumpRequest: null,

  async load({
    fileId,
    filename,
    mode,
    durationSeconds = null,
    autoPlay = true,
    ignoreSavedResume = false,
    forceReload = false,
  }) {
    const previous = get().track;
    if (!forceReload && previous?.fileId === fileId && previous.mode === mode) {
      set({ isPlaying: autoPlay });
      return;
    }

    const seq = ++loadSeq;
    const key = trackKey(fileId, mode);
    if (forceReload) {
      const nextResume = { ...get().resumePositions };
      delete nextResume[key];
      set({ resumePositions: nextResume });
      writeJsonMap(RESUME_KEY, nextResume);
    }

    // Save outgoing track position immediately before switching (skip when overwriting same track).
    if (previous && (!forceReload || previous.fileId !== fileId || previous.mode !== mode)) {
      const curTime = get().currentTime;
      const prevKey = trackKey(previous.fileId, previous.mode);
      if (curTime > 2) {
        const nextResume = { ...get().resumePositions, [prevKey]: Math.floor(curTime) };
        set({ resumePositions: nextResume });
        writeJsonMap(RESUME_KEY, nextResume);
      }
    }

    set({ isLoading: true, error: null });
    try {
      const objectUrl = await audioApi.streamUrl(fileId, mode);
      if (seq !== loadSeq) {
        revokeUrlIfBlob(objectUrl);
        return;
      }
      if (previous) revokeUrlIfBlob(previous.objectUrl);
      const savedPos = !ignoreSavedResume && !forceReload ? get().resumePositions[key] : undefined;
      const shouldResume =
        typeof savedPos === 'number' &&
        savedPos > 2 &&
        (durationSeconds === null || savedPos < Math.max(0, durationSeconds - 2));

      set({
        track: { fileId, filename, mode, objectUrl, durationSeconds },
        isLoading: false,
        isPlaying: autoPlay,
        currentTime: shouldResume ? savedPos : 0,
        duration: durationSeconds ?? 0,
        seekTarget: shouldResume ? savedPos : null,
        activeSentence: null,
        jumpRequest: null,
      });
    } catch {
      if (seq !== loadSeq) return;
      set({
        isLoading: false,
        error: 'Couldn’t load the audio. Try generating it again.',
      });
    }
  },

  clear() {
    const { track, currentTime, resumePositions } = get();
    if (track) {
      if (currentTime > 2) {
        const nextResume = {
          ...resumePositions,
          [trackKey(track.fileId, track.mode)]: Math.floor(currentTime),
        };
        writeJsonMap(RESUME_KEY, nextResume);
        set({ resumePositions: nextResume });
      }
      revokeUrlIfBlob(track.objectUrl);
    }
    set({
      track: null,
      isPlaying: false,
      currentTime: 0,
      duration: 0,
      seekTarget: null,
      error: null,
      activeSentence: null,
      jumpRequest: null,
    });
  },

  setPlaying: (isPlaying) => {
    const { track, currentTime, resumePositions } = get();
    if (track && !isPlaying && currentTime > 2) {
      const nextResume = {
        ...resumePositions,
        [trackKey(track.fileId, track.mode)]: Math.floor(currentTime),
      };
      writeJsonMap(RESUME_KEY, nextResume);
      set({ resumePositions: nextResume });
    }
    set({ isPlaying: track !== null ? isPlaying : false });
  },

  setProgress: (currentTime, duration) => {
    const { track, resumePositions } = get();
    const now = Date.now();
    if (track && now - lastResumePersistAt >= 3000) {
      lastResumePersistAt = now;
      const key = trackKey(track.fileId, track.mode);
      if (duration > 0 && currentTime >= Math.max(0, duration - 1.5)) {
        const nextResume = { ...resumePositions };
        delete nextResume[key];
        writeJsonMap(RESUME_KEY, nextResume);
        set({ currentTime, duration, resumePositions: nextResume });
        return;
      }
      if (currentTime > 2) {
        const nextResume = { ...resumePositions, [key]: Math.floor(currentTime) };
        writeJsonMap(RESUME_KEY, nextResume);
        set({ currentTime, duration, resumePositions: nextResume });
        return;
      }
    }
    set({ currentTime, duration });
  },

  setPlaybackRate: (playbackRate) => set({ playbackRate }),

  seekTo: (time) => {
    const { track } = get();
    set({ seekTarget: time, isPlaying: track !== null });
  },

  clearSeekTarget: () => set({ seekTarget: null }),
  setError: (error) => set({ error }),
  updateTrackUrl: (fileId, mode, objectUrl) => {
    const cur = get().track;
    if (!cur || cur.fileId !== fileId || cur.mode !== mode) return;
    if (cur.objectUrl !== objectUrl) revokeUrlIfBlob(cur.objectUrl);
    set({ track: { ...cur, objectUrl }, error: null });
  },
  setActiveSentence: (sentence) => {
    const cur = get().activeSentence;
    if (
      cur?.fileId === sentence?.fileId &&
      cur?.mode === sentence?.mode &&
      cur?.text === sentence?.text &&
      cur?.startTime === sentence?.startTime &&
      cur?.endTime === sentence?.endTime &&
      cur?.startLine === sentence?.startLine
    ) {
      return;
    }
    set({ activeSentence: sentence });
  },
  requestJumpToActive: () => {
    const { track, activeSentence } = get();
    if (!track) return;
    set({
      jumpRequest: {
        fileId: track.fileId,
        mode: track.mode,
        line: activeSentence?.startLine,
        nonce: Date.now(),
      },
    });
  },
  clearJumpRequest: () => set({ jumpRequest: null }),

  enqueue: (item) => {
    const { track, queue } = get();
    if (!track) {
      void get().load({ ...item, autoPlay: true });
      return true;
    }
    const alreadyCurrent = track.fileId === item.fileId && track.mode === item.mode;
    const alreadyQueued = queue.some((q) => q.fileId === item.fileId && q.mode === item.mode);
    if (alreadyCurrent || alreadyQueued) return false;
    set({ queue: [...queue, item] });
    return true;
  },

  removeFromQueue: (index) =>
    set((s) => ({ queue: s.queue.filter((_, idx) => idx !== index) })),

  clearQueue: () => set({ queue: [] }),

  async playNext() {
    const { queue, track, resumePositions } = get();
    if (track) {
      const nextResume = { ...resumePositions };
      delete nextResume[trackKey(track.fileId, track.mode)];
      writeJsonMap(RESUME_KEY, nextResume);
      set({ resumePositions: nextResume });
    }
    if (queue.length === 0) {
      set({ isPlaying: false });
      return;
    }
    const [next, ...rest] = queue;
    set({ queue: rest });
    if (next) {
      await get().load({ ...next, autoPlay: true });
    }
  },

  addBookmark: (label) => {
    const { track, currentTime, bookmarksByTrack } = get();
    if (!track) return;
    const key = trackKey(track.fileId, track.mode);
    const existing = bookmarksByTrack[key] ?? [];
    const sec = Math.max(0, Math.floor(currentTime));
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    const timestampLabel = `${mins}:${rem.toString().padStart(2, '0')}`;
    const entry: AudioBookmark = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      time: currentTime,
      label: label?.trim() || `Bookmark ${timestampLabel}`,
      createdAt: new Date().toISOString(),
    };
    const next = {
      ...bookmarksByTrack,
      [key]: [...existing, entry].sort((a, b) => a.time - b.time),
    };
    writeJsonMap(BOOKMARKS_KEY, next);
    set({ bookmarksByTrack: next });
  },

  removeBookmark: (bookmarkId, target) => {
    const { track, bookmarksByTrack } = get();
    const resolved = target ?? (track ? { fileId: track.fileId, mode: track.mode } : null);
    if (!resolved) return;
    const key = trackKey(resolved.fileId, resolved.mode);
    const filtered = (bookmarksByTrack[key] ?? []).filter((b) => b.id !== bookmarkId);
    const next = { ...bookmarksByTrack, [key]: filtered };
    writeJsonMap(BOOKMARKS_KEY, next);
    set({ bookmarksByTrack: next });
  },
}));
