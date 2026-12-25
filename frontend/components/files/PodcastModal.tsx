'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckSquare,
  Download,
  Headphones,
  Loader2,
  Pause,
  Play,
  RotateCw,
  Sparkles,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/Button';
import { ApiError } from '@/lib/api/client';
import { mediaTokenStore } from '@/lib/api/mediaToken';
import {
  studyApi,
  type PodcastDialogueItem,
  type PodcastRequest,
  type PodcastResponse,
} from '@/lib/api/endpoints';
import { useModalJobProgress } from '@/lib/hooks/useModalJobProgress';
import { useAudioStore } from '@/lib/stores/audio';
import { useNotificationsStore } from '@/lib/stores/notifications';
import { fileDetailHref } from '@/lib/utils/routes';
import { cn } from '@/lib/utils/cn';

interface PodcastModalProps {
  fileId: number;
  filename: string;
  isOpen: boolean;
  onClose: () => void;
  initialTopics?: string[];
  onClearInitialTopics?: () => void;
}

type DepthMode = 'quick' | 'comprehensive' | 'custom';
type DuoMode = 'bella_michael' | 'heart_adam' | 'nicole_sky' | 'adam_michael';

interface DuoOption {
  id: DuoMode;
  name: string;
  hostA: string;
  hostB: string;
  desc: string;
}

const DUO_OPTIONS: DuoOption[] = [
  {
    id: 'bella_michael',
    name: 'Alex & Jordan',
    hostA: 'Bella (Host)',
    hostB: 'Michael (Expert)',
    desc: 'Dynamic Co-ed Duo (Energetic & Insightful)',
  },
  {
    id: 'heart_adam',
    name: 'Emma & David',
    hostA: 'Heart (Host)',
    hostB: 'Adam (Expert)',
    desc: 'Warm & Articulate (Smooth & Exam-Focused)',
  },
  {
    id: 'nicole_sky',
    name: 'Nicole & Sky',
    hostA: 'Nicole (Host)',
    hostB: 'Sky (Expert)',
    desc: 'Two Female Co-hosts (Lively & Conversational)',
  },
  {
    id: 'adam_michael',
    name: 'Adam & Michael',
    hostA: 'Adam (Host)',
    hostB: 'Michael (Expert)',
    desc: 'Two Male Co-hosts (Deep & Technical Analysis)',
  },
];

