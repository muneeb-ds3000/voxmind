import { Window } from 'happy-dom';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { seekToSpy, setPlayingSpy, resumeAnalyserSpy, mockState } = vi.hoisted(() => {
  const seekTo = vi.fn();
  const setPlaying = vi.fn();
  const resumeAnalyser = vi.fn();
  const state = {
    track: {
      fileId: 2,
      filename: 'metamorphosis.pdf',
      mode: 'full_text' as const,
      objectUrl: 'http://127.0.0.1:8000/api/files/2/audio?mode=full_text&mt=tok',
      durationSeconds: 120,
      live: null,
    },
    isPlaying: false,
    isLoading: false,
    error: null as string | null,
    currentTime: 30,
    duration: 120,
    playbackRate: 1,
    seekTarget: null as number | null,
    queue: [] as Array<unknown>,
    bookmarksByTrack: {},
    activeSentence: null,
    clear: vi.fn(),
    setPlaying,
    setProgress: vi.fn(),
    setPlaybackRate: vi.fn(),
    seekTo,
    clearSeekTarget: vi.fn(),
    setError: vi.fn(),
    load: vi.fn(),
    syncLiveStatus: vi.fn(),
    advanceLiveChunk: vi.fn(),
    upgradeLiveToFinal: vi.fn(),
    playPrioritySegment: vi.fn(),
    requestJumpToActive: vi.fn(),
    removeFromQueue: vi.fn(),
    clearQueue: vi.fn(),
    playNext: vi.fn(),
    addBookmark: vi.fn(),
    removeBookmark: vi.fn(),
  };
  return {
    seekToSpy: seekTo,
    setPlayingSpy: setPlaying,
    resumeAnalyserSpy: resumeAnalyser,
    mockState: state,
  };
});

vi.mock('@/lib/utils/cn', () => ({
  cn: (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' '),
}));
vi.mock('@/lib/utils/routes', () => import('../../lib/utils/routes'));
vi.mock('@/lib/utils/readAlongSync', () => ({
  computeKaraokeWordIndex: vi.fn(() => 0),
  findActiveTimingSpan: vi.fn(() => null),
}));
vi.mock('@/lib/audio/analyserBridge', () => ({
  ensureAudioAnalyser: vi.fn(),
  notifyAudioPlaybackState: vi.fn(),
  resumeAudioAnalyser: resumeAnalyserSpy,
  subscribeAudioEnergy: vi.fn(() => () => {}),
}));
vi.mock('@/lib/api/client', () => ({}));
vi.mock('@/lib/api/mediaToken', () => ({
  mediaTokenStore: { ensure: vi.fn().mockResolvedValue('tok') },
}));
vi.mock('@/lib/api/endpoints', () => ({
  audioApi: {
    timings: vi.fn().mockResolvedValue({ file_id: 2, mode: 'full_text', timings: [] }),
    streamUrl: vi.fn().mockResolvedValue('http://127.0.0.1:8000/api/files/2/audio?mode=full_text&mt=tok'),
    liveChunkUrl: vi.fn().mockResolvedValue('http://127.0.0.1:8000/api/files/2/audio/live/0?mode=full_text&mt=tok'),
    downloadUrl: vi.fn().mockResolvedValue('blob:mock'),
  },
}));
vi.mock('@/lib/hooks/useAppEvents', () => ({
  useAppEvents: vi.fn(),
}));
vi.mock('@/lib/stores/audio', () => {
  const hook = Object.assign(() => mockState, {
    getState: () => mockState,
  });
  return { useAudioStore: hook };
});
vi.mock('@/lib/stores/lock', () => ({
  useLockStore: {
    getState: () => ({ locked: false }),
  },
}));
vi.mock('@/lib/stores/unsavedGuard', () => ({
  requestGuardedNavigate: (fn: () => void) => {
    fn();
    return true;
  },
}));
vi.mock('@/lib/stores/prefs', () => ({
  READ_ALONG_HIGHLIGHT_COLORS: [
    { id: 'blue', label: 'Blue', swatch: '#DBEAFE', darkSwatch: '#3B82F6' },
    { id: 'mint', label: 'Mint', swatch: '#D1FAE5', darkSwatch: '#10B981' },
    { id: 'violet', label: 'Violet', swatch: '#EDE9FE', darkSwatch: '#8B5CF6' },
    { id: 'amber', label: 'Amber', swatch: '#FEF08A', darkSwatch: '#F59E0B' },
    { id: 'rose', label: 'Rose', swatch: '#FFE4E6', darkSwatch: '#F43F5E' },
  ],
  usePrefs: () => ({ playbackSpeed: 1, audioVolume: 1, readAlongHighlightColor: 'blue' }),
  setPref: vi.fn(),
}));
vi.mock('@/components/ui/Motion', () => ({ useMotionDisabled: () => false }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: Record<string, unknown>) =>
    createElement('a', { href, ...props }, children as never),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/app/files/2',
}));
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { AudioDock } from './AudioDock';

