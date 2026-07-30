'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Copy, Download, Headphones } from 'lucide-react';
import { use, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { Companion } from '@/components/companion/Companion';
import { ExtractedTextView } from '@/components/files/ExtractedTextView';
import { MarkdownView } from '@/components/files/MarkdownView';
import { RefinementPanel } from '@/components/files/RefinementPanel';
import { ImageAnalysisCard } from '@/components/files/ImageAnalysisCard';
import { PipelineStepper } from '@/components/files/PipelineStepper';
import {
  ProvenanceBadge,
  StaleWarning,
} from '@/components/files/ProvenanceBadge';
import { StatusChip } from '@/components/files/StatusChip';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';
import { ApiError } from '@/lib/api/client';
import { audioApi, filesApi } from '@/lib/api/endpoints';
import {
  queryKeys,
  useFileDetail,
  useOptimisticJob,
  useTierValue,
} from '@/lib/hooks/queries';
import { useAudioStore } from '@/lib/stores/audio';
import { usePrefs } from '@/lib/stores/prefs';
import { cn } from '@/lib/utils/cn';
import {
  formatFileType,
  formatImageCount,
  formatPageCount,
} from '@/lib/utils/format';
import {
  canEnrichWithImages,
  canExplain,
  isEmptyResult,
  isExplanationStale,
  isImagePassRunning,
  isSummaryStale,
  type FileDetail,
  type OutputMode,
  isRefinableMode,
  isTextJobRunning,
} from '@/types/api';

const IMAGES_SECTION_ID = 'images-in-document';

const MODES: { mode: OutputMode; label: string }[] = [
  { mode: 'full_text', label: 'Full text' },
  { mode: 'summarize', label: 'Summarize' },
  { mode: 'explain', label: 'Explain' },
];

export default function FileDetailPage({
  params,
}: {
  // Next 16: params is a Promise and must be unwrapped.
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const fileId = Number(id);
  const queryClient = useQueryClient();
  const tier = useTierValue();
  const audio = useAudioStore();

  const { data: file, isPending, error } = useFileDetail(fileId);
  const { defaultMode, autoAnalyzeImages } = usePrefs();
  // Open on the user's preferred mode — but never on a mode this tier can't do.
  const [mode, setMode] = useState<OutputMode>(
    defaultMode === 'explain' && !canExplain(tier) ? 'full_text' : defaultMode,
  );
  const [busyMode, setBusyMode] = useState<OutputMode | null>(null);

  const imagePassRunning = file ? isImagePassRunning(file) : false;
  const job = useOptimisticJob(imagePassRunning);

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.file(fileId) });

  const handleAnalyze = async () => {
    if (!file) return;
    job.start();
    try {
      await filesApi.process(fileId);
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) {
        // Tier C rejects the embedded pass by design. Surface it as the
        // state-5 explanation, never as a raw error toast.
        toast.error(err.message);
      } else if (err instanceof ApiError && err.status === 409) {
        toast.message('Something’s already running on this file. It’ll be ready in a moment.');
      } else {
        toast.error('Couldn’t start image analysis. Try again.');
      }
    }
  };

  // Auto-analyze escape hatch (§8.4): when the user has opted in, run the
  // OPTIONAL embedded-image pass once the file is extracted and we know it has
  // undescribed images on a tier that can describe them. Fires once per file —
  // this is a side-effect to the backend, which is exactly what effects are for
  // (it starts a job; it doesn't set component state from a prop).
  const autoFired = useRef(false);
  useEffect(() => {
    if (!file || !autoAnalyzeImages || autoFired.current) return;
    if (canEnrichWithImages(file, tier) && !job.isRunning) {
      autoFired.current = true;
      void handleAnalyze();
    }
    // handleAnalyze is stable enough for this one-shot guard; deps kept minimal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, tier, autoAnalyzeImages]);

  const handleGenerate = async (target: OutputMode) => {
    if (target === 'full_text') return;
    setBusyMode(target);
    try {
      if (target === 'summarize') await filesApi.summarize(fileId);
      else await filesApi.explain(fileId);
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        toast.message('Something’s already running on this file. It’ll be ready in a moment.');
      } else {
        toast.error(err instanceof ApiError ? err.message : 'That didn’t work. Try again.');
      }
    } finally {
      setBusyMode(null);
    }
  };

  const handleListen = async () => {
    if (!file) return;
    setBusyMode(mode);
    try {
      await audioApi.generate(fileId, mode);
      await refresh();
      const info = await audioApi.info(fileId);
      if (info.available) {
        await audio.load({
          fileId,
          filename: file.original_filename,
          mode,
          durationSeconds: info.duration_seconds,
        });
      }
    } catch (err) {
      toast.error(
        err instanceof ApiError ? err.message : 'Couldn’t make the audio. Try again.',
      );
    } finally {
      setBusyMode(null);
    }
  };

  if (isPending) return <DetailSkeleton />;

  if (error || !file) {
    return (
      <ErrorState
        title="We couldn’t find that document"
        description="It may have been deleted, or it belongs to another account."
        action={
          <Button variant="secondary" onClick={() => history.back()}>
            Go back
          </Button>
        }
      />
    );
  }

  const meta = [
    formatFileType(file.file_type),
    formatPageCount(file.page_count),
    formatImageCount(file.embedded_image_count),
    tier && tier !== 'BELOW_MIN' ? `Tier ${tier}` : null,
  ].filter(Boolean);

  const content = contentFor(file, mode);
  const stale =
    (mode === 'summarize' && isSummaryStale(file)) ||
    (mode === 'explain' && isExplanationStale(file));

  return (
    <div className="mx-auto w-full max-w-app px-4 py-8 sm:px-6 sm:py-10">
      <header>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-h1 font-bold text-ink">
              {file.original_filename}
            </h2>
            <p className="mt-1 text-caption text-muted">{meta.join(' · ')}</p>
          </div>
          <StatusChip status={file.status} />
        </div>

        <div className="mt-6">
          <PipelineStepper file={file} tier={tier} />
        </div>
      </header>

      <div className="mt-7">
        <ImageAnalysisCard
          file={file}
          tier={tier}
          isRunning={job.isRunning}
          onAnalyze={handleAnalyze}
          onJumpToImages={() =>
            document
              .getElementById(IMAGES_SECTION_ID)
              ?.scrollIntoView({ behavior: 'smooth' })
          }
        />
      </div>

      {file.status === 'FAILED' && file.embedded_image_count === 0 ? (
        <ErrorState
          className="mt-8"
          title="We couldn’t process this file"
          description={file.error_message ?? undefined}
          action={<Button onClick={handleAnalyze}>Try again</Button>}
        />
      ) : isEmptyResult(file) ? (
        // extraction_method === 'NONE': the sentinel is a STATUS, not content.
        // Rendering it as body would show the user a message as though their
        // own file had said it.
        <EmptyState
          className="mt-8"
          title="No readable text"
          description={file.extracted_text ?? undefined}
        />
      ) : (
        <>
          <div className="mt-8 flex flex-wrap items-center gap-2">
            {MODES.map(({ mode: m, label }) => {
              const disabled = m === 'explain' && !canExplain(tier);
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => !disabled && setMode(m)}
                  disabled={disabled}
                  // Disabled, never hidden: a hidden feature is undiscoverable;
                  // a disabled one with a reason teaches the tier system.
                  title={disabled ? 'Explain needs Tier A or B' : undefined}
                  aria-pressed={mode === m}
                  className={cn(
                    'rounded-full px-4 py-2 text-label font-semibold transition-colors duration-[140ms]',
                    mode === m
                      ? 'bg-blue text-white'
                      : 'bg-paper-alt text-muted hover:text-ink',
                    disabled && 'cursor-not-allowed opacity-60',
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="mt-4 space-y-3">
            <ProvenanceBadge file={file} tier={tier} onAnalyze={handleAnalyze} />
            {stale && (
              <StaleWarning
                kind={mode === 'summarize' ? 'summary' : 'explanation'}
                regenerating={busyMode === mode}
                onRegenerate={() => handleGenerate(mode)}
              />
            )}
          </div>

          <Card className="mt-5 p-5 sm:p-7">
            {content === null ? (
              <div className="py-8 text-center">
                <Companion mood="idle" size="sm" className="mx-auto" />
                <p className="mt-3 text-body text-muted">
                  {mode === 'summarize'
                    ? 'No summary yet.'
                    : 'No plain-language explanation yet.'}
                </p>
                <Button
                  className="mt-4"
                  loading={busyMode === mode}
                  onClick={() => handleGenerate(mode)}
                >
                  {mode === 'summarize' ? 'Summarize this' : 'Explain this'}
                </Button>
              </div>
            ) : mode === 'full_text' ? (
              <ExtractedTextView
                text={file.extracted_text}
                embeddedImageCount={file.embedded_image_count}
                imagesSectionId={IMAGES_SECTION_ID}
              />
            ) : (
              // Summarize/Explain are generated as Markdown so they can carry
              // headings and bullets; render that structure rather than showing
              // the raw `##` and `**` to the user.
              <MarkdownView>{content}</MarkdownView>
            )}
          </Card>

          {content !== null && (
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                variant="secondary"
                leadingIcon={<Headphones className="size-4" aria-hidden="true" />}
                loading={busyMode === mode}
                onClick={handleListen}
              >
                Listen to this
              </Button>
              <Button
                variant="ghost"
                leadingIcon={<Copy className="size-4" aria-hidden="true" />}
                onClick={() => {
                  void navigator.clipboard.writeText(content);
                  toast.success('Copied.');
                }}
              >
                Copy
              </Button>
              <Button
                variant="ghost"
                leadingIcon={<Download className="size-4" aria-hidden="true" />}
                onClick={() => downloadText(file.original_filename, mode, content)}
              >
                Download text
              </Button>
            </div>
          )}

          {/* Refinement only applies to the two generated outputs — the raw
              extracted text has nothing to revise. */}
          {content !== null && isRefinableMode(mode) && (
            <RefinementPanel
              fileId={fileId}
              mode={mode}
              busy={busyMode !== null || isTextJobRunning(file)}
            />
          )}
        </>
      )}
    </div>
  );
}

function contentFor(file: FileDetail, mode: OutputMode): string | null {
  if (mode === 'full_text') return file.extracted_text;
  if (mode === 'summarize') return file.summary;
  return file.explanation;
}

function downloadText(filename: string, mode: OutputMode, content: string) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${filename.replace(/\.[^.]+$/, '')} — ${mode}.txt`;
  anchor.click();
  URL.revokeObjectURL(url);
}

/** Shapes match the loaded layout, so nothing shifts when data lands (§14). */
function DetailSkeleton() {
  return (
    <div className="mx-auto w-full max-w-app px-4 py-8 sm:px-6 sm:py-10">
      <Skeleton className="h-8 w-2/3" />
      <Skeleton className="mt-2 h-4 w-40" />
      <Skeleton className="mt-6 h-10 w-full" />
      <Skeleton className="mt-7 h-28 w-full rounded-lg" />
      <Skeleton className="mt-8 h-9 w-64 rounded-full" />
      <Skeleton className="mt-5 h-80 w-full rounded-lg" />
    </div>
  );
}
