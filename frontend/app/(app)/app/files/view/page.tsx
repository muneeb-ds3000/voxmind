'use client';

import {
  UnderstandingConfigPanel,
} from '@/components/files/UnderstandingConfigPanel';
import type { ExplainOptions, SummarizeOptions } from '@/lib/api/endpoints';

import { useQueryClient } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { Columns2, Copy, Download, Headphones, History, Layers, ListPlus, ListTree, Network, Pencil, Play, Search, StickyNote, Type, VolumeX } from 'lucide-react';
import { motion } from 'motion/react';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { Companion } from '@/components/companion/Companion';
import { Chip } from '@/components/ui/Card';

import { ExtractedTextView } from '@/components/files/ExtractedTextView';
import { DocumentChatDrawer } from '@/components/files/DocumentChatDrawer';
import { DocumentFindReplaceBar } from '@/components/files/DocumentFindReplaceBar';
import { FloatingCompanionCopilot } from '@/components/files/FloatingCompanionCopilot';
import { StudyNotesDrawer } from '@/components/files/StudyNotesDrawer';
import { StudyPackModal } from '@/components/files/StudyPackModal';
import { PodcastModal } from '@/components/files/PodcastModal';
import { ListenChoiceModal } from '@/components/files/ListenChoiceModal';
import { OriginalDocumentViewer } from '@/components/files/OriginalDocumentViewer';
import { MarkdownView } from '@/components/files/MarkdownView';
import { MutableMarkdown } from '@/components/files/MutableMarkdown';
import { ImageAnalysisCard } from '@/components/files/ImageAnalysisCard';
import { PipelineStepper } from '@/components/files/PipelineStepper';
import {
  AudioStaleWarning,
  ProvenanceBadge,
  StaleWarning,
} from '@/components/files/ProvenanceBadge';
import { VersionHistoryModal } from '@/components/files/VersionHistoryModal';
import { StatusChip } from '@/components/files/StatusChip';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Modal } from '@/components/ui/Modal';
import { ScrollToTopButton } from '@/components/ui/ScrollToTopButton';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';
import { ApiError } from '@/lib/api/client';
import { audioApi, exportApi, filesApi } from '@/lib/api/endpoints';
import {
  queryKeys,
  useAddStudyNote,
  useAudioInfo,
  useDeleteStudyNote,
  useEmbeddedImages,
  useFileDetail,
  useJobProgress,
  useOptimisticJob,
  useRewriteSelection,
  useStudyNotes,
  useTierValue,
  useUpdateStudyNote,
} from '@/lib/hooks/queries';
import { useGenerationStream } from '@/lib/hooks/useGenerationStream';
import { useAudioStore } from '@/lib/stores/audio';
import { useDocumentActionsStore } from '@/lib/stores/documentActions';
import { useDocumentOutlineStore, type OutlineItem } from '@/lib/stores/documentOutline';
import { useLockStore } from '@/lib/stores/lock';
import { useNotificationsStore } from '@/lib/stores/notifications';
import { registerUnsavedGuard } from '@/lib/stores/unsavedGuard';
import {
  collectDocumentHeadings,
  normalizeHeadingText,
  pickActiveHeadingByScroll,
} from '@/lib/utils/outlineScroll';
import {
  setPref,
  usePrefs,
  type LineSpacing,
  type ReadingFont,
  type ReadingMode,
  type ReadingSize,
  type ReadingWidth,
} from '@/lib/stores/prefs';
import { getSavedScrollY, saveScrollY } from '@/lib/stores/readingProgress';
import { useImageAnalysisSkipped } from '@/lib/stores/skippedImages';
import { useDismissedWarning } from '@/lib/stores/dismissedWarnings';
import { useMutedLines } from '@/lib/hooks/useMutedLines';
import { cn } from '@/lib/utils/cn';
import {
  mergeCodeBlocksInMarkdown,
  type CodeBlockRange,
} from '@/lib/utils/codeBlockMerge';
import {
  replaceAllDocumentMatches,
  replaceSingleMatch,
  type DocumentTextMatch,
} from '@/lib/utils/documentSearch';
import { fileDetailHref } from '@/lib/utils/routes';
import {
  formatFileType,
} from '@/lib/utils/format';
import {
  findRegionAtLine,
  replaceMarkdownRegion,
  sliceEditableRegions,
  type MarkdownRegion,
} from '@/lib/utils/markdownSections';
import {
  formatExtractedTextWithImages,
  parseExtractedText,
  type ParsedImage,
} from '@/lib/utils/parseExtractedText';
import { normalizeExtractedStructure } from '@/lib/utils/structureNormalizer';
import {
  isSavedStudyNote,
  normalizeHighlightText,
} from '@/lib/utils/studyHighlights';
import {
  copyFormattedForWord,
  formatDocumentForClipboard,
  writeRichClipboardPayload,
} from '@/lib/utils/wordClipboard';
import {
  canEnrichWithImages,
  canExplain,
  explanationStaleReason,
  includesImageContent,
  isEmptyResult,
  isImagePassRunning,
  type FileDetail,
  type FileStatus,
  type NoteColor,
  type OutputMode,
  type ProcessingStatus,
  type StudyNote,
  isTextJobRunning,
  summaryStaleReason,
  type AudioLiveStatus,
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

const DiagramStudioModal = dynamic(
  () =>
    import('@/components/files/diagram/DiagramStudioModal').then(
      (m) => m.DiagramStudioModal,
    ),
  { ssr: false },
);

const IMAGES_SECTION_ID = 'images-in-document';

const MODES: { mode: OutputMode; label: string }[] = [
  { mode: 'full_text', label: 'Full text' },
  { mode: 'summarize', label: 'Summarize' },
  { mode: 'explain', label: 'Explain' },
];

export default function FileDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4 p-2">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-80 w-full" />
        </div>
      }
    >
      <FileDetailRouter />
    </Suspense>
  );
}

function FileDetailRouter() {
  const searchParams = useSearchParams();
  const rawId = searchParams.get('id');
  const legacyPathMatch =
    !rawId && typeof window !== 'undefined'
      ? window.location.pathname.match(/^\/app\/files\/(\d+)\/?$/)
      : null;
  const fileId = Number(rawId ?? legacyPathMatch?.[1] ?? 0);
  // Keying by fileId guarantees switching /app/files/view?id=A -> ?id=B
  // cleanly remounts editor, chat drawer, search bar, and job refs without bleed.
  return <FileDetailView key={fileId} fileId={fileId} />;
}