describe('AudioDock playback element & scrubber', () => {
  let domWin: Window;
  const savedGlobals: Record<string, unknown> = {};

  beforeEach(() => {
    domWin = new Window();
    for (const key of [
      'window',
      'document',
      'HTMLElement',
      'HTMLInputElement',
      'HTMLMediaElement',
      'Element',
      'Node',
      'Event',
      'PointerEvent',
      'requestAnimationFrame',
      'cancelAnimationFrame',
    ] as const) {
      savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
      (globalThis as Record<string, unknown>)[key] =
        (domWin as unknown as Record<string, unknown>)[key];
    }
    seekToSpy.mockReset();
    setPlayingSpy.mockReset();
    resumeAnalyserSpy.mockReset();
    vi.spyOn(domWin.HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(domWin.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(domWin.HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await domWin.close();
    for (const [key, val] of Object.entries(savedGlobals)) {
      if (val === undefined) {
        delete (globalThis as Record<string, unknown>)[key];
      } else {
        (globalThis as Record<string, unknown>)[key] = val;
      }
    }
    vi.restoreAllMocks();
  });

  it('mounts <audio crossOrigin="anonymous"> and commits scrubber seeks only on pointer release', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    flushSync(() => {
      root.render(createElement(AudioDock));
    });

    const audio = host.querySelector('audio');
    expect(audio).not.toBeNull();
    expect(audio?.getAttribute('crossorigin')).toBe('anonymous');

    const slider = host.querySelector<HTMLInputElement>('input[aria-label="Audio timeline"]');
    expect(slider).not.toBeNull();
    expect(slider?.max).toBe('120');
    expect(host.textContent).toContain('Jump to line');
    expect(host.querySelector('button[aria-label="Highlight color"]')).not.toBeNull();
    expect(host.querySelector('[title="Live voice frequency spectrum"]')).toBeNull();
    expect(host.querySelector('[title="Audio paused"]')).toBeNull();

    vi.spyOn(slider!, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: 200,
      height: 20,
      right: 200,
      bottom: 20,
      toJSON: () => ({}),
    } as DOMRect);

    flushSync(() => {
      slider!.dispatchEvent(
        new domWin.PointerEvent('pointerdown', { bubbles: true, clientX: 50, pointerId: 1 }) as unknown as Event,
      );
    });
    flushSync(() => {
      slider!.dispatchEvent(
        new domWin.PointerEvent('pointermove', { bubbles: true, clientX: 150, pointerId: 1 }) as unknown as Event,
      );
    });
    expect(seekToSpy).not.toHaveBeenCalled();

    flushSync(() => {
      slider!.dispatchEvent(
        new domWin.PointerEvent('pointerup', { bubbles: true, clientX: 150, pointerId: 1 }) as unknown as Event,
      );
    });
    expect(seekToSpy).toHaveBeenCalledTimes(1);
    expect(seekToSpy).toHaveBeenCalledWith(90, false);

    flushSync(() => {
      root.unmount();
    });
    // Let React's scheduled passive effect tick drain before happy-dom globals tear down.
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
});
