'use client';

import {
  UnderstandingConfigPanel,
} from '@/components/files/UnderstandingConfigPanel';
import type { ExplainOptions, SummarizeOptions } from '@/lib/api/endpoints';

import { useQueryClient } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { BookOpen, Bot, Clock, Columns2, Copy, Download, Headphones, Layers, ListTree, Pencil, Play, RefreshCw, Sparkles, VolumeX } from 'lucide-react';
import { motion } from 'motion/react';
import { use, useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { Companion } from '@/components/companion/Companion';
import { Chip } from '@/components/ui/Card';

import { ExtractedTextView } from '@/components/files/ExtractedTextView';
import { DocumentChatDrawer } from '@/components/files/DocumentChatDrawer';
import { StudyPackModal } from '@/components/files/StudyPackModal';
import { PodcastModal } from '@/components/files/PodcastModal';
import { ListenChoiceModal } from '@/components/files/ListenChoiceModal';
import { OriginalDocumentViewer } from '@/components/files/OriginalDocumentViewer';
import { setPref } from '@/lib/stores/prefs';
import { JobProgressBar } from '@/components/files/JobProgressBar';
import { MarkdownView } from '@/components/files/MarkdownView';
import { MutableMarkdown } from '@/components/files/MutableMarkdown';
import { NarrationOptions } from '@/components/files/NarrationOptions';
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
import { Modal } from '@/components/ui/Modal';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';
import { ApiError } from '@/lib/api/client';
import { audioApi, exportApi, filesApi } from '@/lib/api/endpoints';
import {
  queryKeys,
  useAudioInfo,
  useFileDetail,
  useJobProgress,
  useOptimisticJob,
  useTierValue,
} from '@/lib/hooks/queries';
import { useGenerationStream } from '@/lib/hooks/useGenerationStream';
import { useAudioStore } from '@/lib/stores/audio';
import { useDocumentOutlineStore, type OutlineItem } from '@/lib/stores/documentOutline';
import { usePrefs } from '@/lib/stores/prefs';
import { useImageAnalysisSkipped } from '@/lib/stores/skippedImages';
import { useMutedLines } from '@/lib/hooks/useMutedLines';
import { cn } from '@/lib/utils/cn';
import {
  formatFileType,
  formatImageCount,
  formatPageCount,
} from '@/lib/utils/format';
import { parseExtractedText } from '@/lib/utils/parseExtractedText';
import {
  canEnrichWithImages,
  canExplain,
  isEmptyResult,
  isExplanationStale,
  isImagePassRunning,
  isSummaryStale,
  type FileDetail,
  type OutputMode,
  type ProcessingStatus,
  isRefinableMode,
  isTextJobRunning,
} from '@/types/api';

// Loaded only when someone actually edits. The editor carries ProseMirror and
// its table plugins, and most visits to a document never open it — putting that
// in the page bundle would make everyone pay for a feature few use on any one
// visit. `ssr: false` because it needs a real DOM to mount into.
const RichEditor = dynamic(
  () => import('@/components/files/RichEditor').then((m) => m.RichEditor),
  {
    ssr: false,
    loading: () => (
      <div className="rounded-lg border-[1.5px] border-line p-6 text-body text-muted">
        Opening the editor…
      </div>
    ),
  },
);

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
  const jobProgress = useJobProgress(fileId);
  const [imagesSkipped, skipImages] = useImageAnalysisSkipped(fileId);
  const mutedLines = useMutedLines(fileId);
  const { data: audioInfo } = useAudioInfo(fileId);
  const { defaultMode, autoAnalyzeImages } = usePrefs();
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [isStudyPackOpen, setIsStudyPackOpen] = useState(false);
  const [isPodcastOpen, setIsPodcastOpen] = useState(false);
  const [isListenChoiceOpen, setIsListenChoiceOpen] = useState(false);
  const [isSplitView, setIsSplitView] = useState(false);

  // Open on the user's preferred mode — but never on a mode this tier can't do.
  const [mode, setMode] = useState<OutputMode>(
    defaultMode === 'explain' && !canExplain(tier) ? 'full_text' : defaultMode,
  );
  const [busyMode, setBusyMode] = useState<OutputMode | null>(null);

  // Audio for the mode currently on screen — not "does this document have any
  // audio", which is what made all three modes look finished at once.
  const existingAudio = audioInfo?.by_mode?.[mode] ?? null;

  // Only while a text job is in flight — outside that there is nothing to
  // follow, and an open connection would sit idle.
  const textJobRunning = file ? isTextJobRunning(file) : false;
  const streamedText = useGenerationStream(fileId, textJobRunning);

  const imagePassRunning = file ? isImagePassRunning(file) : false;
  const job = useOptimisticJob(imagePassRunning);

  // Which mode a job just finished for. Scopes the "done in 1m 12s" line to the
  // mode it belongs to, so switching tabs does not briefly show the previous
  // operation's result against the new one.
  const [completedFor, setCompletedFor] = useState<OutputMode | null>(null);
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  // Typed but unsaved. Leaving the editor by any route used to discard it
  // without a word — closing the panel with the Edit button, or switching to
  // another mode, both simply threw the work away.
  const [unsavedEdits, setUnsavedEdits] = useState(false);
  // What to do once the reader has said the work can go.
  const [discardThen, setDiscardThen] = useState<(() => void) | null>(null);

  /** Run `leave`, unless it would silently cost the reader something. */
  const guardEditing = (leave: () => void) => {
    if (editing && unsavedEdits) {
      setDiscardThen(() => leave);
      return;
    }
    leave();
  };

  // The last way out of the editor, and the one nothing could catch: a link.
  //
  // `beforeunload` covers closing the tab, but it does not fire for navigation
  // inside the app — the router simply swaps the page and the editor unmounts
  // with whatever was typed in it. Every link in the shell leads somewhere:
  // the sidebar, the account menu, the tier badge.
  //
  // Caught while it is still a click, before the router sees it, so the same
  // question can be asked as everywhere else. Modified clicks and links to
  // another origin are left alone — those open elsewhere and cost nothing.
  useEffect(() => {
    if (!editing || !unsavedEdits) return;

    const intercept = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const anchor = (event.target as HTMLElement | null)?.closest?.('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target === '_blank' || anchor.hasAttribute('download')) return;

      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname) return;

      event.preventDefault();
      event.stopPropagation();
      setDiscardThen(() => () => router.push(`${url.pathname}${url.search}`));
    };

    document.addEventListener('click', intercept, true);
    return () => document.removeEventListener('click', intercept, true);
  }, [editing, unsavedEdits, router]);
  const previousStatus = useRef<ProcessingStatus | null>(null);

  // Reacting to the job ENDING, which the POST cannot report: it returns as
  // soon as the work is scheduled. Everything that should happen "when the
  // audio is ready" has to happen here instead.
  useEffect(() => {
    if (!file) return;
    const was = previousStatus.current;
    previousStatus.current = file.status;
    if (was === null || was === file.status) return;

    const finishedAudio = was === 'GENERATING_AUDIO';
    const finishedText = was === 'SUMMARIZING';
    if (!finishedAudio && !finishedText) return;

    setBusyMode(null);
    setCompletedFor(mode);

    if (!finishedAudio) return;
    void (async () => {
      // Now the file exists, so this answer is real — unlike asking straight
      // after the POST, which is what left the page with no player and a
      // button still offering to generate what it had just generated.
      const info = await audioApi.info(fileId, mode).catch(() => null);
      if (!info) return;
      queryClient.setQueryData(queryKeys.audioInfo(fileId), info);
      if (info.available) {
        await audio.load({
          fileId,
          filename: file.original_filename,
          mode,
          durationSeconds: info.duration_seconds,
        });
      }
    })();
    // `mode` is read, not depended on: this must fire on the status change
    // alone, or switching tabs would replay a completion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.status]);

  // The dock belongs to the mode whose audio it is playing. Leaving it up while
  // the user reads a different mode implies that mode has audio when it may
  // not, so a track from another mode (or file) is dismissed on switch.
  useEffect(() => {
    const track = audio.track;
    if (track && (track.fileId !== fileId || track.mode !== mode)) {
      audio.clear();
    }
  }, [mode, fileId, audio]);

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

  const handleGenerate = async (
    target: OutputMode,
    options?: SummarizeOptions | ExplainOptions,
  ) => {
    if (target === 'full_text') return;
    setBusyMode(target);
    try {
      if (target === 'summarize') {
        await filesApi.summarize(fileId, options as SummarizeOptions);
      } else {
        await filesApi.explain(fileId, options as ExplainOptions);
      }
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

  const handleSaveEdit = async (text: string) => {
    // Clearing the document and saving is a real thing to do by accident, and
    // the API rightly refuses it — but it refused in its own words ("String
    // should have at least 1 character"), which tells the reader nothing about
    // what they did. Answering here also keeps the editor open, so whatever
    // they deleted is still one undo away.
    if (!text.trim()) {
      toast.error('A document cannot be empty. Type something, or undo to bring the text back.');
      return;
    }

    setSavingEdit(true);
    try {
      const mutedBefore = mutedLines.muted.size;
      let payloadText = text;
      if (mode === 'full_text' && file?.extracted_text) {
        const parsedExisting = parseExtractedText(file.extracted_text);
        if (parsedExisting.parseOk && parsedExisting.images.length > 0) {
          const appendix = parsedExisting.images
            .map((img) => `[Embedded image ${img.index}: ${img.description}]`)
            .join('\n\n');
          payloadText = `${text.trim()}\n\n${appendix}`;
        }
      }
      await filesApi.editContent(fileId, mode, payloadText);
      await refresh();
      // The thread gained a turn (the edit is recorded as one), and any audio
      // for this mode now speaks text that no longer exists.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.refinement(fileId, mode),
      });
      setEditing(false);
      // Saved is the definition of nothing left to lose. Without this the flag
      // stayed true until the editor was opened again and reported itself
      // clean, which is a correction rather than a fact.
      setUnsavedEdits(false);

      // A mute is keyed on the line it was applied to, so editing that line
      // orphans it and the backend drops it. Saying so is the point: otherwise
      // the passage quietly starts being read aloud again with nothing to
      // explain why.
      const orphaned = mutedBefore - (await mutedLines.reload());
      toast.success(
        orphaned > 0
          ? `Saved. ${orphaned} muted passage${orphaned === 1 ? '' : 's'} changed, so ${orphaned === 1 ? 'it' : 'they'} will be read aloud again.`
          : existingAudio
            ? 'Saved. Regenerate the audio to hear your changes.'
            : 'Saved.',
      );
    } catch (err) {
      toast.error(
        err instanceof ApiError ? err.message : 'Couldn’t save your changes.',
      );
    } finally {
      setSavingEdit(false);
    }
  };

  /** Play audio this mode already has — no regeneration. */
  const handlePlay = async () => {
    if (!file || !existingAudio) return;
    await audio.load({
      fileId,
      filename: file.original_filename,
      mode,
      durationSeconds: existingAudio.duration_seconds,
    });
  };

  const handleListen = () => {
    if (!file) return;
    setIsListenChoiceOpen(true);
  };

  /** Rebuild this mode's audio, e.g. after changing voice. */
  const handleRegenerate = async () => {
    if (!file) return;
    setBusyMode(mode);
    try {
      // POST returns as soon as the job is SCHEDULED — generation happens in a
      // background task. Asking for the audio here would ask before it exists,
      // which is exactly what went wrong: `info.available` came back false, the
      // player never loaded, and the cached info stayed empty, so the button
      // still read "Listen" and a second press started a second generation.
      // The completion effect below picks it up when the job actually ends.
      await audioApi.generate(fileId, mode);
      await refresh();
    } catch (err) {
      setBusyMode(null);
      toast.error(
        err instanceof ApiError ? err.message : 'Couldn’t make the audio. Try again.',
      );
    }
  };

  const content = file ? contentFor(file, mode) : null;
  const docStats = computeDocStats(content, file?.page_count);

  const setDocumentOutline = useDocumentOutlineStore((s) => s.setDocumentOutline);
  const clearDocumentOutline = useDocumentOutlineStore((s) => s.clearDocumentOutline);
  const setActiveHeading = useDocumentOutlineStore((s) => s.setActiveHeading);

  const scrollToHeading = useCallback((headingText: string) => {
    setActiveHeading(headingText);
    const container = document.getElementById('document-reading-card') || document;
    const nodes = container.querySelectorAll('h1, h2, h3, h4, strong');
    const target = headingText.trim().toLowerCase();
    for (const node of Array.from(nodes)) {
      const text = (node.textContent || '').trim().toLowerCase();
      if (text.includes(target) || target.includes(text)) {
        node.scrollIntoView({ behavior: 'smooth', block: 'center' });
        node.classList.add('transition-colors', 'duration-500', 'bg-blue-wash/70', 'rounded');
        setTimeout(() => {
          node.classList.remove('bg-blue-wash/70');
        }, 1500);
        return;
      }
    }
  }, [setActiveHeading]);

  useEffect(() => {
    if (!docStats || !file) {
      clearDocumentOutline();
      return;
    }
    setDocumentOutline({
      fileId: file.id,
      filename: file.original_filename,
      items: docStats.items,
      stats: {
        words: docStats.words,
        readMins: docStats.readMins,
        listenMins: docStats.listenMins,
        pages: file.page_count ?? null,
        headingsCount: docStats.items.length,
      },
      scrollToHeading,
    });
    return () => {
      clearDocumentOutline();
    };
  }, [file?.id, file?.original_filename, file?.page_count, content, mode, clearDocumentOutline, setDocumentOutline, scrollToHeading]);

  useEffect(() => {
    if (!docStats || docStats.items.length === 0) return;
    const container = document.getElementById('document-reading-card');
    if (!container) return;

    const headingNodes = container.querySelectorAll('h1, h2, h3, h4, strong');
    if (headingNodes.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const text = (entry.target.textContent || '').trim();
            if (text) {
              const matched = docStats.items.find(
                (item) =>
                  item.title.toLowerCase().includes(text.toLowerCase()) ||
                  text.toLowerCase().includes(item.title.toLowerCase()),
              );
              if (matched) {
                setActiveHeading(matched.title);
              }
            }
          }
        }
      },
      {
        rootMargin: '-10% 0px -70% 0px',
        threshold: 0,
      },
    );

    headingNodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [content, mode, docStats, setActiveHeading]);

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

  const stale =
    (mode === 'summarize' && isSummaryStale(file)) ||
    (mode === 'explain' && isExplanationStale(file));

  return (
    <div className="mx-auto w-full max-w-app px-5 py-8 sm:px-8 sm:py-10 lg:px-10">
      <header className="rounded-xl border-[1.5px] border-line bg-card p-6 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-h1 font-bold text-ink">
              {file.original_filename}
            </h2>
            <p className="mt-1 text-caption text-muted">{meta.join(' · ')}</p>
          </div>
          <StatusChip status={file.status} />
        </div>

        {docStats && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
            <Chip tone="blue">
              <BookOpen className="size-3.5" aria-hidden="true" />
              <span className="tabular">{docStats.words.toLocaleString()}</span> words · ~{docStats.readMins} min read
            </Chip>
            <Chip tone="mint">
              <Clock className="size-3.5" aria-hidden="true" />
              ~{docStats.listenMins} min audio listen
            </Chip>
            {mode === 'full_text' && (mutedLines.muted.size > 0 || mutedLines.mutedPhrases.size > 0) && (
              <Chip tone="amber">
                <VolumeX className="size-3.5" aria-hidden="true" />
                <span className="tabular">
                  {mutedLines.muted.size + mutedLines.mutedPhrases.size}
                </span>{' '}
                muted {(mutedLines.muted.size + mutedLines.mutedPhrases.size) === 1 ? 'passage' : 'passages'}
              </Chip>
            )}
          </div>
        )}

        <div className="mt-6">
          <PipelineStepper
            file={file}
            tier={tier}
            hasAudioForMode={Boolean(existingAudio)}
          />
        </div>

        {docStats && docStats.headings.length >= 2 && !editing && (
          <div className="mt-5 flex flex-wrap items-center gap-1.5 border-t border-line pt-4 lg:hidden">
            <span className="mr-1 inline-flex items-center gap-1 text-caption font-semibold text-muted">
              <ListTree className="size-3.5 text-blue-ink" aria-hidden="true" />
              Jump to:
            </span>
            {docStats.headings.map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => scrollToHeading(h)}
                className="max-w-[16rem] truncate rounded-full border border-line bg-paper-alt px-2.5 py-1 text-caption font-medium text-muted transition-colors hover:border-blue/40 hover:bg-blue-wash hover:text-blue-ink"
              >
                {h}
              </button>
            ))}
          </div>
        )}
      </header>

      <div className="mt-7">
        <ImageAnalysisCard
          file={file}
          tier={tier}
          isRunning={job.isRunning}
          onAnalyze={handleAnalyze}
          onSkip={skipImages}
          skipped={imagesSkipped}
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
          {/* Mode switcher and the actions share one bar, and the bar follows
              the scroll. Both used to sit at opposite ends of the page, so on a
              long document "Listen to this" was a full scroll away from the text
              you had just decided to listen to.

              `top-16` clears the navbar (h-16, sticky top-0); the negative margin
              plus matching padding lets the background bleed to the container
              edges so text does not slide visibly under a half-width strip. */}
          <div className="sticky top-16 z-10 -mx-4 mt-8 border-b-[1.5px] border-line bg-paper/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
              <div className="flex flex-wrap items-center gap-1.5 rounded-full border border-line bg-paper-alt p-1">
                {MODES.map(({ mode: m, label }) => {
                  const disabled = m === 'explain' && !canExplain(tier);
                  const active = mode === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      onClick={() => !disabled && guardEditing(() => setMode(m))}
                      disabled={disabled}
                      title={disabled ? 'Explain needs Tier A or B' : undefined}
                      aria-pressed={active}
                      className={cn(
                        'relative rounded-full px-4 py-1.5 text-label font-semibold transition-colors duration-[140ms]',
                        active
                          ? 'text-white'
                          : 'text-muted hover:text-ink',
                        disabled && 'cursor-not-allowed opacity-60',
                      )}
                    >
                      {active && (
                        <motion.span
                          layoutId="file-mode-pill"
                          className="absolute inset-0 rounded-full bg-blue"
                          transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                        />
                      )}
                      <span className="relative z-10">{label}</span>
                    </button>
                  );
                })}
              </div>

              {content !== null && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {/* Play vs make: the label has to tell the truth, because the
                      two cost wildly different amounts of time. */}
                  <Button
                    variant={existingAudio ? 'primary' : 'secondary'}
                    size="sm"
                    leadingIcon={
                      existingAudio ? (
                        <Play className="size-4" aria-hidden="true" />
                      ) : (
                        <Headphones className="size-4" aria-hidden="true" />
                      )
                    }
                    loading={busyMode === mode}
                    onClick={handleListen}
                  >
                    {existingAudio ? 'Play' : 'Listen'}
                  </Button>
                  {existingAudio && (
                    <Button
                      variant="ghost"
                      size="sm"
                      leadingIcon={
                        <RefreshCw className="size-4" aria-hidden="true" />
                      }
                      loading={busyMode === mode}
                      onClick={() => void handleRegenerate()}
                      title="Make this audio again with the current voice"
                    >
                      Regenerate
                    </Button>
                  )}
                  {/* Editing by hand sits beside asking the model to edit —
                      two routes to the same outcome, neither hidden. */}
                  <Button
                    variant="ghost"
                    size="sm"
                    leadingIcon={<Pencil className="size-4" aria-hidden="true" />}
                    onClick={() =>
                      editing ? guardEditing(() => setEditing(false)) : setEditing(true)
                    }
                  >
                    {editing ? 'Editing' : 'Edit'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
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
                    size="sm"
                    leadingIcon={<Download className="size-4" aria-hidden="true" />}
                    onClick={() => {
                      void downloadDocx(fileId, file.original_filename, mode).catch(
                        (err) =>
                          toast.error(
                            err instanceof ApiError
                              ? err.message
                              : 'That download didn’t work. Try again.',
                          ),
                      );
                    }}
                  >
                    Download
                  </Button>
                </div>
              )}

              {/* Beneath the actions rather than among them: it changes what
                  Listen produces, so it belongs with Listen — but it is a
                  setting, not a verb, and reads wrong in a row of buttons. */}
              {content !== null && (
                <div className="mt-3 border-t border-line pt-3 flex flex-wrap items-center justify-between gap-3">
                  <NarrationOptions />

                  {/* Assistive Reading Mode & Intelligence Actions */}
                  <div className="flex flex-wrap items-center gap-1.5">


                    {/* Split View Toggle */}
                    <Button
                      variant={isSplitView ? 'primary' : 'secondary'}
                      size="sm"
                      leadingIcon={<Columns2 className="size-3.5" />}
                      onClick={() => setIsSplitView(!isSplitView)}
                      title="Side-by-side view: original document vs extracted text"
                    >
                      {isSplitView ? 'Split View Active' : 'Split View'}
                    </Button>

                    {/* Ask Document Q&A */}
                    <Button
                      variant="secondary"
                      size="sm"
                      leadingIcon={<Bot className="size-3.5 text-blue" />}
                      onClick={() => setIsChatOpen(!isChatOpen)}
                    >
                      Ask Document
                    </Button>

                    {/* Study Pack (Flashcards & Quiz) */}
                    <Button
                      variant="secondary"
                      size="sm"
                      leadingIcon={<Layers className="size-3.5 text-sunny-ink" />}
                      onClick={() => setIsStudyPackOpen(true)}
                    >
                      Study Pack
                    </Button>


                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="mt-4 space-y-3">
            {/* A moving bar while work runs, instead of a static status word.
                Determinate only when the backend reports real countable steps
                (a chunked document, multi-segment audio); indeterminate
                otherwise, because a single model call has nothing to count. */}
            {/* Stays up after the job ends when it finished for THIS mode, so
                the final duration is actually seen. It used to unmount the
                instant the status went terminal, which meant the completion
                time was rendered for zero frames — the backend reported it
                correctly and nothing ever showed it. Scoped by mode so a
                finished summary does not caption a different tab. */}
            {(isTextJobRunning(file) ||
              file.status === 'GENERATING_AUDIO' ||
              file.status === 'EXTRACTING' ||
              busyMode !== null ||
              (jobProgress?.done && completedFor === mode)) && (
              <JobProgressBar status={file.status} progress={jobProgress} />
            )}
            <ProvenanceBadge file={file} tier={tier} onAnalyze={handleAnalyze} />
            {stale && (
              <StaleWarning
                kind={mode === 'summarize' ? 'summary' : 'explanation'}
                regenerating={busyMode === mode}
                onRegenerate={() => handleGenerate(mode)}
              />
            )}
          </div>

          {(mode === 'summarize' || mode === 'explain') && (
            <UnderstandingConfigPanel
              mode={mode}
              hasContent={content !== null}
              isLoading={busyMode === mode}
              onGenerate={(opts) => handleGenerate(mode, opts)}
            />
          )}

          {/* `key` on the mode so switching tabs replays the entrance — the text
              genuinely changed, and a silent swap reads as if nothing happened.
              A CSS animation rather than a motion wrapper, so no residual
              transform is left to break the sticky bar above. */}
          <div className={cn('grid gap-6 items-start', isSplitView ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1')}>
            {isSplitView && (
              <Card className="sticky top-32 flex h-[780px] flex-col p-3 shadow-sm border-[1.5px] border-blue/20 rounded-md overflow-hidden">
                <OriginalDocumentViewer
                  fileId={fileId}
                  filename={file.original_filename}
                  extractedText={file.extracted_text || ''}
                  fileType={file.file_type}
                />
              </Card>
            )}

            <Card id="document-reading-card" key={mode} className={cn('animate-rise p-5 sm:p-8', isSplitView ? 'mt-0' : 'mt-5')}>
            {/* Live text wins over the empty state while a job runs: there is
                something real to read, so showing "No summary yet" beside it
                would be both wrong and disheartening. */}
            {streamedText ? (
              <div>
                <MarkdownView>{streamedText}</MarkdownView>
                <p className="mt-4 flex items-center gap-2 text-caption text-muted">
                  <span className="inline-block size-1.5 animate-pulse rounded-full bg-blue" />
                  Still writing…
                </p>
              </div>
            ) : content === null ? (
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
            ) : editing ? (
              <RichEditor
                key={`${mode}:${file.updated_at ?? ''}`}
                initialText={
                  mode === 'full_text' && parseExtractedText(content).parseOk
                    ? parseExtractedText(content).body
                    : content
                }
                saving={savingEdit}
                onSave={handleSaveEdit}
                onCancel={() => guardEditing(() => setEditing(false))}
                onDirtyChange={setUnsavedEdits}
              />
            ) : mode === 'full_text' ? (
              <ExtractedTextView
                text={file.extracted_text}
                embeddedImageCount={file.embedded_image_count}
                imagesSectionId={IMAGES_SECTION_ID}
                renderBody={(body, images) => (
                  <MutableMarkdown
                    fileId={file.id}
                    hasAudio={Boolean(existingAudio || (audio.track && audio.track.fileId === file.id))}
                    muted={mutedLines.muted}
                    mutedPhrases={mutedLines.mutedPhrases}
                    onToggle={mutedLines.toggle}
                    onTogglePhrase={mutedLines.togglePhrase}
                    images={images}
                  >
                    {body}
                  </MutableMarkdown>
                )}
              />
            ) : (
              // Summarize/Explain are generated as Markdown so they can carry
              // headings and bullets; render that structure with narration muting.
              <MutableMarkdown
                fileId={file.id}
                hasAudio={Boolean(existingAudio || (audio.track && audio.track.fileId === file.id))}
                muted={mutedLines.muted}
                mutedPhrases={mutedLines.mutedPhrases}
                onToggle={mutedLines.toggle}
                onTogglePhrase={mutedLines.togglePhrase}
              >
                {content}
              </MutableMarkdown>
            )}
          </Card>
          </div>

          {/* The Listen / Copy / Download actions used to live here, at the far
              end of the page. They are in the sticky bar above now, so they stay
              reachable at any scroll position. */}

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

      {/* Leaving the editor with something typed used to cost it silently. The
          reader is asked once, and only when there is actually work to lose. */}
      <Modal
        open={discardThen !== null}
        onClose={() => setDiscardThen(null)}
        title="Discard your changes?"
        description="You have edits that have not been saved. Leaving the editor now will lose them."
        tone="danger"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDiscardThen(null)}>
              Keep editing
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                discardThen?.();
                setDiscardThen(null);
                setUnsavedEdits(false);
              }}
            >
              Discard
            </Button>
          </>
        }
      />

        {/* Interactive Drawers and Study Modals (VoxMind §12.26) */}
        <DocumentChatDrawer
          fileId={fileId}
          isOpen={isChatOpen}
          onClose={() => setIsChatOpen(false)}
          onCitationClick={() => {
            const el = document.getElementById(IMAGES_SECTION_ID);
            if (el) el.scrollIntoView({ behavior: 'smooth' });
          }}
        />

        <StudyPackModal
          fileId={fileId}
          isOpen={isStudyPackOpen}
          onClose={() => setIsStudyPackOpen(false)}
        />

        <PodcastModal
          fileId={fileId}
          filename={file.original_filename}
          isOpen={isPodcastOpen}
          onClose={() => setIsPodcastOpen(false)}
        />

        <ListenChoiceModal
          isOpen={isListenChoiceOpen}
          onClose={() => setIsListenChoiceOpen(false)}
          filename={file.original_filename}
          hasExistingAudio={Boolean(existingAudio)}
          onSelectNarration={() => {
            if (existingAudio) {
              void handlePlay();
            } else {
              void handleRegenerate();
            }
          }}
          onSelectPodcast={() => setIsPodcastOpen(true)}
        />
    </div>
  );
}

