'use client';

/**
 * The component that carries the mixed-content contract (brief §8.3).
 *
 * Seven states, derived from `(category, embedded_image_count,
 * embedded_images_described, status, tier)` — never from tier alone.
 *
 * For documents with embedded visuals (`optional-available`), fetches lightweight
 * thumbnail metadata and decorative/duplicate hints so users can preview and pick
 * only relevant diagrams before running Vision LLM / OCR analysis.
 */

import {
  Check,
  ChevronDown,
  ChevronUp,
  Images,
  Maximize2,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';

import { Companion } from '@/components/companion/Companion';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { ProgressBar } from '@/components/ui/States';
import { filesApi } from '@/lib/api/endpoints';
import { useMediaToken } from '@/lib/api/mediaToken';
import { useEmbeddedImages } from '@/lib/hooks/queries';
import { cn } from '@/lib/utils/cn';
import { formatBytes } from '@/lib/utils/format';
import { parseExtractedText } from '@/lib/utils/parseExtractedText';
import {
  canEnrichWithImages,
  hasLlm,
  imagesUnavailableOnTier,
  includesImageContent,
  needsImageAnalysis,
  type EmbeddedImageInfo,
  type FileDetail,
  type JobProgress,
  type Tier,
} from '@/types/api';

type CardState =
  | 'none'
  | 'optional-available'
  | 'required-pending'
  | 'running'
  | 'done'
  | 'unavailable-tier-c'
  | 'failed';

function resolveState(
  file: FileDetail,
  tier: Tier | null,
  isRunning: boolean,
  reanalyzeOpen = false,
): CardState {
  if (isRunning) return 'running';
  if (file.status === 'FAILED' && file.embedded_image_count > 0) return 'failed';
  if (needsImageAnalysis(file)) return 'required-pending';
  if (
    reanalyzeOpen &&
    file.category === 'DOCUMENT' &&
    includesImageContent(file) &&
    hasLlm(tier)
  ) {
    return 'optional-available';
  }
  if (canEnrichWithImages(file, tier)) return 'optional-available';
  if (imagesUnavailableOnTier(file, tier)) return 'unavailable-tier-c';
  if (includesImageContent(file)) return 'done';
  return 'none';
}

export function ImageAnalysisCard({
  file,
  tier,
  isRunning,
  jobProgress,
  onAnalyze,
  onSkip,
  skipped = false,
  reanalyzeOpen = false,
  onCancelReanalyze,
  pickerOpen: pickerOpenProp,
  onPickerOpenChange,
  pickerSession = 0,
}: {
  file: FileDetail;
  tier: Tier | null;
  isRunning: boolean;
  jobProgress?: JobProgress | null;
  onAnalyze: (selectedImages?: number[], reanalyze?: boolean) => void;
  /** Dismiss the optional prompt. Only that prompt can be dismissed. */
  onSkip?: () => void;
  skipped?: boolean;
  /** Re-open selection after an earlier image pass so users can add/drop visuals. */
  reanalyzeOpen?: boolean;
  onCancelReanalyze?: () => void;
  pickerOpen?: boolean;
  onPickerOpenChange?: (open: boolean) => void;
  /** Bumped each time the user opens the picker from the provenance link. */
  pickerSession?: number;
  /** Scroll to the descriptions. Only meaningful once they exist. */
  onJumpToImages?: () => void;
}) {
  const mediaToken = useMediaToken();
  const state = resolveState(file, tier, isRunning, reanalyzeOpen);
  const isReanalyzing = includesImageContent(file);
  const canPickImages =
    state === 'optional-available' &&
    (!skipped || isReanalyzing) &&
    file.embedded_image_count > 0;

  const { data: embeddedData, isPending: loadingPreviews } = useEmbeddedImages(
    file.id,
    canPickImages,
  );

  const [internalPickerOpen, setInternalPickerOpen] = useState(false);
  const pickerOpen = pickerOpenProp ?? internalPickerOpen;
  const setPickerOpen = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(pickerOpen) : next;
    onPickerOpenChange?.(resolved);
    if (pickerOpenProp === undefined) {
      setInternalPickerOpen(resolved);
    }
  };

  const [customSelectionState, setCustomSelectionState] = useState<{
    session: number;
    indices: Set<number>;
  } | null>(null);
  const customSelection =
    customSelectionState && customSelectionState.session === pickerSession
      ? customSelectionState.indices
      : null;
  const setCustomSelection = (indices: Set<number>) =>
    setCustomSelectionState({ session: pickerSession, indices });

  const [previewImage, setPreviewImage] = useState<EmbeddedImageInfo | null>(null);
  const [requestedCount, setRequestedCount] = useState<number | null>(null);

  const currentlyAnalyzedSet = useMemo(
    () =>
      new Set(parseExtractedText(file.extracted_text).images.map((im) => im.index)),
    [file.extracted_text],
  );

  const activeSelection = useMemo(() => {
    if (customSelection !== null) return customSelection;
    const imgs = embeddedData?.images ?? [];
    if (isReanalyzing && currentlyAnalyzedSet.size > 0) {
      const matched = imgs
        .filter((im) => currentlyAnalyzedSet.has(im.index))
        .map((im) => im.index);
      if (matched.length > 0) {
        return new Set(matched);
      }
    }
    return new Set(
      imgs.filter((im) => im.default_selected).map((im) => im.index),
    );
  }, [customSelection, embeddedData, isReanalyzing, currentlyAnalyzedSet]);

  // §8.3 state 7: a document with no images renders NOTHING. No empty ceremony.
  if (state === 'none') return null;

  const shell = (extra: string) =>
    cn('rounded-lg border-[1.5px] p-5 sm:p-6', extra);

  if (state === 'required-pending') {
    return (
      <div className={shell('border-blue/25 bg-blue-wash')}>
        <Row mood="reading">
          <h3 className="font-display text-h3 font-bold text-ink">
            This file is an image
          </h3>
          <p className="mt-1 text-body text-muted">
            VoxMind needs to read the text in it before anything else can happen.
          </p>
          {/* Auto-triggered on upload, so this is the retry affordance for
              anyone who lands here after a failure or a refresh. */}
          <Button className="mt-4" onClick={() => onAnalyze()}>
            Read the text
          </Button>
        </Row>
      </div>
    );
  }

  if (state === 'running') {
    const isOcr = file.category !== 'DOCUMENT';
    const hasDeterminate = Boolean(
      jobProgress && !jobProgress.done && jobProgress.determinate && jobProgress.total > 1,
    );
    const pct =
      hasDeterminate && jobProgress
        ? Math.min(100, Math.round((jobProgress.current / jobProgress.total) * 100))
        : undefined;
    const targetCount = requestedCount ?? file.embedded_image_count;
    return (
      <div
        id="image-analysis-section"
        className={shell('border-sunny/45 bg-sunny-wash')}
      >
        <Row mood="thinking">
          <h3 className="font-display text-h3 font-bold text-ink">
            {isOcr ? 'Reading the text…' : 'Looking at the images…'}
          </h3>
          <p className="mt-1 text-body text-muted">
            {isOcr
              ? 'This can take a moment on a scanned document.'
              : hasDeterminate && jobProgress
                ? `Describing image ${Math.min(jobProgress.current + 1, jobProgress.total)} of ${jobProgress.total} selected from this document.`
                : `Describing ${targetCount} image${targetCount === 1 ? '' : 's'} from this document.`}
          </p>
          <ProgressBar
            className="mt-4"
            value={pct}
            label={
              hasDeterminate && jobProgress
                ? `${jobProgress.current} of ${jobProgress.total} completed`
                : undefined
            }
          />
        </Row>
      </div>
    );
  }

  if (state === 'optional-available') {
    if (skipped && !isReanalyzing) return null;

    const images = embeddedData?.images ?? [];
    const total = images.length || file.embedded_image_count;
    const suggestedCount = embeddedData?.suggested_count ?? total;
    const filteredOutCount = Math.max(0, total - suggestedCount);
    const selectedCount = images.length > 0 ? activeSelection.size : total;
    const allSelected = images.length > 0 && selectedCount === total;

    const toggleIndex = (idx: number) => {
      const next = new Set(activeSelection);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      setCustomSelection(next);
    };

    const applySmartPick = () => {
      setCustomSelection(
        new Set(images.filter((im) => im.default_selected).map((im) => im.index)),
      );
    };

    const selectAll = () => {
      setCustomSelection(new Set(images.map((im) => im.index)));
    };

    const clearAll = () => {
      setCustomSelection(new Set());
    };

    const triggerAnalyze = () => {
      if (images.length === 0 || allSelected) {
        setRequestedCount(total);
        onAnalyze(undefined, isReanalyzing);
        return;
      }
      const ordered = [...activeSelection].sort((a, b) => a - b);
      setRequestedCount(ordered.length);
      onAnalyze(ordered, isReanalyzing);
    };

    const analyzeLabel =
      images.length === 0
        ? isReanalyzing
          ? 'Re-analyze images'
          : 'Analyze images'
        : selectedCount === total
          ? `${isReanalyzing ? 'Re-analyze' : 'Analyze'} all ${total} image${total === 1 ? '' : 's'}`
          : selectedCount === 0
            ? 'Select images to analyze'
            : `${isReanalyzing ? 'Re-analyze' : 'Analyze'} ${selectedCount} selected`;

    return (
      <div
        id="image-analysis-section"
        className={cn(
          shell('border-line bg-card'),
          'scroll-mt-[calc(4.5rem+var(--desktop-tb-h,0px))]',
        )}
      >
        <Row mood="idle">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="font-display text-h3 font-bold text-ink">
                {isReanalyzing
                  ? `Re-analyze images (${file.embedded_image_count} found)`
                  : `This document has ${file.embedded_image_count} image${file.embedded_image_count === 1 ? '' : 's'}`}
              </h3>
              <p className="mt-1 text-body text-muted">
                {isReanalyzing ? (
                  'Choose which images to include, then re-analyze to refresh your document text, summary, explanation, and audio.'
                ) : embeddedData && filteredOutCount > 0 ? (
                  <>
                    Smart filter pre-selected{' '}
                    <span className="font-semibold text-ink">
                      {suggestedCount} likely visual{suggestedCount === 1 ? '' : 's'}
                    </span>{' '}
                    and skipped {filteredOutCount} duplicate or small decorative graphic
                    {filteredOutCount === 1 ? '' : 's'}. Preview and choose which ones to
                    analyze.
                  </>
                ) : (
                  'Preview and choose which images to analyze and include in your summary, explanation, and audio.'
                )}
              </p>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button
              onClick={triggerAnalyze}
              disabled={images.length > 0 && selectedCount === 0}
            >
              {analyzeLabel}
            </Button>

            <Button
              variant="secondary"
              leadingIcon={<Images className="size-4" aria-hidden="true" />}
              trailingIcon={
                pickerOpen ? (
                  <ChevronUp className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                )
              }
              onClick={() => setPickerOpen((v) => !v)}
            >
              {pickerOpen ? 'Hide previews' : `Preview & choose (${total})`}
            </Button>

            {isReanalyzing ? (
              onCancelReanalyze && (
                <Button variant="ghost" onClick={onCancelReanalyze}>
                  Cancel
                </Button>
              )
            ) : (
              onSkip && (
                <Button variant="ghost" onClick={onSkip}>
                  Skip
                </Button>
              )
            )}
          </div>

          {images.length > 0 && selectedCount === 0 && (
            <p className="mt-2 text-caption text-muted">
              Select at least one image in the preview grid below
              {isReanalyzing ? '.' : (
                <>
                  , or click <span className="font-medium text-ink">Skip</span>.
                </>
              )}
            </p>
          )}

          {pickerOpen && (
            <div className="mt-5 rounded-xl border border-line bg-paper/70 p-3.5 sm:p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={applySmartPick}
                    disabled={loadingPreviews || images.length === 0}
                    className="inline-flex items-center gap-1 rounded-md border border-blue/30 bg-blue-wash/50 px-2.5 py-1 text-xs font-semibold text-blue-ink transition-colors hover:bg-blue-wash disabled:opacity-50"
                  >
                    <Sparkles className="size-3" aria-hidden="true" />
                    Smart pick ({suggestedCount})
                  </button>
                  <button
                    type="button"
                    onClick={selectAll}
                    disabled={loadingPreviews || images.length === 0}
                    className="rounded-md border border-line bg-card px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-blue/40 disabled:opacity-50"
                  >
                    Select all ({total})
                  </button>
                  <button
                    type="button"
                    onClick={clearAll}
                    disabled={loadingPreviews || images.length === 0}
                    className="rounded-md border border-line bg-card px-2.5 py-1 text-xs font-medium text-muted transition-colors hover:text-ink disabled:opacity-50"
                  >
                    Clear
                  </button>
                </div>
                <span className="text-xs font-medium text-muted">
                  {selectedCount} of {total} selected
                </span>
              </div>

              {loadingPreviews ? (
                <p className="py-6 text-center text-caption text-muted">
                  Loading extracted image previews…
                </p>
              ) : images.length === 0 ? (
                <p className="py-6 text-center text-caption text-muted">
                  No extracted image previews available on disk.
                </p>
              ) : (
                <div className="grid max-h-[420px] grid-cols-2 gap-3 overflow-y-auto pr-1 pt-0.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                  {images.map((img) => {
                    const checked = activeSelection.has(img.index);
                    return (
                      <div
                        key={img.index}
                        className={cn(
                          'group relative flex flex-col overflow-hidden rounded-lg border-[1.5px] bg-card transition-all',
                          checked
                            ? 'border-blue ring-2 ring-blue/20 shadow-xs'
                            : 'border-line opacity-80 hover:opacity-100 hover:border-blue/40',
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => toggleIndex(img.index)}
                          aria-pressed={checked}
                          aria-label={`${checked ? 'Deselect' : 'Select'} image ${img.index}${img.filter_reason ? ` (${img.filter_reason})` : ''}`}
                          className="flex flex-1 flex-col text-left focus-visible:outline-none"
                        >
                          <div className="relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden bg-paper-alt p-2">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={filesApi.embeddedImageUrl(file.id, img.name, mediaToken)}
                              alt={`Extracted image ${img.index}`}
                              loading="lazy"
                              className="max-h-full max-w-full rounded object-contain transition-transform group-hover:scale-[1.03]"
                            />
                            <span
                              className={cn(
                                'absolute left-2 top-2 flex size-5 items-center justify-center rounded border text-[11px] font-bold transition-colors',
                                checked
                                  ? 'border-blue bg-blue text-white'
                                  : 'border-line bg-card/90 text-transparent',
                              )}
                            >
                              <Check className="size-3.5 stroke-[2.5]" aria-hidden="true" />
                            </span>
                          </div>

                          <div className="flex flex-col gap-1 border-t border-line/70 px-2.5 py-2">
                            <div className="flex items-center justify-between gap-1 text-[11px]">
                              <span className="font-semibold text-ink">
                                Image #{img.index}
                              </span>
                              {img.width && img.height && (
                                <span className="font-mono text-[10px] text-muted">
                                  {img.width}×{img.height}
                                </span>
                              )}
                            </div>
                            {isReanalyzing && currentlyAnalyzedSet.has(img.index) && (
                              <span className="inline-flex w-fit rounded bg-mint-wash/75 px-1.5 py-0.5 text-[10px] font-medium text-mint-ink">
                                Analyzed
                              </span>
                            )}
                            {img.filter_reason && (
                              <span className="inline-flex w-fit rounded bg-amber-wash/70 px-1.5 py-0.5 text-[10px] font-medium text-amber-ink">
                                {img.filter_reason}
                              </span>
                            )}
                          </div>
                        </button>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPreviewImage(img);
                          }}
                          aria-label={`Inspect image ${img.index} full size`}
                          title="Inspect full size"
                          className="absolute right-2 top-2 flex size-6 items-center justify-center rounded-md border border-line bg-card/90 text-muted opacity-0 shadow-2xs transition-opacity hover:border-blue hover:text-blue-ink group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <Maximize2 className="size-3" aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </Row>

        <Modal
          open={previewImage !== null}
          onClose={() => setPreviewImage(null)}
          title={previewImage ? `Image #${previewImage.index}` : 'Image preview'}
          description={
            previewImage
              ? [
                  previewImage.width && previewImage.height
                    ? `${previewImage.width} × ${previewImage.height} px`
                    : null,
                  formatBytes(previewImage.size_bytes),
                  previewImage.filter_reason
                    ? `Flagged: ${previewImage.filter_reason}`
                    : 'Suggested diagram / visual',
                ]
                  .filter(Boolean)
                  .join(' · ')
              : undefined
          }
          footer={
            previewImage && (
              <>
                <Button variant="ghost" onClick={() => setPreviewImage(null)}>
                  Close
                </Button>
                <Button
                  variant={activeSelection.has(previewImage.index) ? 'secondary' : 'primary'}
                  onClick={() => {
                    toggleIndex(previewImage.index);
                    setPreviewImage(null);
                  }}
                >
                  {activeSelection.has(previewImage.index)
                    ? 'Exclude from analysis'
                    : 'Include in analysis'}
                </Button>
              </>
            )
          }
        >
          {previewImage && (
            <div className="flex max-h-[65vh] items-center justify-center overflow-auto rounded-lg border border-line bg-paper-alt p-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={filesApi.embeddedImageUrl(file.id, previewImage.name, mediaToken)}
                alt={`Full preview of extracted image ${previewImage.index}`}
                className="max-h-[58vh] w-auto max-w-full rounded object-contain"
              />
            </div>
          )}
        </Modal>
      </div>
    );
  }

  if (state === 'unavailable-tier-c') {
    return (
      <div className={shell('border-line bg-paper-alt')}>
        <Row mood="resting">
          <h3 className="font-display text-h3 font-bold text-ink">
            Image analysis isn&rsquo;t available on this tier
          </h3>
          <p className="mt-1 text-body text-muted">
            Your computer runs the lightweight setup, which doesn&rsquo;t include
            an image model. The document&rsquo;s text is fully available — only
            the pictures inside it can&rsquo;t be described.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {/* Rendered DISABLED, not removed: a hidden feature is
                undiscoverable, a disabled one with a reason teaches the tier
                system (Decision 9). The backend also returns 400 here. */}
            <Button disabled>Analyze images</Button>
            <Link
              href="/app/system"
              className="rounded-sm text-caption font-semibold text-blue-ink underline-offset-2 hover:underline"
            >
              Why? →
            </Link>
          </div>
        </Row>
      </div>
    );
  }

  if (state === 'failed') {
    return (
      <div className={shell('border-coral/30 bg-coral-wash')}>
        <Row mood="concerned">
          <h3 className="font-display text-h3 font-bold text-ink">
            Couldn&rsquo;t analyze the images
          </h3>
          {file.error_message && (
            <p className="mt-1 text-body text-muted">{file.error_message}</p>
          )}
          <Button
            className="mt-4"
            variant="secondary"
            leadingIcon={<RefreshCw className="size-4" aria-hidden="true" />}
            onClick={() => onAnalyze()}
          >
            Try again
          </Button>
        </Row>
      </div>
    );
  }

  // done: When analysis is completed, suppress the large redundant banner
  // so the reading area remains clean and uncluttered. The provenance chip
  // ("Includes image content") concisely surfaces image counts.
  return null;
}

/** Shared orb + content row, so every state lines up identically. */
function Row({
  mood,
  children,
}: {
  mood: 'idle' | 'thinking' | 'happy' | 'reading' | 'concerned' | 'resting';
  children: React.ReactNode;
}) {
  return (
    <div className="flex gap-4">
      <Companion mood={mood} size="sm" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
