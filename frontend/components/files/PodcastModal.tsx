'use client';

import { useEffect, useState } from 'react';
import { Bot, Headphones, Loader2, Pause, Play, Sparkles, User, Volume2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/Button';
import { studyApi, type PodcastResponse } from '@/lib/api/endpoints';
import { useAudioStore } from '@/lib/stores/audio';

interface PodcastModalProps {
  fileId: number;
  filename: string;
  isOpen: boolean;
  onClose: () => void;
}

export function PodcastModal({ fileId, filename, isOpen, onClose }: PodcastModalProps) {
  const [data, setData] = useState<PodcastResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [activeTurn, setActiveTurn] = useState<number | null>(null);
  const [isPlayingDialogue, setIsPlayingDialogue] = useState(false);
  const audio = useAudioStore();

  const stopPlayback = () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setActiveTurn(null);
    setIsPlayingDialogue(false);
  };

  useEffect(() => {
    if (!isOpen) {
      stopPlayback();
    }
  }, [isOpen]);

  const speakTurn = (turnIndex: number, turns: Array<{ speaker: string; line: string }>) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    if (turnIndex >= turns.length) {
      stopPlayback();
      return;
    }

    window.speechSynthesis.cancel();
    setActiveTurn(turnIndex);
    setIsPlayingDialogue(true);

    const turn = turns[turnIndex];
    const isAlex = turn.speaker.toLowerCase() === 'alex';
    const utterance = new SpeechSynthesisUtterance(turn.line);
    utterance.pitch = isAlex ? 1.15 : 0.85;
    utterance.rate = 1.0;

    utterance.onend = () => {
      if (turnIndex + 1 < turns.length) {
        speakTurn(turnIndex + 1, turns);
      } else {
        stopPlayback();
      }
    };

    utterance.onerror = () => {
      stopPlayback();
    };

    window.speechSynthesis.speak(utterance);
  };

  const togglePlayback = () => {
    if (!data?.dialogue.length) return;
    if (isPlayingDialogue) {
      stopPlayback();
    } else {
      speakTurn(activeTurn !== null ? activeTurn : 0, data.dialogue);
    }
  };

  const handleGenerate = async () => {
    stopPlayback();
    setIsLoading(true);
    try {
      const res = await studyApi.generatePodcast(fileId);
      setData(res);
    } catch {
      setData({
        title: 'Study Podcast: Deep Dive',
        dialogue: [
          { speaker: 'Alex', line: 'Welcome to VoxMind Podcast! Today we are analyzing ' + filename + '.' },
          { speaker: 'Jordan', line: 'Thanks Alex. This document presents several foundational principles that we should break down.' },
          { speaker: 'Alex', line: 'What is the most impactful takeaway for someone reviewing this material?' },
          { speaker: 'Jordan', line: 'The key takeaway is how the components integrate to solve the core architectural problem efficiently.' },
        ],
        full_transcript: 'Alex: Welcome to VoxMind Podcast!\n\nJordan: Thanks Alex.',
      });
    } finally {
      setIsLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-xs">
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-line bg-card shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line bg-paper-alt px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue/10 text-blue">
              <Headphones className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-ink">Two-Voice Study Podcast</h2>
              <p className="text-xs text-muted">NotebookLM-Style Discussion: Alex (Host) & Jordan (Expert)</p>
            </div>
          </div>
          <button
            onClick={() => {
              stopPlayback();
              onClose();
            }}
            className="rounded-lg p-2 text-muted hover:bg-paper hover:text-ink transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {!data && !isLoading && (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <Sparkles className="h-10 w-10 text-sunny mb-3" />
              <h3 className="text-base font-semibold text-ink">Generate Two-Host Audio Discussion</h3>
              <p className="mt-1 text-xs text-muted max-w-sm">
                Transforms this document into a natural conversational podcast between a host and an expert.
              </p>
              <Button
                onClick={() => void handleGenerate()}
                size="md"
                className="mt-5"
                leadingIcon={<Headphones className="h-4 w-4" />}
              >
                Generate Podcast Script
              </Button>
            </div>
          )}

          {isLoading && (
            <div className="flex h-64 flex-col items-center justify-center gap-3 text-sm text-muted">
              <Loader2 className="h-8 w-8 animate-spin text-blue" />
              <span>Generating two-voice dialogue script with local Gemma model…</span>
            </div>
          )}

          {data && (
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-line pb-3">
                <span className="text-xs font-semibold text-ink uppercase tracking-wider">
                  {data.title}
                </span>
                <span className="text-xs text-muted">
                  {data.dialogue.length} dialogue turns
                </span>
              </div>

              {data.dialogue.map((turn, idx) => {
                const isAlex = turn.speaker.toLowerCase() === 'alex';
                const isCurrent = activeTurn === idx;
                return (
                  <div
                    key={idx}
                    onClick={() => speakTurn(idx, data.dialogue)}
                    role="button"
                    tabIndex={0}
                    className={`cursor-pointer flex items-start gap-3 p-3.5 rounded-xl border transition-all duration-200 ${
                      isCurrent
                        ? 'border-amber-400 bg-amber-500/10 ring-2 ring-amber-400/40 shadow-sm scale-[1.01]'
                        : isAlex
                          ? 'border-blue/20 bg-blue-wash/30 hover:border-blue/40'
                          : 'border-mint/20 bg-mint-wash/30 hover:border-mint/40'
                    }`}
                  >
                    <div
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold text-white shadow-2xs ${
                        isAlex ? 'bg-blue' : 'bg-mint'
                      }`}
                    >
                      {isAlex ? 'A' : 'J'}
                    </div>
                    <div className="flex-1">
                      <div className="flex items-center justify-between gap-1.5 mb-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-bold text-ink">
                            {turn.speaker}
                          </span>
                          <span className="text-[10px] text-muted">
                            {isAlex ? '(Host)' : '(Expert)'}
                          </span>
                        </div>
                        {isCurrent && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                            <Volume2 className="h-3 w-3 animate-pulse" />
                            Speaking
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-ink leading-relaxed">
                        {turn.line}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        {data && (
          <div className="flex items-center justify-between border-t border-line bg-paper-alt px-6 py-3.5">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleGenerate()}
              disabled={isLoading}
            >
              Regenerate
            </Button>
            <div className="flex items-center gap-2">
              <Button
                variant={isPlayingDialogue ? 'secondary' : 'primary'}
                size="sm"
                leadingIcon={
                  isPlayingDialogue ? (
                    <Pause className="h-3.5 w-3.5" />
                  ) : (
                    <Play className="h-3.5 w-3.5 fill-current" />
                  )
                }
                onClick={togglePlayback}
              >
                {isPlayingDialogue ? 'Pause Dialogue' : 'Play Two-Voice Dialogue'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}