function contentFor(file: FileDetail, mode: OutputMode): string | null {
  if (mode === 'full_text') return file.extracted_text;
  if (mode === 'summarize') return file.summary;
  return file.explanation;
}

function computeDocStats(content: string | null, pageCount?: number | null) {
  if (!content) return null;
  const words = content.trim().split(/\s+/).filter(Boolean).length;
  const readMins = Math.max(1, Math.round(words / 220));
  const listenMins = Math.max(1, Math.round(words / 155));
  const items: OutlineItem[] = [];
  const seen = new Set<string>();

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    const match = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (match && match[2]) {
      const clean = match[2].replace(/\*\*|\*|`/g, '').trim();
      if (clean && !seen.has(clean.toLowerCase())) {
        seen.add(clean.toLowerCase());
        items.push({
          id: `h-${items.length}`,
          title: clean,
          level: match[1].length,
        });
      }
    }
  }

  // Fallback: If very few markdown headings were found, detect bold topic titles
  if (items.length < 2) {
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      const boldMatch = /^\*\*([^*]{3,60})\*\*:?$/.exec(trimmed);
      if (boldMatch && boldMatch[1]) {
        const clean = boldMatch[1].trim();
        if (clean && !seen.has(clean.toLowerCase())) {
          seen.add(clean.toLowerCase());
          items.push({
            id: `h-${items.length}`,
            title: clean,
            level: 2,
          });
        }
      }
    }
  }

  return {
    words,
    readMins,
    listenMins,
    pages: pageCount ?? null,
    headingsCount: items.length,
    items,
    headings: items.map((i) => i.title).slice(0, 8),
  };
}

/**
 * Download the current view as a formatted Word document.
 *
 * Replaces the old plain-text download, which flattened everything: Summarize and
 * Explain are Markdown, so a .txt handed back a wall of prose containing literal
 * `##` and `**`. The server renders real headings and lists instead.
 *
 * The endpoint is authenticated, so this fetches a blob rather than following a
 * link, and revokes the object URL afterwards.
 */
async function downloadDocx(
  fileId: number,
  filename: string,
  mode: OutputMode,
): Promise<void> {
  const url = await exportApi.docxUrl(fileId, mode);
  try {
    const label =
      mode === 'summarize' ? 'Summary' : mode === 'explain' ? 'Explanation' : 'Full text';
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${filename.replace(/\.[^.]+$/, '')} — ${label}.docx`;
    anchor.click();
  } finally {
    URL.revokeObjectURL(url);
  }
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
