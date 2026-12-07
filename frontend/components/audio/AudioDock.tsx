'use client';

/**
 * Sticky global audio dock: persisted resume position, study bookmarks, Up Next
 * queue, 0.75x-2x speeds (including 1.25x), and clickable document jump.
 */

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Bookmark,
  Download,
  ListMusic,
  Loader2,
  LocateFixed,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SkipForward,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { useMotionDisabled } from '@/components/ui/Motion';
import { audioApi } from '@/lib/api/endpoints';
import { mediaTokenStore } from '@/lib/api/mediaToken';
import {
  ensureAudioAnalyser,
  notifyAudioPlaybackState,
  resumeAudioAnalyser,
  subscribeAudioEnergy,
} from '@/lib/audio/analyserBridge';
import { useAudioStore } from '@/lib/stores/audio';
import { setPref, usePrefs } from '@/lib/stores/prefs';
import { cn } from '@/lib/utils/cn';
import {
  computeKaraokeWordIndex,
  findActiveTimingSpan,
} from '@/lib/utils/readAlongSync';
import type { AudioTimingSpan, OutputMode } from '@/types/api';

const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

const MODE_LABELS: Record<OutputMode, string> = {
  full_text: 'Full text',
  summarize: 'Summary',
  explain: 'Explanation',
};

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function AudioDock() {
  const audioRef = useRef<HTMLAudioElement>(null);
  const router = useRouter();
  const pathname = usePathname();
  const {
    track,
    isPlaying,
    isLoading,
    error,
    currentTime,
    duration,
    playbackRate,
    seekTarget,
    queue,
    bookmarksByTrack,
    activeSentence: storeActiveSentence,
    clear,
    setPlaying,
    setProgress,
    setPlaybackRate,
    seekTo,
    clearSeekTarget,
    setError,
    advanceLiveChunk,
    requestJumpToActive,
    removeFromQueue,
    clearQueue,
    playNext,
    addBookmark,
    removeBookmark,
  } = useAudioStore();

  const prefs = usePrefs();
  const motionDisabled = useMotionDisabled();
  const [downloading, setDownloading] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const retriedStreamKeyRef = useRef<string | null>(null);
  const preloadAudioRef = useRef<HTMLAudioElement | null>(null);
  const preloadedChunkKeyRef = useRef<string | null>(null);
  const isPointerScrubbingRef = useRef(false);
  const scrubValueRef = useRef<number | null>(null);
  const [scrubState, setScrubState] = useState<{ key: string; time: number } | null>(null);
  const [timingState, setTimingState] = useState<{
    key: string;
    timings: AudioTimingSpan[];
  } | null>(null);

  const trackKey = track ? `${track.fileId}:${track.mode}` : null;
  const isScrubbing = Boolean(scrubState && trackKey && scrubState.key === trackKey);
  const activeScrubTime = isScrubbing ? scrubState!.time : null;
  const totalDuration = duration || track?.durationSeconds || 0;

  const commitScrub = useCallback(() => {
    if (!isPointerScrubbingRef.current && scrubValueRef.current === null) {
      return;
    }
    const finalVal = scrubValueRef.current;
    isPointerScrubbingRef.current = false;
    scrubValueRef.current = null;
    setScrubState(null);
    if (finalVal !== null) {
      if (isPlaying) resumeAudioAnalyser(audioRef.current);
      seekTo(finalVal, isPlaying);
    }
  }, [isPlaying, seekTo]);

  useEffect(() => {
    if (!isScrubbing) return;
    const onWinRelease = () => commitScrub();
    window.addEventListener('pointerup', onWinRelease);
    window.addEventListener('pointercancel', onWinRelease);
    return () => {
      window.removeEventListener('pointerup', onWinRelease);
      window.removeEventListener('pointercancel', onWinRelease);
    };
  }, [isScrubbing, commitScrub]);
  const isLiveTrack = Boolean(track?.live);
  const nextLiveChunkIndex = useMemo(() => {
    if (!track?.live) return null;
    const next = track.live.chunks.find(
      (c) => c.index === track.live!.activeChunkIndex + 1,
    );
    return next ? next.index : null;
  }, [track]);

  // Preload the next sequential chunk while the active live chunk is playing.
  useEffect(() => {
    if (!track?.live) {
      preloadedChunkKeyRef.current = null;
      return;
    }
    if (nextLiveChunkIndex === null || typeof window === 'undefined') return;
    const key = `${track.fileId}:${track.mode}:${nextLiveChunkIndex}`;
    if (preloadedChunkKeyRef.current === key) return;
    preloadedChunkKeyRef.current = key;
    let active = true;
    void audioApi
      .liveChunkUrl(track.fileId, nextLiveChunkIndex, track.mode)
      .then((url) => {
        if (!active || !url || url.startsWith('blob:')) return;
        const preloader = preloadAudioRef.current ?? new Audio();
        preloadAudioRef.current = preloader;
        preloader.crossOrigin = 'anonymous';
        preloader.preload = 'auto';
        if (preloader.src !== url) preloader.src = url;
      })
      .catch(() => {
        /* non-fatal preload failure */
      });
    return () => {
      active = false;
    };
  }, [track?.fileId, track?.mode, track?.live, nextLiveChunkIndex]);

  // Load sentence timings so the live ticker works on any screen, not only inside the reader.
  useEffect(() => {
    if (!track || !trackKey || isLiveTrack) return;
    let active = true;
    audioApi
      .timings(track.fileId, track.mode)
      .then((res) => {
        if (!active) return;
        if (res.timings?.length) {
          setTimingState({ key: trackKey, timings: res.timings });
        } else {
          setTimingState(null);
        }
      })
      .catch(() => {
        if (active) setTimingState(null);
      });
    return () => {
      active = false;
    };
  }, [track, trackKey, isLiveTrack]);

  const dockTimings =
    track?.live?.timings && track.live.timings.length > 0
      ? track.live.timings
      : timingState && trackKey && timingState.key === trackKey
        ? timingState.timings
        : null;

  const liveSentence = useMemo(() => {
    if (!track) return null;
    if (
      storeActiveSentence &&
      storeActiveSentence.fileId === track.fileId &&
      storeActiveSentence.mode === track.mode &&
      storeActiveSentence.text.trim()
    ) {
      return storeActiveSentence;
    }
    const fallbackSpan = findActiveTimingSpan(dockTimings, currentTime);
    if (!fallbackSpan || !fallbackSpan.text.trim()) return null;
    return {
      fileId: track.fileId,
      mode: track.mode,
      text: fallbackSpan.text.trim(),
      startTime: fallbackSpan.start,
      endTime: fallbackSpan.end,
    };
  }, [track, storeActiveSentence, dockTimings, currentTime]);

  const tickerWords = useMemo(() => {
    if (!liveSentence?.text) return null;
    const words = liveSentence.text.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return null;
    const activeIdx = computeKaraokeWordIndex(
      liveSentence.text,
      currentTime,
      liveSentence.startTime,
      liveSentence.endTime,
    );
    const windowStart =
      words.length > 14
        ? Math.max(0, Math.min(words.length - 14, activeIdx - 4))
        : 0;
    return {
      words: words.slice(windowStart),
      offset: windowStart,
      activeIdx,
    };
  }, [liveSentence, currentTime]);

  const trackBookmarks = useMemo(() => {
    if (!track) return [];
    return bookmarksByTrack[`${track.fileId}:${track.mode}`] ?? [];
  }, [track, bookmarksByTrack]);

  // Seed playback speed from user preferences on mount.
  useEffect(() => {
    setPlaybackRate(prefs.playbackSpeed);
  }, [prefs.playbackSpeed, setPlaybackRate]);

  // Sync object URL + playbackRate + volume into the DOM <audio> element and wire Web Audio analyser.
  useEffect(() => {
    const el = audioRef.current;
    if (!el || !track) return;
    if (el.crossOrigin !== 'anonymous') {
      el.crossOrigin = 'anonymous';
    }
    el.playbackRate = playbackRate;
    el.volume = prefs.audioVolume;
    if (el.src !== track.objectUrl) {
      el.src = track.objectUrl;
      el.load();
    }
    ensureAudioAnalyser(el);
    if (isPlaying) {
      notifyAudioPlaybackState(el, true);
      el.play().catch(() => setPlaying(false));
    } else {
      notifyAudioPlaybackState(el, false);
      el.pause();
    }
  }, [track, isPlaying, playbackRate, prefs.audioVolume, setPlaying]);

  // Apply external seek requests (bookmark jump, read-along block click, resume).
  useEffect(() => {
    const el = audioRef.current;
    if (!el || seekTarget === null || !track) return;
    const applySeek = () => {
      if (Number.isFinite(seekTarget)) {
        const localTime = track.live
          ? Math.max(0, seekTarget - track.live.chunkStartOffset)
          : Math.max(0, seekTarget);
        el.currentTime = localTime;
      }
      clearSeekTarget();
      if (isPlaying && el.paused) {
        el.play().catch(() => {});
      }
    };
    if (el.readyState >= 1) {
      applySeek();
    } else {
      el.addEventListener('loadedmetadata', applySeek, { once: true });
      return () => el.removeEventListener('loadedmetadata', applySeek);
    }
  }, [seekTarget, track, isPlaying, clearSeekTarget]);

  if (!track && !isLoading && !error && queue.length === 0) return null;

  const displayTime = activeScrubTime ?? currentTime;
  const displayPct =
    totalDuration > 0
      ? Math.max(0, Math.min(100, (displayTime / totalDuration) * 100))
      : 0;

  const computeScrubTimeFromClientX = (clientX: number, el: HTMLElement): number | null => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || totalDuration <= 0) return null;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * totalDuration;
  };

  const seekBy = (deltaSeconds: number) => {
    const cap = totalDuration > 0 ? totalDuration : currentTime + Math.max(0, deltaSeconds);
    const nextTime = Math.max(0, Math.min(cap, currentTime + deltaSeconds));
    if (isPlaying) resumeAudioAnalyser(audioRef.current);
    seekTo(nextTime, isPlaying);
  };

  const handleSpeedCycle = () => {
    const idx = SPEEDS.indexOf(playbackRate as (typeof SPEEDS)[number]);
    const next = SPEEDS[(idx + 1) % SPEEDS.length] ?? 1;
    setPlaybackRate(next);
    setPref('playbackSpeed', next);
  };

  const handleDownload = async () => {
    if (!track || downloading) return;
    setDownloading(true);
    try {
      const url = await audioApi.downloadUrl(track.fileId, track.mode);
      const a = document.createElement('a');
      a.href = url;
      const base = track.filename.replace(/\.[^.]+$/, '') || 'audio';
      a.download = `${base} (${MODE_LABELS[track.mode]}).wav`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      toast.error('Could not download audio.');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      className="pointer-events-none fixed bottom-4 left-4 right-4 z-40 flex justify-center lg:left-64"
      role="region"
      aria-label="Audio playback controls"
    >
      <div className="pointer-events-auto w-full max-w-3xl overflow-hidden rounded-2xl border-[1.5px] border-blue/20 bg-paper/85 backdrop-blur-xl shadow-[0_14px_40px_-10px_rgba(37,99,235,0.18)]">
        <audio
          ref={audioRef}
          crossOrigin="anonymous"
          onPlay={(e) => {
            retriedStreamKeyRef.current = null;
            notifyAudioPlaybackState(e.currentTarget, true);
          }}
          onPause={(e) => notifyAudioPlaybackState(e.currentTarget, false)}
          onTimeUpdate={(e) => {
            const el = e.currentTarget;
            if (el.seeking || useAudioStore.getState().seekTarget !== null) return;
            const live = track?.live;
            const globalTime = (live?.chunkStartOffset ?? 0) + el.currentTime;
            const reportedDur = live
              ? Math.max(
                  track?.durationSeconds ?? 0,
                  live.chunkStartOffset + (Number.isFinite(el.duration) ? el.duration : 0),
                )
              : Number.isFinite(el.duration)
                ? el.duration
                : totalDuration;
            setProgress(globalTime, reportedDur);
          }}
          onLoadedMetadata={(e) => {
            retriedStreamKeyRef.current = null;
            const el = e.currentTarget;
            const live = track?.live;
            const globalTime = (live?.chunkStartOffset ?? 0) + el.currentTime;
            const reportedDur = live
              ? Math.max(
                  track?.durationSeconds ?? 0,
                  live.chunkStartOffset + (Number.isFinite(el.duration) ? el.duration : 0),
                )
              : Number.isFinite(el.duration)
                ? el.duration
                : totalDuration;
            setProgress(globalTime, reportedDur);
          }}
          onEnded={(e) => {
            notifyAudioPlaybackState(e.currentTarget, false);
            if (track?.live) {
              void advanceLiveChunk();
              return;
            }
            void playNext();
          }}
          onError={async (e) => {
            const el = e.currentTarget;
            if (track && !track.objectUrl.startsWith('blob:')) {
              const live = track.live;
              const attemptKey = live
                ? `${track.fileId}:${track.mode}:live:${live.activeChunkIndex}`
                : `${track.fileId}:${track.mode}`;
              if (retriedStreamKeyRef.current !== attemptKey) {
                retriedStreamKeyRef.current = attemptKey;
                const savedLocalTime = Number.isFinite(el.currentTime) ? el.currentTime : 0;
                const savedGlobalTime = (live?.chunkStartOffset ?? 0) + savedLocalTime;
                const wasPlaying = isPlaying;
                try {
                  await mediaTokenStore.ensure(true);
                  const freshUrl = live
                    ? await audioApi.liveChunkUrl(track.fileId, live.activeChunkIndex, track.mode)
                    : await audioApi.streamUrl(track.fileId, track.mode);
                  useAudioStore.getState().updateTrackUrl(track.fileId, track.mode, freshUrl);
                  if (savedGlobalTime > 0) useAudioStore.getState().seekTo(savedGlobalTime, wasPlaying);
                  useAudioStore.getState().setPlaying(wasPlaying);
                  return;
                } catch {
                  // Fall through to the user-facing error state below.
                }
              }
            }
            setPlaying(false);
            setError('Audio stream interrupted. Try reloading playback.');
          }}
        />

        {/* Popover: Up Next Queue */}
        {showQueue && (
          <div className="border-b border-line bg-paper-alt px-4 py-2.5 text-xs">
            <div className="flex items-center justify-between mb-1.5">
              <span className="font-semibold text-ink">
                Up Next Queue ({queue.length})
              </span>
              <div className="flex items-center gap-2">
                {queue.length > 0 && (
                  <button
                    type="button"
                    onClick={clearQueue}
                    className="text-muted hover:text-coral transition-colors"
                  >
                    Clear queue
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowQueue(false)}
                  className="text-muted hover:text-ink"
                  aria-label="Close queue"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            </div>
            {queue.length === 0 ? (
              <p className="text-muted">Queue is empty. Use “+ Queue” inside any document to line up tracks.</p>
            ) : (
              <ul className="space-y-1 max-h-32 overflow-y-auto">
                {queue.map((item, idx) => (
                  <li
                    key={`${item.fileId}-${item.mode}`}
                    className="flex items-center justify-between rounded-lg border border-line/60 bg-card px-2.5 py-1.5"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[10px] font-mono text-muted">{idx + 1}.</span>
                      <span className="truncate font-medium text-ink">{item.filename}</span>
                      <span className="rounded bg-blue-wash px-1.5 py-0.5 text-[10px] font-medium text-blue-ink">
                        {MODE_LABELS[item.mode]}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeFromQueue(idx)}
                      className="p-1 text-muted hover:text-coral"
                      aria-label={`Remove ${item.filename} from queue`}
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Bookmarks Strip (only shown when current track has saved bookmarks) */}
        {track && trackBookmarks.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto border-b border-line/60 bg-paper-alt/60 px-4 py-1 text-[11px]">
            <span className="shrink-0 font-semibold text-muted flex items-center gap-1">
              <Bookmark className="size-3 text-blue" aria-hidden="true" />
              Marks:
            </span>
            {trackBookmarks.map((bm) => (
              <span
                key={bm.id}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line bg-card pl-2 pr-1 py-0.5 text-ink"
              >
                <button
                  type="button"
                  onClick={() => seekTo(bm.time)}
                  className="font-medium hover:text-blue transition-colors"
                  title={`Jump to ${formatTime(bm.time)}`}
                >
                  {bm.label} ({formatTime(bm.time)})
                </button>
                <button
                  type="button"
                  onClick={() => removeBookmark(bm.id)}
                  className="rounded-full p-0.5 text-muted hover:text-coral"
                  aria-label={`Remove ${bm.label}`}
                >
                  <X className="size-2.5" />
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Live Sentence Karaoke Ticker + Jump to Active Sentence */}
        {track && tickerWords && (
          <div className="flex items-center justify-between gap-3 border-b border-line/65 bg-blue-wash/35 px-4 py-1.5 text-xs">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  isPlaying ? 'bg-blue animate-pulse' : 'bg-muted/55',
                )}
                aria-hidden="true"
              />
              <p className="min-w-0 flex-1 truncate text-[12px] leading-snug">
                {tickerWords.offset > 0 && (
                  <span className="mr-1 text-muted">…</span>
                )}
                {tickerWords.words.map((word, idx) => {
                  const globalIdx = tickerWords.offset + idx;
                  const isCurrent = globalIdx === tickerWords.activeIdx;
                  const isSpoken = globalIdx < tickerWords.activeIdx;
                  return (
                    <span key={`${globalIdx}-${word}`}>
                      <span
                        className={cn(
                          'transition-colors duration-100',
                          isCurrent
                            ? 'rounded bg-blue-wash px-1 py-0.5 font-semibold text-blue-ink'
                            : isSpoken
                              ? 'text-ink/85'
                              : 'text-muted',
                        )}
                      >
                        {word}
                      </span>
                      {idx < tickerWords.words.length - 1 ? ' ' : ''}
                    </span>
                  );
                })}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                requestJumpToActive();
                const targetPath = `/app/files/${track.fileId}`;
                if (pathname !== targetPath) {
                  router.push(targetPath);
                }
              }}
              title="Scroll directly to the currently spoken sentence in this document"
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-blue/35 bg-card/90 px-2.5 py-0.5 text-[11px] font-semibold text-blue-ink shadow-2xs transition-colors hover:border-blue hover:bg-blue-wash"
            >
              <LocateFixed className="size-3" aria-hidden="true" />
              Jump to line
            </button>
          </div>
        )}

        <div className="flex items-center gap-3 px-4 py-2.5">
          {isLoading ? (
            <div className="flex items-center gap-2 text-xs text-muted">
              <Loader2 className="size-4 animate-spin text-blue" />
              <span>Loading audio…</span>
            </div>
          ) : error ? (
            <div className="flex flex-1 items-center justify-between text-xs text-coral">
              <span>{error}</span>
              <button type="button" onClick={clear} className="rounded p-1 hover:bg-paper-alt">
                <X className="size-4" />
              </button>
            </div>
          ) : track ? (
            <>
              {/* Controls */}
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => seekBy(-10)}
                  aria-label="Rewind 10 seconds"
                  title="Rewind 10s (Shortcut: [)"
                  className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-paper-alt hover:text-ink transition-colors"
                >
                  <RotateCcw className="size-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!isPlaying) resumeAudioAnalyser(audioRef.current);
                    setPlaying(!isPlaying);
                  }}
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                  title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
                  className="flex size-9 items-center justify-center rounded-full bg-blue text-white shadow-xs hover:brightness-110 transition-all"
                >
                  {isPlaying ? <Pause className="size-4" /> : <Play className="size-4 translate-x-[1px]" />}
                </button>
                <button
                  type="button"
                  onClick={() => seekBy(10)}
                  aria-label="Forward 10 seconds"
                  title="Forward 10s (Shortcut: ])"
                  className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-paper-alt hover:text-ink transition-colors"
                >
                  <RotateCw className="size-4" />
                </button>
                {queue.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void playNext()}
                    aria-label="Skip to next queued audio"
                    title="Skip to next in queue"
                    className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-paper-alt hover:text-ink transition-colors"
                  >
                    <SkipForward className="size-4" />
                  </button>
                )}
              </div>

              {/* Info & Scrubber */}
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <LiveDockSpectrum playing={isPlaying} />
                    <Link
                      href={`/app/files/${track.fileId}`}
                      className="truncate font-semibold text-ink hover:text-blue hover:underline"
                      title="Jump to this document"
                    >
                      {track.filename}
                    </Link>
                    <span className="shrink-0 rounded-full bg-paper-alt px-2 py-0.5 text-[10px] font-medium text-muted border border-line/70">
                      {MODE_LABELS[track.mode]}
                    </span>
                    {track.live && (
                      <span
                        className={cn(
                          'shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold border',
                          track.live.waitingForChunk
                            ? 'border-sunny/45 bg-sunny-wash text-amber-ink'
                            : 'border-blue/35 bg-blue-wash text-blue-ink',
                        )}
                      >
                        {track.live.waitingForChunk
                          ? 'Buffering next…'
                          : track.live.totalSegments > 0
                            ? `Live · ${track.live.completedSegments}/${track.live.totalSegments}`
                            : 'Live'}
                      </span>
                    )}
                  </div>
                  <span
                    className={cn(
                      'shrink-0 font-mono text-[11px] tabular-nums transition-colors',
                      isScrubbing ? 'font-semibold text-blue-ink' : 'text-muted',
                    )}
                  >
                    {formatTime(displayTime)} / {formatTime(totalDuration)}
                  </span>
                </div>

                <div className="group relative flex h-5 w-full select-none items-center touch-none">
                  <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-line/80 transition-[height] duration-150 group-hover:h-2">
                    <div
                      className={cn(
                        'h-full rounded-full bg-blue',
                        !isScrubbing && !motionDisabled && 'transition-[width] duration-150 ease-out',
                      )}
                      style={{ width: `${displayPct}%` }}
                    />
                  </div>
                  <div
                    aria-hidden="true"
                    className={cn(
                      'pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-blue shadow-[0_0_0_2px_var(--paper),0_2px_6px_rgba(37,99,235,0.4)]',
                      isScrubbing
                        ? 'size-4 scale-110 ring-4 ring-blue/25'
                        : 'size-3 group-hover:size-3.5 group-focus-within:size-3.5 group-focus-within:ring-4 group-focus-within:ring-blue/25',
                      !isScrubbing &&
                        !motionDisabled &&
                        'transition-[left,width,height,transform,box-shadow] duration-150 ease-out',
                    )}
                    style={{ left: `${displayPct}%` }}
                  />
                  <input
                    type="range"
                    min={0}
                    max={totalDuration || 1}
                    step="any"
                    value={Math.min(displayTime, totalDuration || 1)}
                    aria-label="Audio timeline"
                    aria-valuetext={`${formatTime(displayTime)} of ${formatTime(totalDuration)}`}
                    onPointerDown={(e) => {
                      isPointerScrubbingRef.current = true;
                      if (trackKey) {
                        const fromX = computeScrubTimeFromClientX(e.clientX, e.currentTarget);
                        if (fromX !== null) {
                          scrubValueRef.current = fromX;
                          setScrubState({ key: trackKey, time: fromX });
                        }
                      }
                      try {
                        e.currentTarget.setPointerCapture?.(e.pointerId);
                      } catch {
                        /* ignore synthetic events */
                      }
                    }}
                    onPointerMove={(e) => {
                      if (!isPointerScrubbingRef.current || !trackKey) return;
                      const fromX = computeScrubTimeFromClientX(e.clientX, e.currentTarget);
                      if (fromX !== null) {
                        scrubValueRef.current = fromX;
                        setScrubState({ key: trackKey, time: fromX });
                      }
                    }}
                    onPointerUp={() => commitScrub()}
                    onPointerCancel={() => commitScrub()}
                    onLostPointerCapture={() => commitScrub()}
                    onBlur={() => commitScrub()}
                    onChange={(e) => {
                      const cap = totalDuration || 1;
                      const raw = Number.parseFloat(e.target.value);
                      if (Number.isNaN(raw)) return;
                      const val = Math.max(0, Math.min(cap, raw));
                      if (isPointerScrubbingRef.current && trackKey) {
                        if (
                          scrubValueRef.current === null ||
                          e.currentTarget.getBoundingClientRect().width === 0
                        ) {
                          scrubValueRef.current = val;
                          setScrubState({ key: trackKey, time: val });
                        }
                        return;
                      }
                      if (isPlaying) resumeAudioAnalyser(audioRef.current);
                      seekTo(val, isPlaying);
                    }}
                    className="absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0"
                  />
                </div>
              </div>

              {/* Utilities */}
              <div className="flex items-center gap-1 shrink-0">
                <div className="hidden sm:flex items-center gap-1 rounded-lg border border-line bg-card px-1.5 py-1">
                  <button
                    type="button"
                    onClick={() =>
                      setPref('audioVolume', prefs.audioVolume > 0 ? 0 : 1)
                    }
                    title={prefs.audioVolume === 0 ? 'Unmute' : 'Mute audio'}
                    aria-label={prefs.audioVolume === 0 ? 'Unmute audio' : 'Mute audio'}
                    className="text-muted hover:text-ink transition-colors"
                  >
                    {prefs.audioVolume === 0 ? (
                      <X className="size-3.5 text-coral-ink" aria-hidden="true" />
                    ) : (
                      <Volume2 className="size-3.5" aria-hidden="true" />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={prefs.audioVolume}
                    aria-label="Audio volume"
                    onChange={(e) =>
                      setPref('audioVolume', Number.parseFloat(e.target.value))
                    }
                    className="h-1 w-14 cursor-pointer accent-blue"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleSpeedCycle}
                  title="Cycle playback speed"
                  className="rounded-lg border border-line bg-card px-2 py-1 font-mono text-[11px] font-semibold text-ink hover:bg-paper-alt transition-colors"
                >
                  {playbackRate}×
                </button>
                <button
                  type="button"
                  onClick={() => {
                    addBookmark();
                    toast.success(`Saved bookmark at ${formatTime(currentTime)}`);
                  }}
                  title="Bookmark this timestamp"
                  aria-label="Bookmark timestamp"
                  className="flex size-8 items-center justify-center rounded-lg border border-line bg-card text-muted hover:text-blue hover:border-blue/40 transition-colors"
                >
                  <Bookmark className="size-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowQueue((v) => !v)}
                  title="Show Up Next audio queue"
                  aria-label="Toggle queue"
                  className={cn(
                    'relative flex size-8 items-center justify-center rounded-lg border transition-colors',
                    showQueue
                      ? 'border-blue bg-blue-wash text-blue-ink'
                      : 'border-line bg-card text-muted hover:text-ink',
                  )}
                >
                  <ListMusic className="size-3.5" />
                  {queue.length > 0 && (
                    <span className="absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full bg-blue text-[9px] font-bold text-white">
                      {queue.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownload()}
                  disabled={downloading || Boolean(track.live && !track.live.done)}
                  title={
                    track.live && !track.live.done
                      ? 'Full WAV download unlocks when audio generation finishes'
                      : 'Download WAV audio'
                  }
                  aria-label="Download WAV"
                  className="hidden sm:flex size-8 items-center justify-center rounded-lg border border-line bg-card text-muted hover:text-ink disabled:opacity-50"
                >
                  {downloading ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={clear}
                  aria-label="Close player"
                  title="Close audio player"
                  className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-paper-alt hover:text-ink transition-colors"
                >
                  <X className="size-4" />
                </button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

const SPECTRUM_BAR_COUNT = 7;

function LiveDockSpectrum({ playing }: { playing: boolean }) {
  const disabled = useMotionDisabled();
  const barRefs = useRef<Array<HTMLSpanElement | null>>([]);

  useEffect(() => {
    if (disabled) return;
    return subscribeAudioEnergy((frame) => {
      for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
        const bar = barRefs.current[i];
        if (!bar) continue;
        const val = frame.active ? (frame.bands[i] ?? 0) : 0;
        const scale = 0.22 + val * 0.78;
        bar.style.transform = `scaleY(${scale.toFixed(3)})`;
        bar.style.opacity = frame.active ? '1' : '0.45';
      }
    });
  }, [disabled]);

  if (disabled) {
    return <Volume2 className="size-3.5 shrink-0 text-blue" aria-hidden="true" />;
  }

  return (
    <span
      aria-hidden="true"
      className="inline-flex h-3.5 shrink-0 items-end gap-[2px]"
      title={playing ? 'Live voice frequency spectrum' : 'Audio paused'}
    >
      {Array.from({ length: SPECTRUM_BAR_COUNT }).map((_, i) => (
        <span
          key={i}
          ref={(el) => {
            barRefs.current[i] = el;
          }}
          className="h-full w-[2.5px] origin-bottom rounded-full bg-blue transition-opacity duration-150"
          style={{ transform: 'scaleY(0.24)', opacity: playing ? 1 : 0.45 }}
        />
      ))}
    </span>
  );
}

/**
 * Global keyboard shortcuts for audio playback (mounted once in the app shell):
 * - Space: play / pause
 * - [: seek backward 10s
 * - ]: seek forward 10s
 */
export function useAudioKeyboard() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'BUTTON' ||
          target.isContentEditable)
      ) {
        return;
      }
      const state = useAudioStore.getState();
      if (!state.track) return;

      if (e.code === 'Space') {
        e.preventDefault();
        state.setPlaying(!state.isPlaying);
      } else if (e.key === '[') {
        e.preventDefault();
        state.seekTo(Math.max(0, state.currentTime - 10));
      } else if (e.key === ']') {
        e.preventDefault();
        const cap = state.duration || state.track.durationSeconds || state.currentTime + 10;
        state.seekTo(Math.min(cap, state.currentTime + 10));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
