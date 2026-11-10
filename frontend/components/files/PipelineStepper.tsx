'use client';

/**
 * Active Document Intelligence Hub & Live AI Ribbon.
 *
 * Replaces the static 5-step wire with an interactive, dynamic document control hub:
 *
 * 1. Live AI Working Mode: When background jobs (Ollama summarization, Moondream vision,
 *    or Kokoro audio synthesis) are active, displays a pulsing neural model telemetry
 *    ribbon with live elapsed timer and animated gradient shimmer progress.
 *
 * 2. Ready / Study Mode: Surfaces an interactive, segmented control bar providing
 *    instant document status, visual intelligence shortcuts (jump to diagram analysis),
 *    one-click output mode toggles (Full text, Summary, Explain), and unified
 *    speech / duo podcast audio actions.
 */

import {
  Check,
  FileText,
  Headphones,
  ImageIcon,
  Sparkles,
  Zap,
} from 'lucide-react';

import { cn } from '@/lib/utils/cn';
import type {
  FileDetail,
  JobProgress,
  OutputMode,
  ProcessingStatus,
  Tier,
} from '@/types/api';

interface PipelineStepperProps {
  file: FileDetail;
  tier: Tier | null;
  /** Whether the mode currently on screen already has audio. */
  hasAudioForMode?: boolean;
  mode?: OutputMode;
  onSelectMode?: (mode: OutputMode) => void;
  onListenClick?: () => void;
  onJumpToImages?: () => void;
  jobProgress?: JobProgress | null;
}

const STATUS_LABEL: Partial<Record<ProcessingStatus, string>> = {
  EXTRACTING: 'Reading document & extracting layout',
  PENDING_OCR: 'Optical Character Recognition in progress',
  SUMMARIZING: 'Synthesizing document understanding',
  GENERATING_AUDIO: 'Generating neural audio narration',
};

