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

import { useEffect, useState } from 'react';
import {
  Check,
  FileText,
  Headphones,
  ImageIcon,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';

import { cn } from '@/lib/utils/cn';
import { parseExtractedText } from '@/lib/utils/parseExtractedText';
import {
  formatElapsed,
  formatRemainingEta,
  getCompletionLabel,
} from '@/lib/utils/pipelineLabels';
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
  mode?: OutputMode;
  onJumpToImages?: () => void;
  onCancel?: () => void;
  isCancelling?: boolean;
  jobProgress?: JobProgress | null;
  hasAudio?: boolean;
  isAudioStale?: boolean;
  liveReadyChunks?: number;
  onListenLive?: () => void;
}

const STATUS_LABEL: Partial<Record<ProcessingStatus, string>> = {
  EXTRACTING: 'Reading document & extracting layout',
  PENDING_OCR: 'Optical Character Recognition in progress',
  SUMMARIZING: 'Synthesizing document understanding',
  GENERATING_AUDIO: 'Generating neural audio narration',
};

export function PipelineStepper({
  file,
  tier,
  mode,
  onJumpToImages,
  onCancel,
  isCancelling = false,
  jobProgress,
  hasAudio = false,
  isAudioStale = false,
  liveReadyChunks = 0,
  onListenLive,
}: PipelineStepperProps) {
  const [lastFinished, setLastFinished] = useState<{
    fileId: number;
    stage: string | null;
    elapsed: number;
  } | null>(null);

  useEffect(() => {
    if (
      !(
        jobProgress?.done &&
        typeof jobProgress.elapsed_seconds === 'number' &&
        jobProgress.elapsed_seconds >= 0
      )
    ) {
      return;
    }
    let cancelled = false;
    const finished = {
      fileId: file.id,
      stage: jobProgress.stage,
      elapsed: jobProgress.elapsed_seconds,
    };
    Promise.resolve().then(() => {
      if (!cancelled) setLastFinished(finished);
    });
    return () => {
      cancelled = true;
    };
  }, [file.id, jobProgress?.done, jobProgress?.elapsed_seconds, jobProgress?.stage]);

  const activeFinished =
    jobProgress?.done &&
    typeof jobProgress.elapsed_seconds === 'number' &&
    jobProgress.elapsed_seconds >= 0
      ? { stage: jobProgress.stage, elapsed: jobProgress.elapsed_seconds }
      : lastFinished && lastFinished.fileId === file.id
      ? { stage: lastFinished.stage, elapsed: lastFinished.elapsed }
      : null;

  const isRunning =
    file.status === 'EXTRACTING' ||
    file.status === 'PENDING_OCR' ||
    file.status === 'SUMMARIZING' ||
    file.status === 'GENERATING_AUDIO' ||
    (jobProgress !== null && jobProgress !== undefined && !jobProgress.done);

  const serverElapsed = jobProgress?.elapsed_seconds ?? 0;
  const [extraSeconds, setExtraSeconds] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) setExtraSeconds(0);
    });
    if (!isRunning) {
      return () => {
        cancelled = true;
      };
    }
    const id = window.setInterval(() => {
      setExtraSeconds((s) => s + 1);
    }, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [isRunning, serverElapsed, file.id]);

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
      modelTitle = 'Local Neural AI Engine';
      const isExplainStage =
        jobProgress?.stage?.toLowerCase().includes('explain') ?? mode === 'explain';
      modelSub = isExplainStage
        ? 'Generating conceptual explanations & walkthrough'
        : 'Synthesizing structured exam notes & study highlights';
      engineIcon = <Zap className="size-4 text-sunny-ink animate-pulse" />;
    } else if (file.status === 'EXTRACTING' || file.status === 'PENDING_OCR') {
      modelTitle = 'Document Layout & OCR Engine';
      modelSub = 'Reconstructing headings, tables & typographical layout';
      engineIcon = <FileText className="size-4 text-blue-ink animate-pulse" />;
    }

    const isQueued = Boolean(jobProgress?.queued);
    const isDeterminate = Boolean(
      !isQueued && jobProgress && jobProgress.determinate && jobProgress.total > 0,
    );
    const percent = isDeterminate
      ? Math.min(
          100,
          Math.max(0, Math.round((jobProgress!.current / jobProgress!.total) * 100)),
        )
      : null;
    const stageLower = (jobProgress?.stage ?? '').toLowerCase();
    const unitLabel =
      stageLower.includes('page') || stageLower.includes('ocr') || stageLower.includes('reading')
        ? 'page'
        : stageLower.includes('image') || stageLower.includes('vision')
          ? 'image'
          : stageLower.includes('combin')
            ? 'step'
            : stageLower.includes('summar') ||
                stageLower.includes('explain') ||
                stageLower.includes('refin')
              ? 'chunk'
              : 'segment';
    const hasInlineCount = /\(\s*[^)]*\bof\s+\d+\s*\)$/i.test(jobProgress?.stage ?? '');
    const progressDetail =
      isDeterminate && jobProgress && !hasInlineCount
        ? ` (${unitLabel} ${Math.min(jobProgress.current + 1, jobProgress.total)} of ${jobProgress.total})`
        : '';
    const liveElapsed = serverElapsed + extraSeconds;
    const liveEtaLabel =
      !isQueued &&
      typeof jobProgress?.eta_seconds === 'number' &&
      jobProgress.eta_seconds > 0
        ? formatRemainingEta(Math.max(1, jobProgress.eta_seconds - extraSeconds))
        : null;
    const stageLabel = isQueued
      ? (jobProgress?.stage ??
          (jobProgress?.waiting_for
            ? `Queued — waiting for ${jobProgress.waiting_for}`
            : 'Queued — waiting for active AI job'))
      : (jobProgress?.stage ?? STATUS_LABEL[file.status] ?? modelSub) + progressDetail;
    const barWidthPercent = percent !== null ? Math.max(percent, isDeterminate && percent === 0 ? 4 : 0) : null;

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
                {isQueued && (
                  <span className="rounded-full border border-sunny/45 bg-sunny-wash px-1.5 py-0.2 text-[9px] font-semibold text-amber-ink">
                    Queued{jobProgress?.queue_position ? ` #${jobProgress.queue_position}` : ''}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-muted">{stageLabel}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {file.status === 'GENERATING_AUDIO' && liveReadyChunks > 0 && onListenLive && (
              <button
                type="button"
                onClick={onListenLive}
                className="inline-flex items-center gap-1 rounded-md border border-blue/40 bg-blue text-white px-2.5 py-0.5 text-[11px] font-semibold shadow-2xs transition-colors hover:brightness-110 cursor-pointer"
              >
                <Headphones className="size-3" aria-hidden="true" />
                <span>Listen now</span>
              </button>
            )}
            {liveEtaLabel && (
              <span className="font-mono text-[11px] font-medium text-muted">
                {liveEtaLabel}
              </span>
            )}
            {percent !== null && (
              <span className="font-mono text-xs font-bold text-blue-ink">
                {percent}%
              </span>
            )}
            <div className="flex items-center gap-1.5 rounded-md border border-line bg-card/90 px-2 py-0.5 text-[11px] font-mono font-medium text-ink shadow-2xs">
              <span className="size-1.5 rounded-full bg-mint animate-ping" />
              <span>{formatElapsed(liveElapsed)}</span>
            </div>
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                disabled={isCancelling}
                aria-label="Cancel active task"
                className={cn(
                  'inline-flex items-center gap-1 rounded-md border border-line bg-card/90 px-2 py-0.5 text-[11px] font-semibold text-muted shadow-2xs transition-colors',
                  'hover:border-coral/50 hover:text-coral-ink disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer',
                )}
              >
                <X className="size-3" aria-hidden="true" />
                <span>{isCancelling ? 'Stopping…' : 'Cancel'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Progress track */}
        <div className="relative h-2 w-full overflow-hidden rounded-full border border-line/60 bg-paper/80">
          {isDeterminate ? (
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue to-mint transition-all duration-300"
              style={{ width: `${barWidthPercent}%` }}
            />
          ) : (
            <div className="h-full w-2/5 rounded-full bg-gradient-to-r from-blue to-mint animate-[shimmer_1.8s_infinite] shadow-xs" />
          )}
        </div>
      </div>
    );
  }

  // --------------------------------------------------------------------------
  // STATE 2: READY / STUDY MODE (ACTIVE INTELLIGENCE STRIP)
  // --------------------------------------------------------------------------
  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 py-1">
      {/* Generated Capability Indicators */}
      <div className="flex flex-wrap items-center gap-2">
        {/* 1. Visuals / Diagrams Analysis State (only if file has images) */}
        {file.embedded_image_count > 0 && (
          <button
            type="button"
            onClick={onJumpToImages}
            className={cn(
              'group flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium shadow-2xs transition-all active:scale-98',
              file.embedded_images_described || file.image_analysis_completed_at
                ? 'border-blue/20 bg-card text-ink hover:border-blue/40 hover:bg-blue-wash hover:text-blue-ink'
                : 'border-sunny/30 bg-sunny-wash/50 text-sunny-ink hover:bg-sunny-wash',
            )}
            title="Jump to diagram visual analysis in document"
          >
            <ImageIcon className="size-3.5 text-blue-ink" />
            <span>
              {(() => {
                if (!(file.embedded_images_described || file.image_analysis_completed_at)) {
                  return `${file.embedded_image_count} Visuals Pending`;
                }
                const analyzedCount = parseExtractedText(file.extracted_text).images.length;
                if (analyzedCount > 0 && analyzedCount < file.embedded_image_count) {
                  return `${analyzedCount} of ${file.embedded_image_count} Visuals Mapped`;
                }
                return `${file.embedded_image_count} Visuals Mapped`;
              })()}
            </span>
            <span className="text-[10px] text-muted transition-transform group-hover:translate-y-0.5">
              ↓
            </span>
          </button>
        )}

        {/* 2. Summary State - Only shown when summary is actually generated */}
        {Boolean(file.summary) && (
          <div className="flex items-center gap-1.5 rounded-lg border border-mint/30 bg-card px-2.5 py-1 text-xs font-medium text-ink shadow-2xs">
            <Check className="size-3 text-mint stroke-[2.5]" />
            <span>Summary Ready</span>
          </div>
        )}

        {/* 3. Explanation State - Only shown when explanation is actually generated */}
        {Boolean(file.explanation) && (
          <div className="flex items-center gap-1.5 rounded-lg border border-mint/30 bg-card px-2.5 py-1 text-xs font-medium text-ink shadow-2xs">
            <Sparkles className="size-3 text-sunny stroke-[2.5]" />
            <span>Explanation Ready</span>
          </div>
        )}

        {/* 4. Audio Narration State - Contextual to active tab & staleness */}
        {(() => {
          const canHaveContextualAudio =
            mode === 'full_text' ||
            (mode === 'summarize' && Boolean(file.summary)) ||
            (mode === 'explain' && Boolean(file.explanation));
          if (!canHaveContextualAudio) return null;

          if (hasAudio && isAudioStale) {
            return (
              <div
                className="flex items-center gap-1.5 rounded-lg border border-sunny/45 bg-sunny-wash px-2.5 py-1 text-xs font-semibold text-amber-ink shadow-2xs"
                title="Text changed after audio was generated"
              >
                <Headphones className="size-3.5 text-amber-ink stroke-[2.5]" />
                <span>Audio Outdated</span>
              </div>
            );
          }

          if (hasAudio) {
            return (
              <div className="flex items-center gap-1.5 rounded-lg border border-mint/30 bg-mint-wash px-2.5 py-1 text-xs font-semibold text-mint-ink shadow-2xs">
                <Headphones className="size-3.5 text-mint-ink stroke-[2.5]" />
                <span>Audio Ready</span>
              </div>
            );
          }

          if (mode === 'summarize' || mode === 'explain') {
            return (
              <div className="flex items-center gap-1.5 rounded-lg border border-line bg-card/60 px-2 py-1 text-xs font-medium text-muted opacity-70">
                <Headphones className="size-3.5 text-muted/60" />
                <span>Audio Not Generated</span>
              </div>
            );
          }

          return null;
        })()}
      </div>

      {/* Dynamic Completion Duration Badge pinned to far right */}
      {activeFinished && activeFinished.elapsed >= 0 && (
        <div className="ml-auto flex items-center gap-1.5 rounded-lg border border-mint/30 bg-card px-2.5 py-1 text-xs font-mono font-medium text-ink shadow-2xs animate-in fade-in duration-300">
          <span className="size-1.5 rounded-full bg-mint" />
          <span>{getCompletionLabel(activeFinished.stage, activeFinished.elapsed)}</span>
        </div>
      )}
    </div>
  );
}