function formatTime(seconds: number): string {
  if (!seconds || Number.isNaN(seconds)) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export function PodcastModal({
  fileId,
  filename,
  isOpen,
  onClose,
  initialTopics,
  onClearInitialTopics,
}: PodcastModalProps) {
  // Configuration options
  const [depth, setDepth] = useState<DepthMode>('quick');
  const [duo, setDuo] = useState<DuoMode>('bella_michael');
  const [downloadingWav, setDownloadingWav] = useState(false);

  // Custom topic selection
  const [availableHeadings, setAvailableHeadings] = useState<string[]>([]);
  const [selectedTopics, setSelectedTopics] = useState<string[]>([]);
  const [loadingHeadings, setLoadingHeadings] = useState(false);

  // Generation and response state
  const [data, setData] = useState<PodcastResponse | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const genAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      genAbortRef.current?.abort();
    };
  }, []);

  // Studio Audio Player states
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [audioSrc, setAudioSrc] = useState<string | null>(null);
  const retriedAudioErrRef = useRef(false);

  // Revoke any fallback blob: audioSrc URL when replaced or unmounted.
  useEffect(() => {
    const current = audioSrc;
    return () => {
      if (current && current.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(current);
        } catch {
          /* ignore */
        }
      }
    };
  }, [audioSrc]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [activeTurnIdx, setActiveTurnIdx] = useState<number | null>(null);
  const turnsContainerRef = useRef<HTMLDivElement>(null);

  // Poll backend /status for live job_progress while podcast synthesizes
  const liveProgress = useModalJobProgress({
    fileId,
    active: isGenerating,
    stageFilter: (stage) => {
      const lower = stage.toLowerCase();
      return lower.includes('podcast') || lower.includes('synthesiz');
    },
  });

  // Pre-seed custom topics if launched from Quiz Weak-Spot Loop
  useEffect(() => {
    if (!isOpen || !initialTopics || initialTopics.length === 0) return;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      setDepth('custom');
      setAvailableHeadings((prev) => Array.from(new Set([...initialTopics, ...prev])));
      setSelectedTopics(initialTopics);
      onClearInitialTopics?.();
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, initialTopics, onClearInitialTopics]);

  // Sync token and load headings
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      void mediaTokenStore.ensure();
      setLoadingHeadings(true);
      studyApi
        .getHeadings(fileId)
        .then((res) => {
          if (cancelled) return;
          if (res?.headings && res.headings.length > 0) {
            setAvailableHeadings((prev) => Array.from(new Set([...prev, ...res.headings])));
            setSelectedTopics((prev) => (prev.length > 0 ? prev : res.headings.slice(0, 5)));
          } else {
            setAvailableHeadings((prev) => (prev.length > 0 ? prev : []));
          }
        })
        .catch(() => {
          /* preserve any weak topics seeded for custom focus */
        })
        .finally(() => {
          if (!cancelled) setLoadingHeadings(false);
        });
    });
    return () => {
      cancelled = true;
    };
  }, [fileId, isOpen]);

  // Escape-to-close + scroll lock while modal is open
  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, onClose]);

  // Stop audio on close
  useEffect(() => {
    if (!isOpen && audioRef.current) {
      audioRef.current.pause();
      setIsPlaying(false);
    }
  }, [isOpen]);

  // Bind synthesized audio URL whenever the modal reopens or audioSrc changes
  // (covers closing the modal mid-generation and reopening after synthesis finishes).
  useEffect(() => {
    if (!isOpen || !audioSrc) return;
    const el = audioRef.current;
    if (!el) return;
    if (el.src !== audioSrc) {
      el.src = audioSrc;
      el.load();
    }
  }, [isOpen, audioSrc]);

  // Connect audio events and sync active turn + refresh expired ?mt= token once on error
  useEffect(() => {
    if (!isOpen) return;
    const el = audioRef.current;
    if (!el) return;

    const onPlay = () => {
      useAudioStore.getState().setPlaying(false);
      setIsPlaying(true);
    };
    const onPause = () => setIsPlaying(false);
    const onEnded = () => {
      setIsPlaying(false);
      setActiveTurnIdx(null);
    };

    const onLoadedMetadata = () => {
      retriedAudioErrRef.current = false;
      if (el.duration && !Number.isNaN(el.duration)) {
        setDuration(el.duration);
      }
    };

    const onError = () => {
      if (retriedAudioErrRef.current || !data?.has_audio) return;
      retriedAudioErrRef.current = true;
      const resumeTime = el.currentTime || currentTime;
      const wasPlaying = !el.paused;
      void mediaTokenStore
        .ensure(true)
        .then(async (freshMt) => {
          const refreshed = freshMt
            ? (() => {
                const rawUrl = studyApi.podcastAudioUrl(fileId, freshMt);
                return `${rawUrl}${rawUrl.includes('?') ? '&' : '?'}v=${Date.now()}`;
              })()
            : await studyApi.podcastAudioBlobUrl(fileId);
          setAudioSrc(refreshed);
          const target = audioRef.current;
          if (!target) return;
          target.src = refreshed;
          target.load();
          const restore = () => {
            target.removeEventListener('loadedmetadata', restore);
            if (resumeTime > 0 && Number.isFinite(resumeTime)) {
              try {
                target.currentTime = resumeTime;
              } catch {
                /* ignore seek error before ready */
              }
            }
            if (wasPlaying) {
              void target.play().catch(() => undefined);
            }
          };
          target.addEventListener('loadedmetadata', restore);
        })
        .catch(() => {
          toast.error('Podcast audio stream expired. Click Regenerate or try again.');
        });
    };

    const onTimeUpdate = () => {
      const cur = el.currentTime;
      setCurrentTime(cur);

      // Find which dialogue turn is currently speaking based on timestamps
      if (data?.dialogue && data.dialogue.length > 0) {
        const idx = data.dialogue.findIndex((t) => {
          if (t.start_time !== undefined && t.end_time !== undefined) {
            return cur >= t.start_time && cur <= t.end_time + 0.35;
          }
          return false;
        });
        if (idx !== -1 && idx !== activeTurnIdx) {
          setActiveTurnIdx(idx);
          // Gently scroll turn into view
          const turnEl = document.getElementById(`podcast-turn-${idx}`);
          if (turnEl) {
            turnEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        }
      }
    };

    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('ended', onEnded);
    el.addEventListener('loadedmetadata', onLoadedMetadata);
    el.addEventListener('timeupdate', onTimeUpdate);
    el.addEventListener('error', onError);

    return () => {
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('loadedmetadata', onLoadedMetadata);
      el.removeEventListener('timeupdate', onTimeUpdate);
      el.removeEventListener('error', onError);
    };
  }, [isOpen, fileId, data, activeTurnIdx, currentTime]);

  // Generate Podcast Script & Kokoro Audio
  const handleGenerate = async () => {
    genAbortRef.current?.abort();
    const controller = new AbortController();
    genAbortRef.current = controller;
    if (audioRef.current) {
      audioRef.current.pause();
    }
    setIsPlaying(false);
    setActiveTurnIdx(null);
    setIsGenerating(true);

    try {
      const req: PodcastRequest = {
        depth,
        duo,
        selected_topics: depth === 'custom' ? selectedTopics : undefined,
      };

      const res = await studyApi.generatePodcast(fileId, req, controller.signal);
      if (controller.signal.aborted) return;
      setData(res);

      if (res.duration_seconds) {
        setDuration(res.duration_seconds);
      }

      // If backend synthesized audio, store URL in state so it binds even if the modal
      // was closed during synthesis and reopened later.
      if (res.has_audio) {
        retriedAudioErrRef.current = false;
        const freshMt = await mediaTokenStore.ensure(true);
        const rawUrl = studyApi.podcastAudioUrl(fileId, freshMt);
        const audioUrl = `${rawUrl}${rawUrl.includes('?') ? '&' : '?'}v=${Date.now()}`;
        setAudioSrc(audioUrl);
        if (audioRef.current) {
          audioRef.current.src = audioUrl;
          audioRef.current.load();
        }
        toast.success('Kokoro studio podcast ready! Click play to listen.');
        useNotificationsStore.getState().pushNotification({
          kind: 'audio',
          title: 'Studio podcast ready',
          description: filename,
          href: fileDetailHref(fileId),
        });
      } else {
        toast.info('Podcast script generated.');
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      toast.error(
        err instanceof ApiError
          ? err.message
          : 'Failed to generate study podcast. Please try again.',
      );
    } finally {
      if (!controller.signal.aborted) {
        setIsGenerating(false);
      }
    }
  };

  const togglePlayPause = () => {
    if (!audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
    } else {
      useAudioStore.getState().setPlaying(false);
      audioRef.current.play().catch(() => {
        toast.info('Click play again to start audio playback.');
      });
    }
  };

  const seekTurn = (turn: PodcastDialogueItem, idx: number) => {
    if (!audioRef.current) return;
    setActiveTurnIdx(idx);
    if (turn.start_time !== undefined) {
      useAudioStore.getState().setPlaying(false);
      audioRef.current.currentTime = turn.start_time;
      if (!isPlaying) {
        audioRef.current.play().catch(() => {});
      }
    }
  };

  const handleScrub = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number.parseFloat(e.target.value);
    setCurrentTime(val);
    if (audioRef.current) {
      audioRef.current.currentTime = val;
    }
  };

  const toggleTopic = (topic: string) => {
    setSelectedTopics((prev) =>
      prev.includes(topic) ? prev.filter((t) => t !== topic) : [...prev, topic],
    );
  };

  const selectAllTopics = () => setSelectedTopics([...availableHeadings]);
  const clearTopics = () => setSelectedTopics([]);

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Two-Host Study Podcast Studio"
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-xs animate-in fade-in duration-150"
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-line bg-card shadow-2xl">
        {/* Hidden native audio element for Kokoro playback */}
        <audio ref={audioRef} src={audioSrc ?? undefined} preload="metadata" />

        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-line bg-paper-alt px-5 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex size-9 items-center justify-center rounded-xl bg-blue/10 text-blue">
              <Headphones className="size-4.5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-ink">Two-Host Study Podcast Studio</h2>
                <span className="rounded bg-mint-wash px-1.5 py-0.5 text-[10px] font-bold text-mint-ink">
                  Kokoro-82M Neural Audio
                </span>
              </div>
              <p className="text-[11px] text-muted truncate max-w-[420px]">{filename}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close podcast studio"
            className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-ink transition-colors"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Configuration Top Bar */}
        <div className="border-b border-line bg-paper px-5 py-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Depth Preset Pills */}
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-semibold text-muted uppercase tracking-wider">Depth:</span>
              <div className="flex items-center rounded-lg border border-line bg-paper-alt p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setDepth('quick')}
                  className={cn(
                    'flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
                    depth === 'quick' ? 'bg-blue text-white shadow-2xs font-semibold' : 'text-muted hover:text-ink',
                  )}
                >
                  <span>⚡ Quick (3-5 min)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDepth('comprehensive')}
                  className={cn(
                    'flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
                    depth === 'comprehensive'
                      ? 'bg-blue text-white shadow-2xs font-semibold'
                      : 'text-muted hover:text-ink',
                  )}
                >
                  <span>📚 Comprehensive (8-12 min)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDepth('custom')}
                  className={cn(
                    'flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
                    depth === 'custom' ? 'bg-blue text-white shadow-2xs font-semibold' : 'text-muted hover:text-ink',
                  )}
                >
                  <span>🎯 Specific Topics</span>
                </button>
              </div>
            </div>

            {/* Voice Duo Picker */}
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-semibold text-muted uppercase tracking-wider">Host Duo:</span>
              <select
                value={duo}
                onChange={(e) => setDuo(e.target.value as DuoMode)}
                className="rounded-lg border border-line bg-paper-alt px-2.5 py-1 text-xs font-semibold text-ink focus:border-blue focus:outline-none"
              >
                {DUO_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.name} ({opt.desc.split('(')[0].trim()})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Custom Topic Selection Checklist (Accordion when 'custom' selected) */}
          {depth === 'custom' && (
            <div className="rounded-xl border border-line/80 bg-paper-alt p-3 space-y-2 animate-in fade-in slide-in-from-top-1 duration-150">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-ink flex items-center gap-1">
                  <span>Select Topics to Cover in Podcast:</span>
                  <span className="text-muted font-normal">
                    ({selectedTopics.length} of {availableHeadings.length} chosen)
                  </span>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={selectAllTopics}
                    className="text-[11px] text-blue hover:underline"
                  >
                    Select All
                  </button>
                  <span className="text-line">|</span>
                  <button
                    type="button"
                    onClick={clearTopics}
                    className="text-[11px] text-muted hover:text-ink hover:underline"
                  >
                    Clear
                  </button>
                </div>
              </div>

              {loadingHeadings ? (
                <div className="flex items-center gap-2 py-2 text-xs text-muted">
                  <Loader2 className="size-3.5 animate-spin text-blue" />
                  <span>Scanning document section headings…</span>
                </div>
              ) : availableHeadings.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-36 overflow-y-auto pr-1">
                  {availableHeadings.map((heading) => {
                    const isChecked = selectedTopics.includes(heading);
                    return (
                      <button
                        key={heading}
                        type="button"
                        onClick={() => toggleTopic(heading)}
                        className={cn(
                          'flex items-center gap-2 rounded-lg border px-2.5 py-1 text-left text-xs transition-colors',
                          isChecked
                            ? 'border-blue bg-blue-wash text-blue-ink font-medium'
                            : 'border-line/70 bg-paper text-muted hover:text-ink',
                        )}
                      >
                        {isChecked ? (
                          <CheckSquare className="size-3.5 text-blue shrink-0" />
                        ) : (
                          <Square className="size-3.5 text-muted shrink-0" />
                        )}
                        <span className="truncate">{heading}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-muted italic">
                  No explicit headings found; the podcast will cover the entire document text.
                </p>
              )}
            </div>
          )}
        </div>

        {/* Modal Body / Dialogue Script */}
        <div ref={turnsContainerRef} className="flex-1 overflow-y-auto p-5 space-y-3.5 min-h-[280px]">
          {!data && !isGenerating && (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <Sparkles className="size-10 text-sunny mb-3 animate-pulse" />
              <h3 className="text-base font-semibold text-ink">Generate Two-Host Audio Discussion</h3>
              <p className="mt-1.5 text-xs text-muted max-w-md leading-relaxed">
                Transforms this document into a natural study podcast with two distinct Kokoro neural voices discussing concepts, analogies, and exam insights.
              </p>
              <Button
                onClick={() => void handleGenerate()}
                size="md"
                className="mt-5"
                leadingIcon={<Headphones className="size-4" />}
              >
                Generate Study Podcast
              </Button>
            </div>
          )}

          {isGenerating && (
            <div className="flex h-64 flex-col items-center justify-center gap-3 text-sm text-muted">
              <Loader2 className="size-8 animate-spin text-blue" />
              <span className="font-medium text-ink">
                {liveProgress?.stage || 'Producing Kokoro studio podcast…'}
              </span>
              {liveProgress && liveProgress.total > 0 && (
                <span className="text-xs font-medium text-blue-ink">
                  Step {Math.min(Math.max(liveProgress.current, 1), liveProgress.total)} of {liveProgress.total}
                </span>
              )}
              <p className="text-xs text-muted max-w-xs text-center">
                Generating conversational script with local AI and synthesizing dual-speaker neural speech.
              </p>
            </div>
          )}

          {data && (
            <div className="space-y-3">
              <div className="flex items-center justify-between border-b border-line pb-2 text-xs">
                <span className="font-semibold text-ink uppercase tracking-wider">{data.title}</span>
                <span className="text-muted">
                  {data.dialogue.length} dialogue turns • {formatTime(duration)}
                </span>
              </div>

              {data.dialogue.map((turn, idx) => {
                const isAlex = turn.speaker.toLowerCase() === 'alex';
                const isCurrent = activeTurnIdx === idx;
                return (
                  <div
                    key={idx}
                    id={`podcast-turn-${idx}`}
                    onClick={() => seekTurn(turn, idx)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        seekTurn(turn, idx);
                      }
                    }}
                    role="button"
                    tabIndex={0}
                    className={cn(
                      'cursor-pointer flex items-start gap-3 p-3.5 rounded-xl border transition-all duration-150',
                      isCurrent
                        ? 'border-blue bg-blue-wash ring-2 ring-blue/30 shadow-sm'
                        : isAlex
                          ? 'border-blue/20 bg-blue-wash/20 hover:border-blue/40'
                          : 'border-mint/20 bg-mint-wash/20 hover:border-mint/40',
                    )}
                  >
                    <div
                      className={cn(
                        'flex size-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold text-white shadow-2xs',
                        isAlex ? 'bg-blue' : 'bg-mint',
                      )}
                    >
                      {isAlex ? 'A' : 'J'}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1.5 mb-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-bold text-ink">{turn.speaker}</span>
                          <span className="text-[10px] text-muted">
                            {isAlex ? '(Host)' : '(Expert)'}
                          </span>
                        </div>
                        {isCurrent ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-blue-ink animate-pulse">
                            <Volume2 className="size-3 text-blue" />
                            Speaking
                          </span>
                        ) : turn.start_time !== undefined ? (
                          <span className="text-[10px] text-muted font-mono">
                            {formatTime(turn.start_time)}
                          </span>
                        ) : null}
                      </div>
                      <p className="text-xs text-ink leading-relaxed">{turn.line}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Studio Audio Player Footer */}
        {data && (
          <div className="border-t border-line bg-paper-alt px-5 py-3 space-y-2.5">
            {/* Scrubber and Time Indicators */}
            <div className="flex items-center gap-3 text-xs font-mono text-muted">
              <span className="w-10 text-right">{formatTime(currentTime)}</span>
              <input
                type="range"
                min={0}
                max={duration || 100}
                step={0.1}
                value={currentTime}
                onChange={handleScrub}
                className="flex-1 accent-blue h-1.5 bg-line rounded-lg cursor-pointer"
              />
              <span className="w-10">{formatTime(duration)}</span>
            </div>

            {/* Playback Controls & Action Buttons */}
            <div className="flex items-center justify-between">
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={<RotateCw className="size-3.5" />}
                onClick={() => void handleGenerate()}
                disabled={isGenerating}
              >
                Regenerate
              </Button>

              <div className="flex items-center gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  leadingIcon={
                    isPlaying ? (
                      <Pause className="size-3.5" />
                    ) : (
                      <Play className="size-3.5 fill-current" />
                    )
                  }
                  onClick={togglePlayPause}
                >
                  {isPlaying ? 'Pause Podcast' : 'Play Two-Host Podcast'}
                </Button>

                {data.has_audio && (
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={downloadingWav}
                    leadingIcon={<Download className="size-3.5" />}
                    onClick={async () => {
                      if (downloadingWav) return;
                      setDownloadingWav(true);
                      try {
                        const blobUrl = await studyApi.podcastAudioBlobUrl(fileId);
                        const a = document.createElement('a');
                        a.href = blobUrl;
                        const stem = filename.replace(/\.[^.]+$/, '') || 'study';
                        a.download = `podcast_${stem}.wav`;
                        document.body.appendChild(a);
                        a.click();
                        document.body.removeChild(a);
                        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 30_000);
                      } catch {
                        toast.error('Could not download podcast audio.');
                      } finally {
                        setDownloadingWav(false);
                      }
                    }}
                    title="Download Kokoro podcast audio (.wav)"
                  >
                    Download .wav
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