function formatElapsed(seconds?: number): string {
  if (!seconds || seconds <= 0) return 'Active';
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function PipelineStepper({
  file,
  tier,
  hasAudioForMode = false,
  mode,
  onSelectMode,
  onListenClick,
  onJumpToImages,
  jobProgress,
}: PipelineStepperProps) {
  const isRunning =
    file.status === 'EXTRACTING' ||
    file.status === 'PENDING_OCR' ||
    file.status === 'SUMMARIZING' ||
    file.status === 'GENERATING_AUDIO' ||
    (jobProgress !== null && jobProgress !== undefined && !jobProgress.done);

  // --------------------------------------------------------------------------
  // STATE 1: LIVE GENERATION / LOCAL AI WORKING
  // --------------------------------------------------------------------------
  if (isRunning) {
    let modelTitle = 'Local Neural Engine';
    let modelSub = 'Processing on device';
    let engineIcon = <Sparkles className="size-4 text-blue animate-pulse" />;

    if (file.status === 'GENERATING_AUDIO') {
      modelTitle = 'Kokoro-82M Neural TTS Engine';
      modelSub = 'Synthesizing on-device speech narration & study podcast';
      engineIcon = <Headphones className="size-4 text-mint-ink animate-bounce" />;
    } else if (file.status === 'SUMMARIZING') {
      modelTitle = 'Ollama Gemma 3 Neural Engine';
      modelSub =
        mode === 'explain'
          ? 'Generating conceptual explanations & walkthrough'
          : 'Synthesizing structured exam notes & study highlights';
      engineIcon = <Zap className="size-4 text-sunny-ink animate-pulse" />;
    } else if (file.status === 'EXTRACTING' || file.status === 'PENDING_OCR') {
      modelTitle = 'Document Layout & OCR Engine';
      modelSub = 'Reconstructing headings, tables & typographical layout';
      engineIcon = <FileText className="size-4 text-blue-ink animate-pulse" />;
    }

    const stageLabel = jobProgress?.stage ?? STATUS_LABEL[file.status] ?? modelSub;
    const isDeterminate = Boolean(
      jobProgress && jobProgress.determinate && jobProgress.total > 0,
    );
    const percent = isDeterminate
      ? Math.min(
          100,
          Math.max(5, Math.round((jobProgress!.current / jobProgress!.total) * 100)),
        )
      : null;

    return (
      <div className="relative overflow-hidden rounded-xl border border-blue/30 bg-gradient-to-r from-blue-wash/90 via-paper-alt to-mint-wash/70 p-3 shadow-xs">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex size-7.5 items-center justify-center rounded-lg bg-card shadow-2xs">
              {engineIcon}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-ink">{modelTitle}</span>
                {tier && tier !== 'BELOW_MIN' && (
                  <span className="rounded-full bg-blue/10 px-1.5 py-0.2 text-[9px] font-semibold text-blue-ink">
                    Tier {tier}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-muted">{stageLabel}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {percent !== null && (
              <span className="font-mono text-xs font-bold text-blue-ink">
                {percent}%
              </span>
            )}
            <div className="flex items-center gap-1.5 rounded-md border border-line bg-card/90 px-2 py-0.5 text-[11px] font-mono font-medium text-ink shadow-2xs">
              <span className="size-1.5 rounded-full bg-mint animate-ping" />
              <span>{formatElapsed(jobProgress?.elapsed_seconds)}</span>
            </div>
          </div>
        </div>

        {/* Progress track */}
        <div className="relative h-2 w-full overflow-hidden rounded-full border border-line/60 bg-paper/80">
          {isDeterminate ? (
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue to-mint transition-all duration-300"
              style={{ width: `${percent}%` }}
            />
          ) : (
            <div className="h-full w-2/5 rounded-full bg-gradient-to-r from-blue to-mint animate-[shimmer_1.8s_infinite] shadow-xs" />
          )}
        </div>
      </div>
    );
  }

  // --------------------------------------------------------------------------
  // STATE 2: READY / STUDY MODE (ACTIVE INTELLIGENCE HUB & QUICK ACTIONS)
  // --------------------------------------------------------------------------
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line/80 bg-paper-alt/80 p-2 sm:p-2.5 backdrop-blur-xs shadow-2xs">
      {/* Left: Document Readiness & Visual Provenance */}
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="flex items-center gap-1.5 rounded-lg border border-mint/30 bg-mint-wash px-2.5 py-1 text-xs font-semibold text-mint-ink shadow-2xs">
          <Check className="size-3.5 stroke-[2.5]" />
          <span>Document Ready</span>
        </div>

        {file.embedded_image_count > 0 ? (
          <button
            type="button"
            onClick={onJumpToImages}
            className="group flex items-center gap-1.5 rounded-lg border border-blue/20 bg-card px-2.5 py-1 text-xs font-medium text-ink shadow-2xs transition-all hover:border-blue/40 hover:bg-blue-wash hover:text-blue-ink active:scale-98"
            title="Jump to diagram visual analysis in document"
          >
            <ImageIcon className="size-3.5 text-blue-ink" />
            <span>
              {file.embedded_images_described || file.image_analysis_completed_at
                ? `${file.embedded_image_count} Visuals Mapped`
                : `${file.embedded_image_count} Diagrams`}
            </span>
            <span className="text-[10px] text-muted transition-transform group-hover:translate-y-0.5">
              ↓
            </span>
          </button>
        ) : (
          <div className="flex items-center gap-1.5 rounded-lg border border-line bg-card/60 px-2.5 py-1 text-xs font-medium text-muted">
            <FileText className="size-3.5" />
            <span>Pure Text Flow</span>
          </div>
        )}
      </div>

      {/* Center: Output Mode Switcher */}
      {onSelectMode && mode && (
        <div className="flex items-center rounded-lg border border-line bg-card p-0.5 shadow-2xs">
          {(['full_text', 'summarize', 'explain'] as const).map((m) => {
            const isActive = mode === m;
            const label =
              m === 'full_text'
                ? 'Full text'
                : m === 'summarize'
                ? 'Summary'
                : 'Explain';
            return (
              <button
                key={m}
                type="button"
                onClick={() => onSelectMode(m)}
                className={cn(
                  'rounded-md px-2.5 py-1 text-xs transition-all duration-150',
                  isActive
                    ? 'bg-blue text-white font-semibold shadow-xs'
                    : 'text-muted font-medium hover:text-ink hover:bg-paper-alt',
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
      )}

      {/* Right: Audio Narration & Duo Podcast Quick Trigger */}
      {onListenClick && (
        <button
          type="button"
          onClick={onListenClick}
          className={cn(
            'group flex items-center gap-2 rounded-lg px-3 py-1 text-xs font-semibold shadow-2xs transition-all duration-150 active:scale-98',
            hasAudioForMode
              ? 'border border-mint/30 bg-mint-wash text-mint-ink hover:border-mint/50 hover:bg-mint-wash/80'
              : 'border border-blue/30 bg-blue-wash text-blue-ink hover:border-blue/50 hover:bg-blue-wash/80',
          )}
          title={
            hasAudioForMode
              ? 'Listen to narration or 2-host study podcast'
              : 'Generate on-device Kokoro narration or duo study podcast'
          }
        >
          <Headphones
            className={cn(
              'size-3.5',
              hasAudioForMode ? 'text-mint-ink' : 'text-blue-ink',
            )}
          />
          <span>{hasAudioForMode ? 'Listen / Podcast' : 'Audio & Podcast'}</span>
          {hasAudioForMode ? (
            <span className="rounded-full bg-mint/20 px-1 py-0.2 text-[9px] font-bold text-mint-ink">
              Ready
            </span>
          ) : (
            <Sparkles className="size-3 text-sunny-ink" />
          )}
        </button>
      )}
    </div>
  );
}
