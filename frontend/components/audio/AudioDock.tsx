'use client';

/**
 * The persistent audio dock (brief §4.2).
 *
 * Rendered once by the app shell, ABOVE the route tree — see lib/stores/audio
 * for why that placement is load-bearing rather than stylistic. Hidden entirely
 * when nothing is loaded: an empty player chrome is a promise the app isn't
 * keeping.
 */

import { Download, Loader2, Pause, Play, RotateCcw, RotateCw, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';

import { SoundWave } from '@/components/ui/Motion';
import { audioApi } from '@/lib/api/endpoints';
import { useAudioStore } from '@/lib/stores/audio';
import { usePrefs } from '@/lib/stores/prefs';
import { formatDuration } from '@/lib/utils/format';
import type { OutputMode } from '@/types/api';

const SPEEDS = [0.75, 1, 1.5, 2] as const;

const MODE_LABEL: Record<OutputMode, string> = {
  full_text: 'Full text',
  summarize: 'Summary',
  explain: 'Explanation',
};

export function AudioDock() {
  const {
    track,
    isPlaying,
    isLoading,
    error,
    currentTime,
    duration,
    playbackRate,
    seekTarget,
    setPlaying,
    setProgress,
    setPlaybackRate,
    clearSeekTarget,
    clear,
  } = useAudioStore();
  const audioRef = useRef<HTMLAudioElement>(null);
  const { playbackSpeed } = usePrefs();

  // Seed the rate from the saved default the first time a track loads, so a
  // user who prefers 1.5× doesn't reset it on every file.
  const seededFor = useRef<number | null>(null);
  useEffect(() => {
    if (track && seededFor.current !== track.fileId) {
      seededFor.current = track.fileId;
      setPlaybackRate(playbackSpeed);
    }
  }, [track, playbackSpeed, setPlaybackRate]);

  // Play/pause is driven by store state rather than by the element, so the
  // controls stay in sync no matter which screen triggered the change.
  useEffect(() => {
    const el = audioRef.current;
    if (!el || !track) return;
    if (isPlaying) {
      void el.play().catch(() => setPlaying(false));
    } else {
      el.pause();
    }
  }, [isPlaying, track, setPlaying]);

  useEffect(() => {
    const el = audioRef.current;
    if (el) el.playbackRate = playbackRate;
  }, [playbackRate, track]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || seekTarget === null) return;
    el.currentTime = seekTarget;
    setProgress(seekTarget, duration || el.duration || 0);
    clearSeekTarget();
  }, [seekTarget, duration, setProgress, clearSeekTarget]);

  if (!track && !isLoading) return null;

  const progress = duration > 0 ? (currentTime / duration) * 100 : 0;

  const handleSeek = (event: React.ChangeEvent<HTMLInputElement>) => {
    const el = audioRef.current;
    if (!el || !duration) return;
    const next = (Number(event.target.value) / 100) * duration;
    el.currentTime = next;
    setProgress(next, duration);
  };

  const skipBy = (deltaSeconds: number) => {
    const el = audioRef.current;
    if (!el || !duration) return;
    const next = Math.max(0, Math.min(duration, el.currentTime + deltaSeconds));
    el.currentTime = next;
    setProgress(next, duration);
  };

  const handleDownload = async () => {
    if (!track) return;
    try {
      const url = await audioApi.downloadUrl(track.fileId, track.mode);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${track.filename.replace(/\.[^.]+$/, '')} — ${MODE_LABEL[track.mode]}.wav`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error('Couldn’t download the audio. Try again.');
    }
  };

  return (
    <div
      className="sticky bottom-0 z-30 border-t-[1.5px] border-line bg-card/95 backdrop-blur"
      style={{ boxShadow: 'var(--shadow-float)' }}
    >
      {track && (
        <audio
          ref={audioRef}
          src={track.objectUrl}
          onTimeUpdate={(e) =>
            setProgress(e.currentTarget.currentTime, e.currentTarget.duration || 0)
          }
          onLoadedMetadata={(e) =>
            setProgress(e.currentTarget.currentTime, e.currentTarget.duration || 0)
          }
          onEnded={() => setPlaying(false)}
        />
      )}

      <div className="mx-auto flex w-full max-w-app items-center gap-3 px-4 py-3 sm:gap-4 sm:px-6">
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => skipBy(-10)}
            disabled={isLoading || !track || !duration}
            aria-label="Rewind 10 seconds"
            title="Rewind 10s"
            className="hidden rounded-full p-2 text-muted transition-colors hover:bg-paper-alt hover:text-ink disabled:opacity-40 sm:inline-flex"
          >
            <RotateCcw className="size-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => setPlaying(!isPlaying)}
            disabled={isLoading || !track}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            className="flex size-10 shrink-0 items-center justify-center rounded-full bg-blue text-white transition-transform duration-[140ms] ease-[var(--ease-spring)] active:scale-95 disabled:opacity-60"
          >
            {isLoading ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : isPlaying ? (
              <Pause className="size-4" aria-hidden="true" />
            ) : (
              <Play className="ml-0.5 size-4" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={() => skipBy(10)}
            disabled={isLoading || !track || !duration}
            aria-label="Forward 10 seconds"
            title="Forward 10s"
            className="hidden rounded-full p-2 text-muted transition-colors hover:bg-paper-alt hover:text-ink disabled:opacity-40 sm:inline-flex"
          >
            <RotateCw className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2.5">
            <SoundWave playing={isPlaying} bars={5} tone="blue" className="h-4 shrink-0" />
            <p className="truncate text-label font-semibold text-ink">
              {isLoading ? 'Loading audio…' : track?.filename}
            </p>
            {track && (
              <span className="shrink-0 rounded-full bg-blue-wash px-2 py-0.5 text-caption font-semibold text-blue-ink">
                {MODE_LABEL[track.mode]}
              </span>
            )}
          </div>

          {error ? (
            <p role="alert" className="text-caption text-coral-ink">
              {error}
            </p>
          ) : (
            <div className="mt-1 flex items-center gap-2">
              <span className="shrink-0 text-caption text-muted tabular">
                {formatDuration(currentTime)}
              </span>
              <input
                type="range"
                min={0}
                max={100}
                value={progress}
                onChange={handleSeek}
                aria-label="Seek"
                disabled={!duration}
                className="h-1 flex-1 cursor-pointer appearance-none rounded-full bg-line accent-blue"
              />
              <span className="shrink-0 text-caption text-muted tabular">
                {formatDuration(duration)}
              </span>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => {
              const i = SPEEDS.indexOf(playbackRate as (typeof SPEEDS)[number]);
              setPlaybackRate(SPEEDS[(i + 1) % SPEEDS.length] ?? 1);
            }}
            aria-label={`Playback speed ${playbackRate}×`}
            className="hidden rounded-sm px-2 py-1 text-caption font-semibold tabular text-muted transition-colors hover:text-ink sm:block"
          >
            {playbackRate}×
          </button>
          <button
            type="button"
            onClick={handleDownload}
            disabled={!track}
            aria-label="Download audio"
            className="rounded-sm p-2 text-muted transition-colors hover:text-ink disabled:opacity-50"
          >
            <Download className="size-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={clear}
            aria-label="Close player"
            className="rounded-sm p-2 text-muted transition-colors hover:text-ink"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

export { MODE_LABEL };

/** Keyboard: Space toggles playback when the dock has focus (§14). */
export function useAudioKeyboard() {
  const { track, isPlaying, setPlaying } = useAudioStore();

  useEffect(() => {
    if (!track) return;
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      // Never steal Space from a field the user is typing in.
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.code === 'Space') {
        event.preventDefault();
        setPlaying(!isPlaying);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [track, isPlaying, setPlaying]);
}