function FileDetailView({ fileId }: { fileId: number }) {
  const queryClient = useQueryClient();
  const tier = useTierValue();
  const track = useAudioStore((s) => s.track);
  const jumpRequest = useAudioStore((s) => s.jumpRequest);
  const loadAudio = useAudioStore((s) => s.load);
  const enqueueAudio = useAudioStore((s) => s.enqueue);
  const startLiveAudio = useAudioStore((s) => s.startLive);
  const syncLiveAudio = useAudioStore((s) => s.syncLiveStatus);
  const upgradeLiveAudio = useAudioStore((s) => s.upgradeLiveToFinal);
  const clearAudio = useAudioStore((s) => s.clear);

  const { data: file, isPending, error } = useFileDetail(fileId);
  const { data: embeddedImagesData } = useEmbeddedImages(
    fileId,
    Boolean(file && file.embedded_image_count > 0 && file.embedded_images_described),
  );
  const jobProgress = useJobProgress(fileId);
  const [imagesSkipped, skipImages, unskipImages] = useImageAnalysisSkipped(fileId);
  const [reanalyzeOpen, setReanalyzeOpen] = useState(false);
  const [imagePickerOpen, setImagePickerOpen] = useState(false);
  const [pickerSession, setPickerSession] = useState(0);
  const mutedLines = useMutedLines(fileId);
  const { data: audioInfo } = useAudioInfo(fileId);
  const {
    defaultMode,
    autoAnalyzeImages,
    readingMode,
    readingSize,
    lineSpacing,
    readingFont,
    readingWidth,
  } = usePrefs();
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [isStudyPackOpen, setIsStudyPackOpen] = useState(false);
  const [isConceptMapOpen, setIsConceptMapOpen] = useState(false);
  const [isPodcastOpen, setIsPodcastOpen] = useState(false);
  const [isNotesOpen, setIsNotesOpen] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [isListenChoiceOpen, setIsListenChoiceOpen] = useState(false);
  const { data: studyNotesData } = useStudyNotes(fileId, Number.isFinite(fileId));
  const addStudyNoteMutation = useAddStudyNote(fileId);
  const updateStudyNoteMutation = useUpdateStudyNote(fileId);
  const deleteStudyNoteMutation = useDeleteStudyNote(fileId);
  const studyNotes = useMemo(() => studyNotesData?.notes ?? [], [studyNotesData?.notes]);
  const savedNotesCount = useMemo(
    () => studyNotes.filter(isSavedStudyNote).length,
    [studyNotes],
  );
  const [isSplitView, setIsSplitView] = useState(false);
  const [fullTextStyle, setFullTextStyle] = useState<'unified' | 'original'>('unified');
  const [displayPopoverOpen, setDisplayPopoverOpen] = useState(false);
  const displayPopoverRef = useRef<HTMLDivElement>(null);
  const [copilotPrompt, setCopilotPrompt] = useState<string | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceQuery, setReplaceQuery] = useState('');
  const [findFocusSignal, setFindFocusSignal] = useState(0);
  const [replaceFocusSignal, setReplaceFocusSignal] = useState(0);
  const [replacingText, setReplacingText] = useState(false);
  const [lastBeforeReplace, setLastBeforeReplace] = useState<{
    mode: OutputMode;
    payload: string;
  } | null>(null);

  // Open on the user's preferred mode — but never on a mode this tier can't do.
  const [mode, setMode] = useState<OutputMode>(
    defaultMode === 'explain' && !canExplain(tier) ? 'full_text' : defaultMode,
  );
  const [busyMode, setBusyMode] = useState<OutputMode | null>(null);
  const [cancellingJob, setCancellingJob] = useState(false);
  const pendingAudioModeRef = useRef<OutputMode | null>(null);
  const liveStartedJobRef = useRef<string | null>(null);
  const userInitiatedLiveRef = useRef(false);
  const [liveStatus, setLiveStatus] = useState<AudioLiveStatus | null>(null);
  const [activeSummarizeOpts, setActiveSummarizeOpts] = useState<SummarizeOptions>({
    profile: 'structured_clean',
    detail_level: 'balanced',
    format_style: 'hybrid',
  });
  const [activeExplainOpts, setActiveExplainOpts] = useState<ExplainOptions>({
    profile: 'intuitive_analogies',
    complexity: 'beginner',
  });

  // Audio for the mode currently on screen — not "does this document have any
  // audio", which is what made all three modes look finished at once.
  const existingAudio = audioInfo?.by_mode?.[mode] ?? null;

  const extractedHeadings = useMemo(() => {
    const raw = file?.extracted_text;
    if (!raw) return [];
    const parsed = parseExtractedText(raw);
    const body = parsed.parseOk ? parsed.body : raw;
    const seen = new Set<string>();
    const titles: string[] = [];
    for (const region of sliceEditableRegions(body)) {
      if (region.title && !seen.has(region.title)) {
        seen.add(region.title);
        titles.push(region.title);
      }
    }
    return titles;
  }, [file?.extracted_text]);

  // Only while a text job is in flight — outside that there is nothing to
  // follow, and an open connection would sit idle.
  const textJobRunning = file ? isTextJobRunning(file) : false;
  const streamedText = useGenerationStream(fileId, textJobRunning);

  const imagePassRunning = file ? isImagePassRunning(file) : false;
  const job = useOptimisticJob(imagePassRunning);

  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [editingSection, setEditingSection] = useState<MarkdownRegion | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  // Typed but unsaved. Leaving the editor by any route used to discard it
  // without a word — closing the panel with the Edit button, or switching to
  // another mode, both simply threw the work away.
  const [unsavedEdits, setUnsavedEdits] = useState(false);
  // What to do once the reader has said the work can go.
  const [discardThen, setDiscardThen] = useState<(() => void) | null>(null);
  // Persisted per-file dismissal for stale notices so closed banners stay hidden
  // across document revisits unless a newer edit creates a new mismatch signature.
  const preContent = file ? contentFor(file, mode) : null;
  const preStaleReason =
    file && mode === 'summarize'
      ? summaryStaleReason(file)
      : file && mode === 'explain'
        ? explanationStaleReason(file)
        : null;
  const staleNoticeSig = file
    ? `${file.updated_at ?? ''}:${file.extracted_text?.length ?? 0}:${preStaleReason ?? ''}`
    : '';
  const audioStaleSig = file
    ? `${file.updated_at ?? ''}:${preContent?.length ?? 0}:${existingAudio?.duration_seconds ?? ''}`
    : '';
  const [staleDismissed, dismissStale] = useDismissedWarning(
    fileId,
    `stale:${mode}`,
    staleNoticeSig,
  );
  const [audioStaleDismissed, dismissAudioStale] = useDismissedWarning(
    fileId,
    `audio:${mode}`,
    audioStaleSig,
  );

  const { unifiedFullText, originalFullText, hasRawDiff } = useMemo(() => {
    const stored = file?.extracted_text ?? null;
    if (!stored) {
      return { unifiedFullText: null, originalFullText: null, hasRawDiff: false };
    }
    const rawSidecar = file?.raw_extracted_text ?? null;
    if (rawSidecar && rawSidecar.trim()) {
      return {
        unifiedFullText: stored,
        originalFullText: rawSidecar,
        hasRawDiff: rawSidecar.trim() !== stored.trim(),
      };
    }
    // Existing pre-v3.34 uploads have no raw_extracted.md sidecar yet: compute
    // the clean unified structure deterministically on the fly while preserving
    // any embedded-image descriptions section intact.
    const parsed = parseExtractedText(stored);
    const cleaned = parsed.parseOk
      ? formatExtractedTextWithImages(
          normalizeExtractedStructure(parsed.body),
          parsed.images,
        )
      : normalizeExtractedStructure(stored);
    return {
      unifiedFullText: cleaned,
      originalFullText: stored,
      hasRawDiff: cleaned.trim() !== stored.trim(),
    };
  }, [file?.extracted_text, file?.raw_extracted_text]);

  const activeFullText =
    fullTextStyle === 'original' && originalFullText !== null
      ? originalFullText
      : (unifiedFullText ?? file?.extracted_text ?? null);

  const isEditingAny = editing || editingSection !== null;
  const rewriteSelectionMutation = useRewriteSelection(fileId);
  const parsedPreContent = useMemo(
    () => (mode === 'full_text' && preContent ? parseExtractedText(preContent) : null),
    [mode, preContent],
  );
  const activeEditableBody =
    mode === 'full_text'
      ? parsedPreContent && parsedPreContent.parseOk
        ? parsedPreContent.body
        : (preContent ?? '')
      : (preContent ?? '');

  const openDocumentFind = useCallback(
    (focusReplace = false) => {
      if (isEditingAny || preContent === null) return;
      if (!findOpen && typeof window !== 'undefined') {
        const sel = window.getSelection();
        const selected = sel?.toString().trim() ?? '';
        const readingCard = document.getElementById('document-reading-card');
        if (
          selected &&
          selected.length <= 80 &&
          !selected.includes('\n') &&
          sel?.anchorNode &&
          readingCard?.contains(sel.anchorNode)
        ) {
          setFindQuery(selected);
        }
      }
      setFindOpen(true);
      if (focusReplace) {
        setReplaceFocusSignal((n) => n + 1);
      } else {
        setFindFocusSignal((n) => n + 1);
      }
    },
    [findOpen, isEditingAny, preContent],
  );

  const closeEditorState = () => {
    setEditing(false);
    setEditingSection(null);
    setUnsavedEdits(false);
  };

  /** Run `leave`, unless it would silently cost the reader something. */
  const guardEditing = (leave: () => void) => {
    if (isEditingAny && unsavedEdits) {
      setDiscardThen(() => leave);
      return;
    }
    leave();
  };

  const switchMode = (target: OutputMode) => {
    guardEditing(() => {
      closeEditorState();
      setMode(target);
    });
  };

  // Switch tab automatically when AudioDock "Jump to line" targets a different mode of this file.
  useEffect(() => {
    if (
      !jumpRequest ||
      jumpRequest.fileId !== fileId ||
      mode === jumpRequest.mode ||
      (isEditingAny && unsavedEdits)
    ) {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      setEditing(false);
      setEditingSection(null);
      setUnsavedEdits(false);
      setMode(jumpRequest.mode);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [jumpRequest, fileId, mode, isEditingAny, unsavedEdits]);

  const startQuickEditSection = (line: number) => {
    guardEditing(() => {
      const currentText = file ? contentFor(file, mode) : null;
      if (!currentText) return;
      const parsed = mode === 'full_text' ? parseExtractedText(currentText) : null;
      const body = parsed && parsed.parseOk ? parsed.body : currentText;
      const regions = sliceEditableRegions(body);
      const target = findRegionAtLine(regions, line) ?? regions[0] ?? null;
      if (!target) {
        setEditing(true);
        setEditingSection(null);
        setUnsavedEdits(false);
        return;
      }
      setEditing(false);
      setEditingSection(target);
      setUnsavedEdits(false);
    });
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
    if (!isEditingAny || !unsavedEdits) return;

    const intercept = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const anchor = (event.target as HTMLElement | null)?.closest?.('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target === '_blank' || anchor.hasAttribute('download')) return;

      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (
        url.pathname === window.location.pathname &&
        url.search === window.location.search
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      setDiscardThen(() => () => router.push(`${url.pathname}${url.search}`));
    };

    document.addEventListener('click', intercept, true);
    const unregisterNavGuard = registerUnsavedGuard((proceed) => {
      setDiscardThen(() => proceed);
      return true;
    });
    return () => {
      document.removeEventListener('click', intercept, true);
      unregisterNavGuard();
    };
  }, [isEditingAny, unsavedEdits, router]);
  const previousStatus = useRef<ProcessingStatus | null>(null);

  // Reacting to the job ENDING, which the POST cannot report: it returns as
  // soon as the work is scheduled. Everything that should happen "when the
  // audio is ready" has to happen here instead.
  useEffect(() => {
    if (!file) return;
    const was = previousStatus.current;
    previousStatus.current = file.status;
    if (was === null || was === file.status) return;

    const finishedAudio = was === 'GENERATING_AUDIO' && file.status !== 'FAILED';
    const finishedText = was === 'SUMMARIZING' && file.status !== 'FAILED';
    const finishedProcessing =
      (was === 'EXTRACTING' || was === 'PENDING_OCR') &&
      (file.status === 'EXTRACTED' || file.status === 'COMPLETED');
    const becameFailed = was !== 'FAILED' && file.status === 'FAILED';

    if (finishedProcessing) {
      useNotificationsStore.getState().pushNotification({
        kind: 'ai',
        title:
          was === 'PENDING_OCR' || includesImageContent(file)
            ? 'Image analysis complete'
            : 'Document ready',
        description: file.original_filename,
        href: fileDetailHref(fileId),
      });
    } else if (finishedText) {
      useNotificationsStore.getState().pushNotification({
        kind: 'ai',
        title: mode === 'explain' ? 'Explanation ready' : 'Summary ready',
        description: file.original_filename,
        href: fileDetailHref(fileId),
      });
    } else if (finishedAudio) {
      useNotificationsStore.getState().pushNotification({
        kind: 'audio',
        title: 'Audio narration ready',
        description: file.original_filename,
        href: fileDetailHref(fileId),
      });
    } else if (becameFailed) {
      useNotificationsStore.getState().pushNotification({
        kind: 'system',
        title: 'Processing failed',
        description: file.original_filename,
        href: fileDetailHref(fileId),
      });
    }

    if (becameFailed) {
      pendingAudioModeRef.current = null;
      liveStartedJobRef.current = null;
      userInitiatedLiveRef.current = false;
      setLiveStatus(null);
      if (track?.fileId === fileId && track?.live) {
        clearAudio();
      }
      setBusyMode(null);
    }

    if (!finishedAudio && !finishedText) return;

    setBusyMode(null);

    // Ensure final job timing (done: true, elapsed_seconds) is present even if
    // the file detail refetch beat the /status poll after completion.
    const cachedStatus = queryClient.getQueryData<FileStatus>(queryKeys.fileStatus(fileId));
    if (!cachedStatus?.progress?.done) {
      void filesApi
        .status(fileId)
        .then((statusSnapshot) => {
          queryClient.setQueryData(queryKeys.fileStatus(fileId), statusSnapshot);
        })
        .catch(() => {});
    }

    if (!finishedAudio) return;
    const completedAudioMode = pendingAudioModeRef.current ?? mode;
    pendingAudioModeRef.current = null;
    liveStartedJobRef.current = null;
    userInitiatedLiveRef.current = false;
    setLiveStatus(null);
    void (async () => {
      // Now the file exists, so this answer is real — unlike asking straight
      // after the POST, which is what left the page with no player and a
      // button still offering to generate what it had just generated.
      const info = await audioApi.info(fileId, completedAudioMode).catch(() => null);
      if (!info) return;
      queryClient.setQueryData(queryKeys.audioInfo(fileId), info);
      if (info.available) {
        await upgradeLiveAudio({
          fileId,
          filename: file.original_filename,
          mode: completedAudioMode,
          durationSeconds: info.duration_seconds,
        });
      }
    })();
    // `mode` is read, not depended on: this must fire on the status change
    // alone, or switching tabs would replay a completion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.status]);

  const activeLiveMode =
    file?.status === 'GENERATING_AUDIO'
      ? (busyMode ?? mode)
      : null;
  const liveFileStatus = file?.status ?? null;
  const liveFileOriginalName = file?.original_filename ?? '';

  const dockOwnsLivePoll = Boolean(
    track?.live &&
      activeLiveMode !== null &&
      track.fileId === fileId &&
      track.mode === activeLiveMode,
  );

  useEffect(() => {
    if (
      liveFileStatus !== 'GENERATING_AUDIO' ||
      !activeLiveMode ||
      !liveFileOriginalName ||
      dockOwnsLivePoll
    ) {
      return;
    }
    let cancelled = false;
    const pollLive = async () => {
      try {
        const res = await audioApi.liveStatus(fileId, activeLiveMode);
        if (cancelled) return;
        setLiveStatus(res);
        if (res.chunks.length > 0) {
          syncLiveAudio(fileId, activeLiveMode, res);
          const jobKey = res.job_id ?? 'active';
          if (userInitiatedLiveRef.current && liveStartedJobRef.current !== jobKey) {
            liveStartedJobRef.current = jobKey;
            await startLiveAudio({
              fileId,
              filename: liveFileOriginalName,
              mode: activeLiveMode,
              status: res,
              autoPlay: true,
            });
          }
        }
      } catch {
        /* ignore transient poll error while audio job spins up */
      }
    };
    void pollLive();
    const timer = window.setInterval(() => {
      void pollLive();
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    liveFileStatus,
    liveFileOriginalName,
    fileId,
    activeLiveMode,
    dockOwnsLivePoll,
    startLiveAudio,
    syncLiveAudio,
  ]);

  const visibleLiveStatus: AudioLiveStatus | null = useMemo(() => {
    if (file?.status !== 'GENERATING_AUDIO') return null;
    if (dockOwnsLivePoll && track?.live) {
      return {
        active: !track.live.done,
        job_id: null,
        mode: track.mode,
        total_segments: track.live.totalSegments,
        completed_segments: track.live.completedSegments,
        ready_duration_seconds: track.durationSeconds ?? 0,
        done: track.live.done,
        final_available: false,
        chunks: track.live.chunks,
        timings: track.live.timings,
      };
    }
    return liveStatus;
  }, [file?.status, dockOwnsLivePoll, track, liveStatus]);

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.file(fileId) });

  const handleCancelJob = async () => {
    if (!file || cancellingJob) return;
    setCancellingJob(true);
    try {
      const updated = await filesApi.cancelJob(fileId);
      pendingAudioModeRef.current = null;
      liveStartedJobRef.current = null;
      userInitiatedLiveRef.current = false;
      setLiveStatus(null);
      if (track?.fileId === fileId && track?.live) {
        clearAudio();
      }
      setBusyMode(null);
      const settled = updated.status === 'COMPLETED' || updated.status === 'EXTRACTED';
      toast(settled ? 'Task cancelled.' : 'Stopping active task…');
      void queryClient.invalidateQueries({ queryKey: queryKeys.fileStatus(fileId) });
      void refresh();
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : 'Could not cancel task.');
    } finally {
      setCancellingJob(false);
    }
  };

  const handleOpenImagePicker = () => {
    if (!file) return;
    if (includesImageContent(file)) {
      setReanalyzeOpen(true);
    } else {
      unskipImages();
    }
    setImagePickerOpen(true);
    setPickerSession((s) => s + 1);
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        document
          .getElementById('image-analysis-section')
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  };

  const handleAnalyze = async (selectedImages?: number[], reanalyze = false) => {
    if (!file) return;
    const picked =
      Array.isArray(selectedImages) && selectedImages.length > 0
        ? selectedImages
        : undefined;
    job.start();
    try {
      await filesApi.process(fileId, picked, reanalyze);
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
    const effectiveOptions =
      options ?? (target === 'summarize' ? activeSummarizeOpts : activeExplainOpts);
    setBusyMode(target);
    try {
      const updated =
        target === 'summarize'
          ? await filesApi.summarize(fileId, effectiveOptions as SummarizeOptions)
          : await filesApi.explain(fileId, effectiveOptions as ExplainOptions);
      // Immediately reflect SUMMARIZING in cache so /status polling starts on frame 0
      // and captures progress timing even for fast jobs.
      queryClient.setQueryData(queryKeys.file(fileId), updated);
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

  const handleSaveEdit = async (text: string, updatedImages?: ParsedImage[]) => {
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
      const mutedBefore = mutedLines.muted.size + mutedLines.mutedPhrases.size;
      const rawCurrent = file ? contentFor(file, mode) : '';
      const parsedExisting =
        mode === 'full_text' && rawCurrent ? parseExtractedText(rawCurrent) : null;

      let nextBody = text;
      if (editingSection && rawCurrent) {
        const existingBody =
          parsedExisting && parsedExisting.parseOk ? parsedExisting.body : rawCurrent;
        nextBody = replaceMarkdownRegion(existingBody, editingSection, text);
      }

      let payloadText = nextBody;
      if (mode === 'full_text') {
        const imagesToKeep =
          updatedImages ??
          (parsedExisting && parsedExisting.parseOk ? parsedExisting.images : []);
        payloadText = formatExtractedTextWithImages(nextBody, imagesToKeep);
      }

      await filesApi.editContent(fileId, mode, payloadText);
      await refresh();
      // The version history gained a turn, and any audio for this mode may now be outdated.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.refinement(fileId, mode),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.versions(fileId, mode),
      });
      closeEditorState();

      // Mutes (both block and phrase) key on source text, so editing changed lines
      // orphans and prunes them on save. Report the exact count when any drop.
      const orphaned = Math.max(0, mutedBefore - (await mutedLines.reload()));
      toast.success(
        orphaned > 0
          ? `Saved. ${orphaned} muted passage${orphaned === 1 ? '' : 's'} changed, so ${orphaned === 1 ? 'it' : 'they'} will be read aloud again.`
          : existingAudio
            ? 'Saved. Audio is now outdated — regenerate narration when ready.'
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

  const handleMergeCodeBlocks = async (
    source: CodeBlockRange,
    target: CodeBlockRange,
    position: 'before' | 'after',
  ) => {
    if (!file) return;
    const rawCurrent = contentFor(file, mode);
    if (!rawCurrent) return;
    const parsedExisting =
      mode === 'full_text' ? parseExtractedText(rawCurrent) : null;
    const bodyText =
      parsedExisting && parsedExisting.parseOk ? parsedExisting.body : rawCurrent;

    const mergedBody = mergeCodeBlocksInMarkdown(bodyText, source, target, position);
    if (!mergedBody) {
      toast.error('Drop a code snippet onto another code block to combine them.');
      return;
    }

    const payloadText =
      mode === 'full_text'
        ? formatExtractedTextWithImages(
            mergedBody,
            parsedExisting && parsedExisting.parseOk ? parsedExisting.images : [],
          )
        : mergedBody;

    try {
      await filesApi.editContent(fileId, mode, payloadText);
      await refresh();
      void queryClient.invalidateQueries({
        queryKey: queryKeys.refinement(fileId, mode),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.versions(fileId, mode),
      });
      await mutedLines.reload();
      toast.success('Code snippets combined — undo anytime in History.');
    } catch (err) {
      toast.error(
        err instanceof ApiError ? err.message : 'Could not merge code snippets.',
      );
    }
  };

  const applyBodyReplacement = async (
    nextBody: string,
    successMessage: string,
  ) => {
    if (!file || preContent === null) return;
    const payloadText =
      mode === 'full_text'
        ? formatExtractedTextWithImages(
            nextBody,
            parsedPreContent && parsedPreContent.parseOk
              ? parsedPreContent.images
              : [],
          )
        : nextBody;

    setReplacingText(true);
    try {
      const prevPayload = preContent;
      await filesApi.editContent(fileId, mode, payloadText);
      setLastBeforeReplace({ mode, payload: prevPayload });
      await refresh();
      void queryClient.invalidateQueries({
        queryKey: queryKeys.refinement(fileId, mode),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.versions(fileId, mode),
      });
      await mutedLines.reload();
      toast.success(successMessage);
    } catch (err) {
      toast.error(
        err instanceof ApiError ? err.message : 'Could not update document text.',
      );
    } finally {
      setReplacingText(false);
    }
  };

  const handleReplaceCurrent = async (
    match: DocumentTextMatch,
    replacement: string,
  ) => {
    const nextBody = replaceSingleMatch(activeEditableBody, match, replacement);
    await applyBodyReplacement(nextBody, 'Replaced 1 occurrence.');
  };

  const handleReplaceAll = async (
    matches: DocumentTextMatch[],
    replacement: string,
  ) => {
    if (matches.length === 0) return;
    const nextBody = replaceAllDocumentMatches(
      activeEditableBody,
      matches,
      replacement,
    );
    await applyBodyReplacement(
      nextBody,
      `Replaced ${matches.length} occurrence${matches.length === 1 ? '' : 's'}.`,
    );
  };

  const handleUndoReplace = async () => {
    if (!lastBeforeReplace || lastBeforeReplace.mode !== mode) return;
    const targetPayload = lastBeforeReplace.payload;
    setReplacingText(true);
    try {
      await filesApi.editContent(fileId, mode, targetPayload);
      setLastBeforeReplace(null);
      await refresh();
      void queryClient.invalidateQueries({
        queryKey: queryKeys.refinement(fileId, mode),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.versions(fileId, mode),
      });
      await mutedLines.reload();
      toast.success('Reverted last replace.');
    } catch (err) {
      toast.error(
        err instanceof ApiError ? err.message : 'Could not revert replacement.',
      );
    } finally {
      setReplacingText(false);
    }
  };

  const handleAiRewrite = async (params: {
    selection: string;
    instruction: string;
    contextBefore: string;
    contextAfter: string;
  }) => {
    const res = await rewriteSelectionMutation.mutateAsync({
      mode,
      selection: params.selection,
      instruction: params.instruction,
      context_before: params.contextBefore,
      context_after: params.contextAfter,
    });
    return res.rewritten;
  };

  /** Play audio this mode already has — no regeneration. */
  const handlePlay = async () => {
    if (!file || !existingAudio) return;
    await loadAudio({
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
    pendingAudioModeRef.current = mode;
    liveStartedJobRef.current = null;
    userInitiatedLiveRef.current = true;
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
      pendingAudioModeRef.current = null;
      userInitiatedLiveRef.current = false;
      setBusyMode(null);
      toast.error(
        err instanceof ApiError ? err.message : 'Couldn’t make the audio. Try again.',
      );
    }
  };

  const content = file ? contentFor(file, mode) : null;
  const docStats = useMemo(
    () => computeDocStats(content, file?.page_count),
    [content, file?.page_count],
  );

  const setDocumentOutline = useDocumentOutlineStore((s) => s.setDocumentOutline);
  const clearDocumentOutline = useDocumentOutlineStore((s) => s.clearDocumentOutline);
  const setActiveHeading = useDocumentOutlineStore((s) => s.setActiveHeading);
  const manualOutlineLockUntilRef = useRef<number>(0);

  const scrollToHeading = useCallback(
    (headingText: string): boolean => {
      const container = document.getElementById('document-reading-card');
      if (!container) return false;

      const targetNorm = normalizeHeadingText(headingText);
      if (!targetNorm) return false;

      const currentItems = useDocumentOutlineStore.getState().items;
      const headings = collectDocumentHeadings(container, currentItems);
      const match =
        headings.find((entry) => normalizeHeadingText(entry.title) === targetNorm) ??
        headings.find((entry) => {
          const entryNorm = normalizeHeadingText(entry.title);
          return entryNorm.includes(targetNorm) || targetNorm.includes(entryNorm);
        });

      const node = match?.element;
      if (!node) return false;

      manualOutlineLockUntilRef.current = Date.now() + 800;
      setActiveHeading(match.title);

      const block =
        (node.closest('[data-mutable-block]') as HTMLElement | null) || node;
      const top = block.getBoundingClientRect().top + window.scrollY - 150;
      window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });

      const highlighted: HTMLElement[] = [block];
      // Also highlight up to 2 body blocks directly below the matched heading
      let sib = block.nextElementSibling as HTMLElement | null;
      let count = 0;
      while (sib && count < 2 && !sib.querySelector('h1, h2, h3, h4')) {
        highlighted.push(sib);
        sib = sib.nextElementSibling as HTMLElement | null;
        count += 1;
      }
      highlighted.forEach((el) => {
        el.classList.add(
          'transition-all',
          'duration-500',
          'bg-blue-wash/75',
          'ring-2',
          'ring-blue/35',
          'rounded-md',
        );
      });
      window.setTimeout(() => {
        highlighted.forEach((el) => {
          el.classList.remove(
            'bg-blue-wash/75',
            'ring-2',
            'ring-blue/35',
            'rounded-md',
          );
        });
      }, 2800);
      return true;
    },
    [setActiveHeading],
  );

  const highlightAndScroll = useCallback((el: HTMLElement) => {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add(
      'transition-all',
      'duration-500',
      'bg-blue-wash/75',
      'ring-2',
      'ring-blue/35',
      'rounded-md',
    );
    window.setTimeout(() => {
      el.classList.remove(
        'bg-blue-wash/75',
        'ring-2',
        'ring-blue/35',
        'rounded-md',
      );
    }, 2800);
  }, []);

  const handleCitationJump = useCallback(
    (cite: string) => {
      const clean = cite.trim();
      if (!clean) return;

      const needsModeSwitch = mode !== 'full_text';
      if (needsModeSwitch) {
        setMode('full_text');
      }
      const delayMs = needsModeSwitch ? 200 : 60;

      const figMatch = clean.match(/(?:diagram|figure|image|visual)\s*#?\s*(\d+)/i);
      if (figMatch) {
        window.setTimeout(() => {
          const card =
            document.getElementById(`diagram-inline-${figMatch[1]}`) ||
            document.querySelector('[data-visual-card]');
          if (card instanceof HTMLElement) {
            highlightAndScroll(card);
          }
        }, delayMs);
        return;
      }

      const pageMatch = clean.match(/(?:page|slide|p\.?)\s*#?\s*(\d+)/i);
      const parsedPage = pageMatch ? Number.parseInt(pageMatch[1] ?? '', 10) : NaN;
      const explicitPage = !Number.isNaN(parsedPage) && parsedPage >= 1 ? parsedPage : undefined;

      const headingMatch = clean.match(/(?:heading|section)\s*:\s*([^\]]+)/i);
      const headingCandidate = (
        headingMatch?.[1] ??
        clean
          .replace(/^[\[\s]+|[\]\s]+$/g, '')
          .replace(/\s*\(?(?:page|slide|p\.?)\s*#?\s*\d+\)?$/i, '')
      ).trim();

      const searchTerm =
        headingCandidate && !/^(?:page|slide|p\.?)\s*#?\s*\d+$/i.test(headingCandidate)
          ? headingCandidate
          : undefined;

      window.setTimeout(() => {
        if (searchTerm) {
          if (scrollToHeading(searchTerm)) return;
          const container = document.getElementById('document-reading-card');
          if (container) {
            const target = searchTerm.toLowerCase();
            const candidates = Array.from(
              container.querySelectorAll('[data-mutable-block], p, li, td'),
            );
            for (const el of candidates) {
              const t = (el.textContent || '').trim().toLowerCase();
              if (t && t.includes(target) && el instanceof HTMLElement) {
                highlightAndScroll(el);
                return;
              }
            }

            // Fallback: word-overlap match inside extracted full text
            const words = target
              .replace(/[^a-z0-9\s]/g, ' ')
              .split(/\s+/)
              .filter((w) => w.length >= 3);
            if (words.length >= 2) {
              let bestEl: HTMLElement | null = null;
              let bestScore = 0;
              for (const el of candidates) {
                if (!(el instanceof HTMLElement)) continue;
                const t = (el.textContent || '').trim().toLowerCase();
                if (!t) continue;
                const hits = words.filter((w) => t.includes(w)).length;
                const score = hits / words.length;
                if (hits >= 2 && score > bestScore) {
                  bestScore = score;
                  bestEl = el;
                }
              }
              if (bestEl) {
                highlightAndScroll(bestEl);
                return;
              }
            }
          }
          toast.info(`Switched to Full Text to locate "${searchTerm}".`);
        } else if (explicitPage !== undefined) {
          toast.info(`Showing extracted Full Text (citation refers to page ${explicitPage}).`);
        } else {
          const fallback = document.querySelector('[data-visual-card]');
          if (fallback instanceof HTMLElement) {
            highlightAndScroll(fallback);
          }
        }
      }, delayMs);
    },
    [highlightAndScroll, mode, scrollToHeading],
  );

  const handleAddHighlight = useCallback(
    async ({
      quote,
      note,
      color,
      blockLine,
    }: {
      quote: string;
      note: string;
      color: NoteColor;
      blockLine?: number;
    }) => {
      const trimmedNote = note.trim();
      const normQuote = normalizeHighlightText(quote);
      const existing = studyNotes.find(
        (n) =>
          n.mode === mode &&
          normalizeHighlightText(n.quote) === normQuote &&
          (n.block_line === (blockLine ?? null) || n.block_line === null || blockLine === undefined),
      );

      try {
        if (existing) {
          if (!trimmedNote) {
            await updateStudyNoteMutation.mutateAsync({
              noteId: existing.id,
              payload: { color },
            });
            toast.success('Highlight color updated.');
            return;
          }
          if (!isSavedStudyNote(existing)) {
            await updateStudyNoteMutation.mutateAsync({
              noteId: existing.id,
              payload: { note: trimmedNote, color },
            });
            toast.success('Note saved to Notes.');
            return;
          }
        }

        await addStudyNoteMutation.mutateAsync({
          mode,
          quote,
          note: trimmedNote,
          color,
          block_line: blockLine ?? null,
        });
        toast.success(trimmedNote ? 'Note saved to Notes.' : 'Passage highlighted.');
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : 'Could not save highlight.');
      }
    },
    [addStudyNoteMutation, mode, studyNotes, updateStudyNoteMutation],
  );

  const handleUpdateHighlight = useCallback(
    async (noteId: string, payload: { note?: string; color?: NoteColor }) => {
      try {
        await updateStudyNoteMutation.mutateAsync({ noteId, payload });
        toast.success(payload.note !== undefined ? 'Note saved to Notes.' : 'Highlight color updated.');
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : 'Could not update highlight.');
      }
    },
    [updateStudyNoteMutation],
  );

  const handleDeleteHighlight = useCallback(
    async (noteId: string) => {
      try {
        await deleteStudyNoteMutation.mutateAsync(noteId);
        toast.success('Highlight removed.');
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : 'Could not remove highlight.');
      }
    },
    [deleteStudyNoteMutation],
  );

  const handleClickHighlight = useCallback((note: StudyNote) => {
    setEditingNoteId(note.id);
    setIsNotesOpen(true);
  }, []);

  const handleJumpToNote = useCallback(
    (note: StudyNote) => {
      setIsNotesOpen(false);
      const needsModeSwitch = mode !== note.mode;
      if (needsModeSwitch) {
        setMode(note.mode);
      }
      const delayMs = needsModeSwitch ? 200 : 60;
      window.setTimeout(() => {
        const container = document.getElementById('document-reading-card');
        if (!container) return;

        const escapedId =
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(note.id)
            : note.id.replace(/["\\]/g, '');
        const byHighlight = container.querySelector<HTMLElement>(
          `[data-highlight-id="${escapedId}"]`,
        );
        if (byHighlight) {
          highlightAndScroll(byHighlight);
          return;
        }

        if (note.block_line !== null && note.block_line !== undefined) {
          const byLine = container.querySelector<HTMLElement>(
            `[data-mutable-block][data-start-line="${note.block_line}"]`,
          );
          if (byLine) {
            highlightAndScroll(byLine);
            return;
          }
        }

        const needle = note.quote.trim().toLowerCase();
        if (needle) {
          const candidates = container.querySelectorAll<HTMLElement>(
            '[data-mutable-block], p, li, td',
          );
          for (const el of candidates) {
            if ((el.textContent || '').toLowerCase().includes(needle)) {
              highlightAndScroll(el);
              return;
            }
          }
        }
      }, delayMs);
    },
    [highlightAndScroll, mode],
  );

  useEffect(() => {
    if (!displayPopoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        displayPopoverRef.current &&
        !displayPopoverRef.current.contains(e.target as Node)
      ) {
        setDisplayPopoverOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [displayPopoverOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (useLockStore.getState().locked) return;
      // Never hijack shortcuts when any modal dialog (Diagram Studio, Study Pack,
      // Podcast, Version History, Study Notes, Command Palette, Shortcuts, Tour) is open.
      if (
        typeof document !== 'undefined' &&
        document.querySelector('[role="dialog"][aria-modal="true"]')
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        const key = e.key.toLowerCase();
        if (key === 'f' || key === 'h') {
          if (
            isEditingAny ||
            isStudyPackOpen ||
            isConceptMapOpen ||
            isPodcastOpen ||
            discardThen !== null ||
            preContent === null
          ) {
            return;
          }
          e.preventDefault();
          if (key === 'f') {
            if (findOpen) {
              setFindOpen(false);
            } else {
              openDocumentFind(false);
            }
          } else {
            openDocumentFind(true);
          }
          return;
        }
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (isEditingAny) return;
      if (e.key === 'Escape') {
        if (findOpen) {
          e.preventDefault();
          setFindOpen(false);
          return;
        }
        if (displayPopoverOpen) {
          setDisplayPopoverOpen(false);
          return;
        }
      }
      if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        setIsSplitView((v) => !v);
      } else if (e.key === 'c' || e.key === 'C') {
        e.preventDefault();
        setIsChatOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isEditingAny,
    isStudyPackOpen,
    isConceptMapOpen,
    isPodcastOpen,
    discardThen,
    preContent,
    findOpen,
    displayPopoverOpen,
    openDocumentFind,
  ]);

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
  }, [file, docStats, clearDocumentOutline, setDocumentOutline, scrollToHeading]);

  // Register context-aware document actions for Ctrl+K (`CommandPaletteModal`).
  const activeFilename = file?.original_filename ?? '';
  const hasActiveText = Boolean(preContent && preContent.trim().length > 0);
  const canUseStudyAi = tier !== 'D' && tier !== 'BELOW_MIN';
  useEffect(() => {
    if (!file) {
      useDocumentActionsStore.getState().setActive(null);
      return;
    }
    useDocumentActionsStore.getState().setActive({
      fileId,
      filename: activeFilename,
      mode,
      isSplitView,
      canUseAi: canUseStudyAi,
      canExport: hasActiveText,
      toggleSplitView: () => setIsSplitView((v) => !v),
      toggleCopilot: () => setIsChatOpen((v) => !v),
      openDiagramStudio: () => setIsConceptMapOpen(true),
      openStudyPack: () => setIsStudyPackOpen(true),
      openPodcast: () => setIsPodcastOpen(true),
      openStudyNotes: () => setIsNotesOpen(true),
      openVersionHistory: () => setIsHistoryOpen(true),
      exportDocx: () => {
        void downloadDocx(fileId, activeFilename, mode).catch((err) => {
          toast.error(err instanceof ApiError ? err.message : 'Word export failed.');
        });
      },
    });
    return () => {
      useDocumentActionsStore.getState().setActive(null);
    };
  }, [
    file,
    fileId,
    activeFilename,
    mode,
    isSplitView,
    canUseStudyAi,
    hasActiveText,
  ]);

  useEffect(() => {
    if (!docStats || docStats.items.length === 0 || isEditingAny) return;
    let rafId = 0;

    const measure = () => {
      rafId = 0;
      if (Date.now() < manualOutlineLockUntilRef.current) return;
      const container = document.getElementById('document-reading-card');
      if (!container) return;

      const headings = collectDocumentHeadings(container, docStats.items);
      if (headings.length === 0) return;

      const entries = headings.map((h) => ({
        title: h.title,
        top: h.element.getBoundingClientRect().top,
      }));
      const viewportHeight = window.innerHeight || 900;
      const atBottom =
        viewportHeight + window.scrollY >= document.documentElement.scrollHeight - 24;
      const nextActive = pickActiveHeadingByScroll(entries, {
        anchorY: 180,
        scrollY: window.scrollY,
        atBottom,
        viewportHeight,
      });

      if (
        nextActive &&
        nextActive !== useDocumentOutlineStore.getState().activeHeading
      ) {
        setActiveHeading(nextActive);
      }
    };

    const scheduleMeasure = () => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(measure);
    };

    scheduleMeasure();
    window.addEventListener('scroll', scheduleMeasure, { passive: true });
    window.addEventListener('resize', scheduleMeasure, { passive: true });
    return () => {
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', scheduleMeasure);
      window.removeEventListener('resize', scheduleMeasure);
    };
  }, [content, mode, docStats, isEditingAny, isSplitView, setActiveHeading]);

  const restoredScrollKeyRef = useRef<string | null>(null);
  const scrollRestoreDoneRef = useRef(false);

  useEffect(() => {
    if (!file || content === null || isEditingAny) return;
    const key = `${fileId}:${mode}`;
    if (restoredScrollKeyRef.current === key) return;
    const targetY = getSavedScrollY(fileId, mode);
    if (targetY <= 0) {
      restoredScrollKeyRef.current = key;
      window.scrollTo({ top: 0, behavior: 'auto' });
      scrollRestoreDoneRef.current = true;
      return;
    }
    scrollRestoreDoneRef.current = false;
    let applied = false;
    const rafId = window.requestAnimationFrame(() => {
      applied = true;
      restoredScrollKeyRef.current = key;
      window.scrollTo({ top: targetY, behavior: 'auto' });
      scrollRestoreDoneRef.current = true;
    });
    return () => {
      if (!applied) window.cancelAnimationFrame(rafId);
    };
  }, [file, fileId, mode, content, isEditingAny]);

  useEffect(() => {
    if (!file || content === null || isEditingAny) return;
    let timer: number | undefined;
    const flushScroll = () => {
      if (!scrollRestoreDoneRef.current) return;
      saveScrollY(fileId, mode, window.scrollY);
    };
    const onScroll = () => {
      scrollRestoreDoneRef.current = true;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(flushScroll, 150);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (timer !== undefined) window.clearTimeout(timer);
      flushScroll();
    };
  }, [file, fileId, mode, content, isEditingAny]);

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
    tier && tier !== 'BELOW_MIN' ? `Tier ${tier}` : null,
  ].filter(Boolean);

  const staleReason =
    mode === 'summarize'
      ? summaryStaleReason(file)
      : mode === 'explain'
        ? explanationStaleReason(file)
        : null;
  const stale = staleReason !== null;
  const isAudioStale = Boolean(
    existingAudio && file.audio_stale_modes?.includes(mode),
  );
  const showStaleBanner = stale && !staleDismissed;
  const showAudioStaleBanner = isAudioStale && !audioStaleDismissed;
  const imagePromptVisible =
    !job.isRunning &&
    ((canEnrichWithImages(file, tier) && !imagesSkipped) || reanalyzeOpen);

  return (
    <div className="mx-auto w-full max-w-app px-5 py-5 sm:px-8 sm:py-6 lg:px-10">
      <header className="rounded-xl border-[1.5px] border-line bg-card p-4 sm:p-5 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-h1 font-bold text-ink">
              {file.original_filename}
            </h2>
            <p className="mt-1 text-caption text-muted">{meta.join(' · ')}</p>
          </div>
          {file.status === 'FAILED' && <StatusChip status={file.status} />}
        </div>

        {mode === 'full_text' && (mutedLines.muted.size > 0 || mutedLines.mutedPhrases.size > 0) && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
            <Chip tone="amber">
              <VolumeX className="size-3.5" aria-hidden="true" />
              <span className="tabular">
                {mutedLines.muted.size + mutedLines.mutedPhrases.size}
              </span>{' '}
              muted {(mutedLines.muted.size + mutedLines.mutedPhrases.size) === 1 ? 'passage' : 'passages'}
            </Chip>
          </div>
        )}

        <div className="mt-4">
          <PipelineStepper
            file={file}
            tier={tier}
            mode={mode}
            hasAudio={Boolean(existingAudio)}
            isAudioStale={isAudioStale}
            onCancel={handleCancelJob}
            isCancelling={cancellingJob}
            liveReadyChunks={visibleLiveStatus?.chunks.length ?? 0}
            onListenLive={() => {
              if (!visibleLiveStatus || visibleLiveStatus.chunks.length === 0) return;
              liveStartedJobRef.current = visibleLiveStatus.job_id ?? 'active';
              void startLiveAudio({
                fileId,
                filename: file.original_filename,
                mode: visibleLiveStatus.mode,
                status: visibleLiveStatus,
                autoPlay: true,
              });
            }}
            onJumpToImages={() => {
              if (!includesImageContent(file) && canEnrichWithImages(file, tier)) {
                handleOpenImagePicker();
                return;
              }
              if (mode !== 'full_text') {
                setMode('full_text');
              }
              setTimeout(() => {
                const firstDiagram =
                  document.querySelector('[data-visual-card]') ||
                  document.getElementById('diagram-inline-1') ||
                  document.getElementById(IMAGES_SECTION_ID);
                if (firstDiagram) {
                  firstDiagram.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  firstDiagram.classList.add('ring-2', 'ring-blue', 'transition-all');
                  setTimeout(() => firstDiagram.classList.remove('ring-2', 'ring-blue'), 2000);
                }
              }, mode !== 'full_text' ? 180 : 20);
            }}
            jobProgress={jobProgress}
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

      <div className="mt-7 empty:mt-0">
        <ImageAnalysisCard
          file={file}
          tier={tier}
          isRunning={job.isRunning}
          jobProgress={jobProgress}
          onAnalyze={(selected, reanalyze) => {
            setReanalyzeOpen(false);
            setImagePickerOpen(false);
            void handleAnalyze(selected, reanalyze);
          }}
          onSkip={() => {
            skipImages();
            setImagePickerOpen(false);
          }}
          skipped={imagesSkipped}
          reanalyzeOpen={reanalyzeOpen}
          onCancelReanalyze={() => {
            setReanalyzeOpen(false);
            setImagePickerOpen(false);
          }}
          pickerOpen={imagePickerOpen}
          onPickerOpenChange={setImagePickerOpen}
          pickerSession={pickerSession}
          onJumpToImages={() => {
            const target =
              document.getElementById('diagram-inline-1') ||
              document.querySelector('[data-visual-card]');
            target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }}
        />
      </div>

      {file.status === 'FAILED' && file.embedded_image_count === 0 ? (
        <ErrorState
          className="mt-8"
          title="We couldn’t process this file"
          description={file.error_message ?? undefined}
          action={<Button onClick={() => void handleAnalyze()}>Try again</Button>}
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

              `top-[calc(3.5rem+var(--desktop-tb-h,0px))]` clears both the
              desktop custom titlebar (`--desktop-tb-h`, 32px in Tauri) and the
              sticky Navbar (`h-14` = 3.5rem); the negative margin plus matching
              padding lets the background bleed to the container edges so text
              does not slide visibly under a half-width strip. */}
          <div
            className={cn(
              '-mx-4 mt-8 border-b-[1.5px] border-line bg-paper/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6',
              !isEditingAny && 'sticky top-[calc(3.5rem+var(--desktop-tb-h,0px))] z-10',
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
              <div className="flex flex-wrap items-center gap-1.5 rounded-full border border-line bg-paper-alt p-1">
                {MODES.map(({ mode: m, label }) => {
                  const disabled = m === 'explain' && !canExplain(tier);
                  const active = mode === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      onClick={() => !disabled && switchMode(m)}
                      disabled={disabled}
                      title={disabled ? 'Explain needs Tier A, B, or C' : undefined}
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
                  {/* Group 1: Read & View (Aa Display Popover + Split View) */}
                  <div className="relative" ref={displayPopoverRef}>
                    <Button
                      variant={displayPopoverOpen ? 'primary' : 'secondary'}
                      size="sm"
                      leadingIcon={<Type className="size-3.5" aria-hidden="true" />}
                      onClick={() => setDisplayPopoverOpen((v) => !v)}
                      title="Reading style, text size, line spacing, font & width"
                      aria-expanded={displayPopoverOpen}
                    >
                      Aa
                    </Button>

                    {displayPopoverOpen && (
                      <div className="absolute left-0 top-full z-30 mt-2 w-72 rounded-xl border-[1.5px] border-line bg-card p-3.5 shadow-xl">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                          Reading Display
                        </p>

                        <div className="mt-2.5 space-y-3 text-xs">
                          <div>
                            <p className="mb-1 text-[11px] font-semibold text-ink">Style</p>
                            <div className="grid grid-cols-3 gap-1">
                              {(
                                [
                                  { id: 'standard', label: 'Standard' },
                                  { id: 'bionic', label: 'Bionic' },
                                  { id: 'dyslexic', label: 'Dyslexic' },
                                ] as { id: ReadingMode; label: string }[]
                              ).map((opt) => (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => setPref('readingMode', opt.id)}
                                  className={cn(
                                    'rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors',
                                    readingMode === opt.id
                                      ? 'border-blue bg-blue text-white'
                                      : 'border-line bg-paper-alt text-ink hover:border-blue/40',
                                  )}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div>
                            <p className="mb-1 text-[11px] font-semibold text-ink">Text Size</p>
                            <div className="grid grid-cols-4 gap-1">
                              {(['S', 'M', 'L', 'XL'] as ReadingSize[]).map((sz) => (
                                <button
                                  key={sz}
                                  type="button"
                                  onClick={() => setPref('readingSize', sz)}
                                  className={cn(
                                    'rounded-md border py-1 text-[11px] font-semibold transition-colors',
                                    readingSize === sz
                                      ? 'border-blue bg-blue text-white'
                                      : 'border-line bg-paper-alt text-ink hover:border-blue/40',
                                  )}
                                >
                                  {sz}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div>
                            <p className="mb-1 text-[11px] font-semibold text-ink">Line Spacing</p>
                            <div className="grid grid-cols-3 gap-1">
                              {(
                                [
                                  { id: '1.0', label: 'Compact' },
                                  { id: '1.5', label: 'Relaxed' },
                                  { id: '2.0', label: 'Spacious' },
                                ] as { id: LineSpacing; label: string }[]
                              ).map((sp) => (
                                <button
                                  key={sp.id}
                                  type="button"
                                  onClick={() => setPref('lineSpacing', sp.id)}
                                  className={cn(
                                    'rounded-md border py-1 text-[11px] font-semibold transition-colors',
                                    lineSpacing === sp.id
                                      ? 'border-blue bg-blue text-white'
                                      : 'border-line bg-paper-alt text-ink hover:border-blue/40',
                                  )}
                                >
                                  {sp.label}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div>
                            <p className="mb-1 text-[11px] font-semibold text-ink">Font &amp; Width</p>
                            <div className="grid grid-cols-2 gap-1">
                              {(
                                [
                                  { id: 'sans', label: 'Sans' },
                                  { id: 'serif', label: 'Serif' },
                                ] as { id: ReadingFont; label: string }[]
                              ).map((fn) => (
                                <button
                                  key={fn.id}
                                  type="button"
                                  onClick={() => setPref('readingFont', fn.id)}
                                  className={cn(
                                    'rounded-md border py-1 text-[11px] font-semibold transition-colors',
                                    readingFont === fn.id
                                      ? 'border-blue bg-blue text-white'
                                      : 'border-line bg-paper-alt text-ink hover:border-blue/40',
                                  )}
                                >
                                  {fn.label}
                                </button>
                              ))}
                              {(
                                [
                                  { id: 'focused', label: 'Focused' },
                                  { id: 'wide', label: 'Wide' },
                                ] as { id: ReadingWidth; label: string }[]
                              ).map((wd) => (
                                <button
                                  key={wd.id}
                                  type="button"
                                  onClick={() => setPref('readingWidth', wd.id)}
                                  className={cn(
                                    'rounded-md border py-1 text-[11px] font-semibold transition-colors',
                                    readingWidth === wd.id
                                      ? 'border-blue bg-blue text-white'
                                      : 'border-line bg-paper-alt text-ink hover:border-blue/40',
                                  )}
                                >
                                  {wd.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  <Button
                    variant={isSplitView ? 'primary' : 'secondary'}
                    size="sm"
                    leadingIcon={<Columns2 className="size-3.5" />}
                    onClick={() => setIsSplitView((v) => !v)}
                    title="Side-by-side original document vs reader (Shortcut: S)"
                  >
                    {isSplitView ? 'Split On' : 'Split View'}
                  </Button>

                  <div className="mx-1 h-5 w-px bg-line" aria-hidden="true" />

                  {/* Group 2: Audio Playback & Up Next Queue */}
                  {existingAudio ? (
                    <>
                      <Button
                        variant="primary"
                        size="sm"
                        leadingIcon={<Play className="size-4" aria-hidden="true" />}
                        onClick={handlePlay}
                      >
                        Play
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        leadingIcon={<ListPlus className="size-3.5" aria-hidden="true" />}
                        onClick={() => {
                          const added = enqueueAudio({
                            fileId,
                            filename: file.original_filename,
                            mode,
                            durationSeconds: existingAudio.duration_seconds,
                          });
                          toast[added ? 'success' : 'info'](
                            added
                              ? `Added “${file.original_filename}” (${mode}) to Up Next.`
                              : 'Already queued in Up Next.',
                          );
                        }}
                        title="Add this track to your Up Next listening queue"
                      >
                        + Queue
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        leadingIcon={<Headphones className="size-4" aria-hidden="true" />}
                        loading={busyMode === mode}
                        disabled={busyMode === mode}
                        onClick={handleListen}
                        title="Regenerate narration or create AI study podcast"
                      >
                        Listen
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="primary"
                      size="sm"
                      leadingIcon={<Headphones className="size-4" aria-hidden="true" />}
                      loading={busyMode === mode}
                      onClick={handleListen}
                    >
                      Listen
                    </Button>
                  )}

                  <div className="mx-1 h-5 w-px bg-line" aria-hidden="true" />

                  {/* Group 3: Study Intelligence Studio */}
                  <Button
                    variant="secondary"
                    size="sm"
                    leadingIcon={<Layers className="size-3.5 text-sunny-ink" aria-hidden="true" />}
                    onClick={() => setIsStudyPackOpen(true)}
                  >
                    Study Pack
                  </Button>

                  <Button
                    variant="secondary"
                    size="sm"
                    leadingIcon={<Network className="size-3.5 text-blue-ink" aria-hidden="true" />}
                    onClick={() => setIsConceptMapOpen(true)}
                    title="Open interactive Diagram Studio"
                  >
                    Diagram Studio
                  </Button>

                  <Button
                    variant="secondary"
                    size="sm"
                    leadingIcon={<StickyNote className="size-3.5 text-amber-ink" aria-hidden="true" />}
                    onClick={() => setIsNotesOpen(true)}
                    title="Open study notes & audio bookmarks"
                  >
                    <span>Notes</span>
                    {savedNotesCount > 0 && (
                      <span className="ml-1.5 rounded-full bg-sunny-wash px-1.5 py-0.5 text-[10px] font-semibold text-amber-ink">
                        {savedNotesCount}
                      </span>
                    )}
                  </Button>

                  <div className="mx-1 h-5 w-px bg-line" aria-hidden="true" />

                  {/* Group 4: Find, Full-Text Structure Toggle, Edit, History & Export */}
                  {mode === 'full_text' && hasRawDiff && !isEditingAny && (
                    <div
                      role="group"
                      aria-label="Full text formatting view"
                      className="inline-flex items-center rounded-lg border border-line bg-paper-alt p-0.5 text-[11px] font-semibold"
                    >
                      <button
                        type="button"
                        onClick={() => setFullTextStyle('unified')}
                        title="Clean unified headings, lists, and spacing (decorative symbols removed)"
                        className={cn(
                          'rounded-md px-2 py-1 transition-colors',
                          fullTextStyle === 'unified'
                            ? 'bg-card text-blue-ink shadow-2xs'
                            : 'text-muted hover:text-ink',
                        )}
                      >
                        Unified
                      </button>
                      <button
                        type="button"
                        onClick={() => setFullTextStyle('original')}
                        title="Exact text & symbols as extracted from the source file"
                        className={cn(
                          'rounded-md px-2 py-1 transition-colors',
                          fullTextStyle === 'original'
                            ? 'bg-card text-ink shadow-2xs'
                            : 'text-muted hover:text-ink',
                        )}
                      >
                        Original
                      </button>
                    </div>
                  )}
                  <Button
                    variant={findOpen ? 'secondary' : 'ghost'}
                    size="sm"
                    disabled={isEditingAny}
                    leadingIcon={<Search className="size-4" aria-hidden="true" />}
                    onClick={() => (findOpen ? setFindOpen(false) : openDocumentFind(false))}
                    title="Find & replace in document text (Ctrl+F / Ctrl+H)"
                  >
                    Find
                  </Button>
                  <Button
                    variant={isEditingAny ? 'secondary' : 'ghost'}
                    size="sm"
                    leadingIcon={<Pencil className="size-4" aria-hidden="true" />}
                    onClick={() =>
                      isEditingAny
                        ? guardEditing(closeEditorState)
                        : (() => {
                            setEditingSection(null);
                            setEditing(true);
                          })()
                    }
                  >
                    <span>{editingSection ? 'Editing section' : editing ? 'Editing' : 'Edit'}</span>
                    {isEditingAny && unsavedEdits && (
                      <span className="ml-1.5 rounded-full bg-sunny-wash px-1.5 py-0.5 text-[10px] font-semibold text-amber-ink">
                        Unsaved
                      </span>
                    )}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    leadingIcon={<History className="size-4" aria-hidden="true" />}
                    onClick={() =>
                      guardEditing(() => {
                        closeEditorState();
                        setIsHistoryOpen(true);
                      })
                    }
                    title="View edit & refinement version history with word diffs"
                  >
                    History
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    leadingIcon={<Copy className="size-4" aria-hidden="true" />}
                    onClick={() => {
                      void exportApi
                        .clipboardPayload(fileId, mode)
                        .then((payload) => writeRichClipboardPayload(payload))
                        .catch(() =>
                          copyFormattedForWord(
                            formatDocumentForClipboard(content, mode === 'full_text'),
                          ),
                        )
                        .then(() =>
                          toast.success('Copied with Word formatting & diagrams.'),
                        )
                        .catch(() => toast.error('Clipboard access denied.'));
                    }}
                    title="Copy document with full Word formatting & inline images"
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
            </div>

            {content !== null && !isEditingAny && (
              <DocumentFindReplaceBar
                open={findOpen}
                sourceText={activeEditableBody}
                containerId="document-reading-card"
                query={findQuery}
                onQueryChange={setFindQuery}
                replaceText={replaceQuery}
                onReplaceTextChange={setReplaceQuery}
                focusSignal={findFocusSignal}
                focusReplaceSignal={replaceFocusSignal}
                replacing={replacingText}
                canUndo={Boolean(lastBeforeReplace && lastBeforeReplace.mode === mode)}
                onReplaceCurrent={handleReplaceCurrent}
                onReplaceAll={handleReplaceAll}
                onUndoReplace={handleUndoReplace}
                onClose={() => setFindOpen(false)}
              />
            )}
          </div>

          <div className="mt-4 space-y-3 empty:hidden">
            <ProvenanceBadge
              file={file}
              tier={tier}
              imagePromptVisible={imagePromptVisible}
              isAnalyzing={job.isRunning}
              onAnalyze={handleOpenImagePicker}
            />
            {mode === 'full_text' && file.math_notation_warning && (
              <div className="rounded-xl border border-sunny/45 bg-sunny-wash/60 px-4 py-2.5 text-caption text-amber-ink">
                <span className="font-semibold">Math notation note: </span>
                {file.math_notation_warning}
              </div>
            )}
            {showStaleBanner && staleReason && (
              <StaleWarning
                kind={mode === 'summarize' ? 'summary' : 'explanation'}
                reason={staleReason}
                regenerating={busyMode === mode}
                onRegenerate={() => handleGenerate(mode)}
                onDismiss={dismissStale}
              />
            )}
            {showAudioStaleBanner && (
              <AudioStaleWarning
                regenerating={busyMode === mode}
                onRegenerate={() => void handleRegenerate()}
                onDismiss={dismissAudioStale}
              />
            )}
          </div>

          {(mode === 'summarize' || mode === 'explain') && (
            <UnderstandingConfigPanel
              key={`${file.id}:${mode}`}
              mode={mode}
              hasContent={content !== null}
              isLoading={busyMode === mode}
              pageCount={file.page_count}
              extractedHeadings={extractedHeadings}
              onGenerate={(opts) => handleGenerate(mode, opts)}
              onSummarizeOptionsChange={setActiveSummarizeOpts}
              onExplainOptionsChange={setActiveExplainOpts}
            />
          )}

          {/* `key` on the mode so switching tabs replays the entrance — the text
              genuinely changed, and a silent swap reads as if nothing happened.
              A CSS animation rather than a motion wrapper, so no residual
              transform is left to break the sticky bar above. */}
          <div className={cn('mt-4 grid gap-6 items-start', isSplitView ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1')}>
            {isSplitView && (
              <Card
                className={cn(
                  'sticky flex h-[780px] flex-col p-3 shadow-sm border-[1.5px] border-blue/20 rounded-md overflow-hidden transition-[top] duration-150',
                  findOpen ? 'top-44' : 'top-32',
                )}
              >
                <OriginalDocumentViewer
                  fileId={fileId}
                  filename={file.original_filename}
                  extractedText={file.extracted_text || ''}
                  fileType={file.file_type}
                  jumpToPageRequest={null}
                />
              </Card>
            )}

            <Card
              id="document-reading-card"
              key={mode}
              className={cn(
                'animate-rise mt-0 p-5 sm:p-8 transition-colors',
                editing && 'border-blue/40 ring-1 ring-blue/20',
              )}
            >
            {/* Live text wins over the empty state while a job runs: there is
                something real to read, so showing "No summary yet" beside it
                would be both wrong and disheartening. */}
            {streamedText ? (
              <div>
                <MarkdownView streaming>{streamedText}</MarkdownView>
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
              (() => {
                const parsedFull =
                  mode === 'full_text' ? parseExtractedText(content) : null;
                return (
                  <RichEditor
                    key={`${mode}:${file.updated_at ?? ''}`}
                    seamless
                    documentHeading={mode === 'full_text' ? 'Document text' : undefined}
                    initialText={
                      parsedFull && parsedFull.parseOk ? parsedFull.body : content
                    }
                    embeddedImages={
                      parsedFull && parsedFull.parseOk ? parsedFull.images : undefined
                    }
                    imageAnchors={
                      mode === 'full_text' ? embeddedImagesData?.images : undefined
                    }
                    pageCount={file.page_count}
                    fileId={file.id}
                    mode={mode}
                    canAiRewrite={canExplain(tier)}
                    onAiRewrite={handleAiRewrite}
                    saving={savingEdit}
                    onSave={handleSaveEdit}
                    onCancel={() => guardEditing(closeEditorState)}
                    onDirtyChange={setUnsavedEdits}
                  />
                );
              })()
            ) : editingSection !== null ? (
              (() => {
                const parsedFull =
                  mode === 'full_text' ? parseExtractedText(content) : null;
                const activeBody =
                  parsedFull && parsedFull.parseOk ? parsedFull.body : content;
                const regions = sliceEditableRegions(activeBody);
                const idx = regions.findIndex(
                  (r) => r.startLine === editingSection.startLine,
                );
                const current = idx >= 0 ? regions[idx] : editingSection;
                const beforeText =
                  idx > 0
                    ? regions
                        .slice(0, idx)
                        .map((r) => r.content)
                        .join('\n\n')
                    : '';
                const afterText =
                  idx >= 0 && idx + 1 < regions.length
                    ? regions
                        .slice(idx + 1)
                        .map((r) => r.content)
                        .join('\n\n')
                    : '';
                return (
                  <div className="space-y-6">
                    {beforeText && (
                      <div className="opacity-70">
                        <MarkdownView>{beforeText}</MarkdownView>
                      </div>
                    )}
                    <RichEditor
                      key={`section:${mode}:${current.startLine}:${file.updated_at ?? ''}`}
                      compact
                      sectionLabel={
                        current.title ?? `Block ${current.index + 1}`
                      }
                      initialText={current.content}
                      mode={mode}
                      canAiRewrite={canExplain(tier)}
                      onAiRewrite={handleAiRewrite}
                      saving={savingEdit}
                      onSave={handleSaveEdit}
                      onCancel={() => guardEditing(closeEditorState)}
                      onDirtyChange={setUnsavedEdits}
                    />
                    {afterText && (
                      <div className="opacity-70">
                        <MarkdownView>{afterText}</MarkdownView>
                      </div>
                    )}
                  </div>
                );
              })()
            ) : mode === 'full_text' ? (
              <ExtractedTextView
                fileId={file.id}
                text={activeFullText}
                embeddedImageCount={file.embedded_image_count}
                imagesSectionId={IMAGES_SECTION_ID}
                renderBody={(body, images) => (
                  <MutableMarkdown
                    fileId={file.id}
                    fileType={file.file_type}
                    activeMode={mode}
                    hasAudio={Boolean(
                      existingAudio ||
                        (track && track.fileId === file.id && track.mode === mode),
                    )}
                    canUseAi={canExplain(tier)}
                    muted={mutedLines.muted}
                    mutedPhrases={mutedLines.mutedPhrases}
                    onToggle={mutedLines.toggle}
                    onTogglePhrase={mutedLines.togglePhrase}
                    images={images}
                    imageAnchors={embeddedImagesData?.images}
                    pageCount={file.page_count}
                    onEditSectionAtLine={startQuickEditSection}
                    highlights={studyNotes}
                    onAddHighlight={handleAddHighlight}
                    onUpdateHighlight={handleUpdateHighlight}
                    onDeleteHighlight={handleDeleteHighlight}
                    onClickHighlight={handleClickHighlight}
                    onMergeCodeBlocks={handleMergeCodeBlocks}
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
                fileType={file.file_type}
                activeMode={mode}
                hasAudio={Boolean(
                  existingAudio ||
                    (track && track.fileId === file.id && track.mode === mode),
                )}
                canUseAi={canExplain(tier)}
                muted={mutedLines.muted}
                mutedPhrases={mutedLines.mutedPhrases}
                onToggle={mutedLines.toggle}
                onTogglePhrase={mutedLines.togglePhrase}
                onEditSectionAtLine={startQuickEditSection}
                highlights={studyNotes}
                onAddHighlight={handleAddHighlight}
                onUpdateHighlight={handleUpdateHighlight}
                onDeleteHighlight={handleDeleteHighlight}
                onClickHighlight={handleClickHighlight}
                onMergeCodeBlocks={handleMergeCodeBlocks}
              >
                {content}
              </MutableMarkdown>
            )}
          </Card>
          </div>

          {/* The Listen / Copy / Download actions used to live here, at the far
              end of the page. They are in the sticky bar above now, so they stay
              reachable at any scroll position. */}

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
                closeEditorState();
                discardThen?.();
                setDiscardThen(null);
              }}
            >
              Discard
            </Button>
          </>
        }
      />

        {/* Floating Back-to-top pill on scrolled documents */}
        <ScrollToTopButton
          hidden={
            isChatOpen ||
            isStudyPackOpen ||
            isConceptMapOpen ||
            isPodcastOpen ||
            isHistoryOpen ||
            isNotesOpen
          }
        />

        {/* Interactive Floating Companion Copilot Widget (§12.26) */}
        <FloatingCompanionCopilot
          isOpen={isChatOpen}
          onClick={() => setIsChatOpen(!isChatOpen)}
          mood={
            busyMode !== null || textJobRunning || imagePassRunning
              ? 'thinking'
              : existingAudio && track && track.fileId === file.id
              ? 'listening'
              : 'idle'
          }
        />

        {/* Interactive Drawers and Study Modals (VoxMind §12.26) */}
        <DocumentChatDrawer
          fileId={fileId}
          isOpen={isChatOpen}
          onClose={() => setIsChatOpen(false)}
          mode={mode}
          onModeChange={(targetMode) => switchMode(targetMode)}
          busy={busyMode !== null || isTextJobRunning(file)}
          onGenerate={(targetMode) => handleGenerate(targetMode)}
          initialPrompt={copilotPrompt}
          onClearInitialPrompt={() => setCopilotPrompt(null)}
          onCitationClick={handleCitationJump}
        />

        <StudyPackModal
          fileId={fileId}
          filename={file.original_filename}
          isOpen={isStudyPackOpen}
          onClose={() => setIsStudyPackOpen(false)}
          onAskCopilot={(question) => {
            setIsStudyPackOpen(false);
            setCopilotPrompt(question);
            setIsChatOpen(true);
          }}
        />

        <DiagramStudioModal
          isOpen={isConceptMapOpen}
          onClose={() => setIsConceptMapOpen(false)}
          fileId={fileId}
          filename={file.original_filename}
          canGenerate={canExplain(tier)}
        />

        <StudyNotesDrawer
          fileId={fileId}
          filename={file.original_filename}
          currentMode={mode}
          isOpen={isNotesOpen}
          onClose={() => {
            setIsNotesOpen(false);
            setEditingNoteId(null);
          }}
          onJumpToNote={handleJumpToNote}
          initialEditNoteId={editingNoteId}
          onClearInitialEdit={() => setEditingNoteId(null)}
        />

        <VersionHistoryModal
          fileId={fileId}
          mode={mode}
          open={isHistoryOpen}
          onClose={() => setIsHistoryOpen(false)}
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
          onRegenerateNarration={() => {
            void handleRegenerate();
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

  let inFence = false;
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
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
    // Delay revocation slightly so Electron's async Save flow completes before
    // the blob object URL is released.
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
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
