'use client';

import { BookOpen, Headphones, Play, RefreshCw, Sparkles, Volume2, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils/cn';
import { NarrationOptions } from './NarrationOptions';

interface ListenChoiceModalProps {
  isOpen: boolean;
  onClose: () => void;
  filename: string;
  hasExistingAudio: boolean;
  onSelectNarration: () => void;
  onRegenerateNarration?: () => void;
  onSelectPodcast: () => void;
}

export function ListenChoiceModal({
  isOpen,
  onClose,
  filename,
  hasExistingAudio,
  onSelectNarration,
  onRegenerateNarration,
  onSelectPodcast,
}: ListenChoiceModalProps) {
  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="relative w-full max-w-lg overflow-hidden rounded-2xl border border-line bg-card shadow-2xl animate-in zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line bg-paper-alt px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex size-9 items-center justify-center rounded-xl bg-blue/10 text-blue">
              <Headphones className="size-4.5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-ink">Listen to Document</h3>
              <p className="text-[11px] text-muted truncate max-w-[320px]">{filename}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Listen options"
            className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-ink transition-colors"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Modal Choices */}
        <div className="p-5 space-y-3">
          <p className="text-xs text-muted mb-2">
            Choose how you would like to experience this document audibly:
          </p>

          {/* Option A: Verbatim Document Narration */}
          <div
            onClick={() => {
              if (!hasExistingAudio) {
                onClose();
                onSelectNarration();
              }
            }}
            role="button"
            tabIndex={0}
            className={cn(
              'group flex items-start gap-3.5 rounded-xl border border-line bg-paper p-4 text-left transition-all',
              !hasExistingAudio ? 'hover:border-blue hover:bg-blue-wash/30 hover:shadow-sm cursor-pointer' : 'border-line/80',
            )}
          >
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-blue/10 text-blue group-hover:bg-blue group-hover:text-white transition-colors">
              <BookOpen className="size-5" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-ink group-hover:text-blue-ink">
                  📖 Read Document Aloud
                </span>
                {hasExistingAudio ? (
                  <span className="rounded bg-mint-wash px-1.5 py-0.5 text-[10px] font-semibold text-mint-ink">
                    ✓ Audio Ready
                  </span>
                ) : (
                  <span className="rounded bg-paper-alt px-1.5 py-0.5 text-[10px] text-muted border border-line">
                    Verbatim Text
                  </span>
                )}
              </div>
              <p className="mt-1 text-[11px] text-muted leading-relaxed">
                Word-for-word narration with real-time sentence tracking, phrase-level audio muting, and full text alignment.
              </p>

              {hasExistingAudio && (
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line/60 pt-2.5">
                  <Button
                    variant="primary"
                    size="sm"
                    leadingIcon={<Play className="size-3.5" />}
                    onClick={(e) => {
                      e.stopPropagation();
                      onClose();
                      onSelectNarration();
                    }}
                  >
                    Play Audio
                  </Button>
                  {onRegenerateNarration && (
                    <Button
                      variant="secondary"
                      size="sm"
                      leadingIcon={<RefreshCw className="size-3.5" />}
                      onClick={(e) => {
                        e.stopPropagation();
                        onClose();
                        onRegenerateNarration();
                      }}
                      title="Regenerate this audio with the current voice"
                    >
                      Regenerate
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Option B: Two-Host Study Podcast */}
          <div
            onClick={() => {
              onClose();
              onSelectPodcast();
            }}
            role="button"
            tabIndex={0}
            className="group flex items-start gap-3.5 rounded-xl border border-line bg-paper p-4 text-left transition-all hover:border-mint hover:bg-mint-wash/30 hover:shadow-sm cursor-pointer"
          >
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-mint/10 text-mint group-hover:bg-mint group-hover:text-white transition-colors">
              <Volume2 className="size-5" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-ink group-hover:text-mint-ink flex items-center gap-1.5">
                  🎙️ Two-Host Study Podcast
                  <Sparkles className="size-3 text-sunny" />
                </span>
                <span className="rounded bg-mint-wash px-1.5 py-0.5 text-[10px] font-semibold text-mint-ink">
                  Kokoro-82M Studio
                </span>
              </div>
              <p className="mt-1 text-[11px] text-muted leading-relaxed">
                NotebookLM-style discussion between two AI co-hosts. Choose depth (Quick vs Comprehensive) and custom voice pairs.
              </p>
            </div>
          </div>

          {/* Narration Preferences / Cleaner Listening */}
          <div className="mt-2 rounded-xl border border-line bg-paper-alt/50 p-3.5">
            <NarrationOptions />
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
