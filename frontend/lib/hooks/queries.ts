'use client';

/**
 * Shared TanStack Query hooks.
 *
 * Query keys live here so invalidation is never a guess. The polling policy in
 * `useFileDetail` is the important part: it follows §8.9 exactly, including the
 * detail refetch that a status-only poll can't cover.
 */

import {
  hashKey,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryOptions,
} from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  audioApi,
  avatarApi,
  collectionsApi,
  filesApi,
  historyApi,
  notesApi,
  refinementApi,
  systemApi,
  userApi,
} from '@/lib/api/endpoints';
import { useAudioStore } from '@/lib/stores/audio';
import { clearSkippedImages } from '@/lib/stores/skippedImages';
import { useAppEvents } from '@/lib/hooks/useAppEvents';
import {
  isTerminalStatus,
  type CollectionCreate,
  type CollectionUpdate,
  type FileDetail,
  type FileRead,
  type OutputMode,
  type ProcessingStatus,
  type PronunciationRule,
  type RefinableMode,
  type RewriteSelectionRequest,
  type StudyNoteCreate,
  type StudyNoteUpdate,
  type Tier,
  type FileStatus,
  type JobProgress,
} from '@/types/api';

export const queryKeys = {
  tier: ['system', 'tier'] as const,
  setup: ['system', 'setup'] as const,
  setupProgress: ['system', 'setup', 'progress'] as const,
  voices: ['system', 'voices'] as const,
  lexicon: ['users', 'me', 'lexicon'] as const,
  files: ['files'] as const,
  file: (id: number) => ['files', id] as const,
  studyNotes: (id: number) => ['files', id, 'notes'] as const,
  refinement: (id: number, mode: string) => ['files', id, 'refine', mode] as const,
  versions: (id: number, mode: string) => ['files', id, 'versions', mode] as const,
  fileStatus: (id: number) => ['files', id, 'status'] as const,
  embeddedImages: (id: number) => ['files', id, 'embedded'] as const,
  audioInfo: (id: number) => ['files', id, 'audio', 'info'] as const,
  history: (params: Record<string, unknown>) => ['history', params] as const,
  collections: ['collections'] as const,
};

/**
 * The active hardware tier.
 *
 * Cached hard: it is a property of the machine, not of the session, and the
 * backend caches its own detection too. Nearly every mixed-content decision
 * takes this as an input, so it must be cheap to read everywhere.
 */
/**
 * First-run setup overview: detected tier, installable/blocked tiers, and the
 * per-artifact readiness list.
 */
export function useSetup() {
  return useQuery({ queryKey: queryKeys.setup, queryFn: systemApi.setup });
}

/**
 * Download progress, polled while a download is running (brief §9.7 step 4).
 *
 * The endpoint 404s until a download has been started at least once, so polling
 * is gated on `enabled`. On reload mid-download the wizard resumes from here
 * rather than restarting.
 */
export function useDownloadProgress(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.setupProgress,
    queryFn: systemApi.progress,
    enabled,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data && (data.finished || data.failed)) return false;
      return 1000;
    },
    // A 404 (no download started) is an expected state here, not an error to
    // retry into a spinner.
    retry: false,
  });
}

export function useTier() {
  return useQuery({
    queryKey: queryKeys.tier,
    queryFn: systemApi.tier,
    staleTime: 10 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
  });
}

/** Convenience: the tier letter alone, or null while it loads. */
export function useTierValue(): Tier | null {
  return useTier().data?.tier ?? null;
}

/** Pre-analysis metadata & decorative hints for extracted embedded images. */
export function useEmbeddedImages(id: number, enabled = true) {
  return useQuery({
    queryKey: queryKeys.embeddedImages(id),
    queryFn: () => filesApi.embeddedImages(id),
    enabled: Boolean(id) && enabled,
    staleTime: 60 * 1000,
  });
}

/**
 * Which modes of a document already have audio.
 *
 * Read by the result page so it can offer play instead of regenerate, and mark
 * "Listen" complete for the mode on screen only. Invalidated whenever audio is
 * generated.
 */
export function useAudioInfo(id: number, enabled = true) {
  return useQuery({
    queryKey: queryKeys.audioInfo(id),
    queryFn: () => audioApi.info(id),
    enabled,
  });
}

/**
 * The narration voices this install can offer.
 *
 * Cached hard, like the tier: the catalogue is a property of the downloaded
 * speech model, so it cannot change while the app is running.
 */
export function useVoices() {
  return useQuery({
    queryKey: queryKeys.voices,
    queryFn: userApi.voices,
    staleTime: 60 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
  });
}

export function useFiles() {
  return useQuery({ queryKey: queryKeys.files, queryFn: filesApi.list });
}

/**
 * A file's full detail, polled while it is mid-pipeline.
 *
 * Two things the naive version gets wrong:
 *  1. `/status` returns status + error ONLY, so the screen still needs the
 *     detail. We poll the cheap endpoint and refetch detail when the status
 *     actually changes, rather than pulling the whole record every 1.5s.
 *  2. `POST /process` runs its work in a BackgroundTask AFTER the response, so
 *     the first poll can still report the pre-task status. Callers hold an
 *     optimistic local state for a beat; see `useOptimisticJob`.
 */
export function useFileDetail(
  id: number,
  options?: Partial<UseQueryOptions<FileDetail>>,
) {
  const queryClient = useQueryClient();
  // A ref, not state: this is only ever read inside refetchInterval to decide
  // the backoff. Holding it as state would re-render the whole tree on every
  // poll for a value nothing renders.
  const pollingSince = useRef<number | null>(null);

  const detail = useQuery({
    queryKey: queryKeys.file(id),
    queryFn: () => filesApi.detail(id),
    ...options,
  });

  const status = detail.data?.status;
  const isRunning = status !== undefined && !isTerminalStatus(status);

  // Multiplexed SSE push bus (A3): patch step progress directly in memory without
  // triggering redundant HTTP /status refetches on every tick.
  useAppEvents({
    enabled: isRunning,
    onJobProgress: (ev) => {
      if (ev.file_id != null && ev.file_id !== id) {
        return;
      }
      queryClient.setQueryData<FileStatus>(queryKeys.fileStatus(id), (prev) => ({
        status: prev?.status ?? status ?? 'EXTRACTING',
        error_message: prev?.error_message ?? null,
        progress: {
          stage: ev.stage,
          current: ev.current,
          total: ev.total,
          determinate: ev.determinate,
          elapsed_seconds: ev.elapsed_seconds,
          eta_seconds: ev.eta_seconds,
          done: ev.done,
          queued: ev.queued,
          queue_position: ev.queue_position,
          waiting_for: ev.waiting_for,
        },
      }));
      if (ev.done || ev.cancelled) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.fileStatus(id), exact: true });
        void queryClient.invalidateQueries({ queryKey: queryKeys.file(id), exact: true });
        void queryClient.invalidateQueries({ queryKey: queryKeys.audioInfo(id) });
      }
    },
    onAudioDone: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.file(id), exact: true });
      void queryClient.invalidateQueries({ queryKey: queryKeys.audioInfo(id) });
    },
  });

  useQuery({
    queryKey: queryKeys.fileStatus(id),
    queryFn: async () => {
      const result = await filesApi.status(id);
      // Compared against the DETAIL the page is rendering, not against the
      // previous poll. Two bugs lived in that difference, and both ended the
      // same way: a document that had finished sitting under "Reading" forever.
      //
      // The previous poll is unknown on the first tick, and the old guard read
      // that as "nothing changed". So when a job finished before the first poll
      // — routine now that extraction takes a second or two against a 1.5s
      // interval — the poll saw a terminal status, suppressed the refetch, and
      // then stopped itself because the status was terminal. Nothing ever asked
      // again. It was also held in a ref that outlived `id`, so moving between
      // files compared one document's status against another's.
      const shown = queryClient.getQueryData<FileDetail>(queryKeys.file(id))?.status;
      if (shown !== undefined && shown !== result.status) {
        // Refetched rather than written through from `result`. Copying the
        // status across on its own would put the record ahead of its content —
        // "EXTRACTED" beside an `extracted_text` still null, so the page stops
        // saying "Reading" and shows an empty document instead. One refetch
        // brings the status and the text together, and the screen goes from
        // reading straight to readable.
        //
        // `exact`, because queryKeys.file(id) is a PREFIX of this query's own
        // key: without it the poll invalidates itself from inside its own
        // queryFn and fires a redundant /status request.
        void queryClient.invalidateQueries({
          queryKey: queryKeys.file(id),
          exact: true,
        });
      }
      return result;
    },
    enabled: isRunning,
    refetchInterval: (query) => {
      const current = query.state.data?.status;
      if (current && isTerminalStatus(current)) {
        pollingSince.current = null;
        return false;
      }
      pollingSince.current ??= Date.now();
      // Back off after a minute: a long job doesn't need 1.5s granularity, and
      // a tab left open all afternoon shouldn't hammer the backend.
      return Date.now() - pollingSince.current > 60_000 ? 3000 : 1500;
    },
    // Keeps polling while the tab is hidden, and that is deliberate. Pausing
    // here strands the UI: a job that finishes while you are on another tab
    // leaves the last poll reading "still working", and the global
    // `refetchOnWindowFocus: false` (providers.tsx) means coming back refetches
    // nothing. You return to a document that has been ready for minutes and
    // looks stuck.
    //
    // The cost this was avoiding does not really exist: the poll only lives
    // while a job is in flight, stops dead at a terminal status, and backs off
    // to 3s after a minute — so "a tab left open all afternoon" issues no
    // requests at all once the work is done.
    refetchIntervalInBackground: true,
  });

  return detail;
}

/**
 * Bridges the BackgroundTasks gap.
 *
 * `POST /process` (and summarize/explain) return before their work starts, so
 * for a beat the server still reports the old status. Without this the card
 * flickers back to "not started" for one poll cycle right after you click.
 */
export function useOptimisticJob(realIsRunning: boolean) {
  const [optimistic, setOptimistic] = useState(false);
  const timer = useRef<number | null>(null);

  const clear = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    setOptimistic(false);
  }, []);

  const start = useCallback(() => {
    setOptimistic(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    // Give up after ~2 poll cycles. If the server still says nothing is running
    // by then, the job never started and the real state should win — pretending
    // otherwise would leave a spinner up forever. Letting the window simply
    // lapse (rather than clearing it the moment the server confirms) costs at
    // most one extra second of spinner and avoids a state write per poll.
    timer.current = window.setTimeout(() => setOptimistic(false), 4000);
  }, []);

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  return { isRunning: realIsRunning || optimistic, start, cancel: clear };
}

const HISTORY_PAGE_SIZE = 20;

/**
 * Paginated history with a "Load more" button (brief §9.4, Decision 10).
 *
 * useInfiniteQuery — NOT infinite scroll. The API returns `total`, so the next
 * page is fetched by explicit button press and the UI can say "showing N of
 * total". Infinite scroll was rejected because finding a known-old item in it
 * is miserable. The status filter and filename search are part of the key, so
 * changing either starts a fresh paginated set.
 */
export function useHistory(params: {
  status?: ProcessingStatus;
  search?: string;
}) {
  return useInfiniteQuery({
    queryKey: queryKeys.history(params),
    queryFn: ({ pageParam }) =>
      historyApi.list({
        limit: HISTORY_PAGE_SIZE,
        offset: pageParam,
        status: params.status,
        search: params.search,
      }),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => {
      const loaded = lastPage.offset + lastPage.items.length;
      return loaded < lastPage.total ? loaded : undefined;
    },
    placeholderData: (previous) => previous,
  });
}

export function useDeleteFile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => filesApi.remove(id),
    onSuccess: (_data, id) => {
      useAudioStore.getState().removeFiles([id]);
      clearSkippedImages([id]);
      void queryClient.invalidateQueries({ queryKey: queryKeys.files });
      void queryClient.invalidateQueries({ queryKey: ['history'] });
    },
  });
}

/**
 * Optimistic, undoable delete (brief §9.2).
 *
 * DELETE cascades the file, its audio, and its on-disk data, and there is no
 * re-create endpoint — so "Undo" cannot un-delete after the fact. The only way
 * to offer it honestly is to DEFER the real API call: remove the rows from the
 * cache immediately, and fire the network delete only once the undo window has
 * closed. Undo within that window just cancels the pending call and puts the
 * rows back.
 */
export function useUndoableFileDelete() {
  const queryClient = useQueryClient();

  const removeFromCache = useCallback(
    (ids: number[]) => {
      queryClient.setQueryData<FileRead[]>(queryKeys.files, (current) =>
        current?.filter((f) => !ids.includes(f.id)),
      );
    },
    [queryClient],
  );

  /**
   * @returns a `commit` that performs the real deletes, and an `undo` that
   *          restores the cache. Exactly one should be called.
   */
  const stage = useCallback(
    (ids: number[]) => {
      const snapshot = queryClient.getQueryData<FileRead[]>(queryKeys.files);
      removeFromCache(ids);

      const commit = async () => {
        // Settle all deletes; a single failure re-syncs from the server rather
        // than leaving the cache lying about what still exists.
        const results = await Promise.allSettled(ids.map((id) => filesApi.remove(id)));
        void queryClient.invalidateQueries({ queryKey: ['history'] });
        void queryClient.invalidateQueries({ queryKey: queryKeys.collections });
        useAudioStore.getState().removeFiles(ids);
        clearSkippedImages(ids);
        if (results.some((r) => r.status === 'rejected')) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.files });
          return false;
        }
        return true;
      };

      const undo = () => {
        if (snapshot) queryClient.setQueryData(queryKeys.files, snapshot);
      };

      return { commit, undo };
    },
    [queryClient, removeFromCache],
  );

  return { stage };
}

/* ==========================================================================
   Refinement conversation (backend §12.9)
   ========================================================================== */

/**
 * The thread for one (file, mode).
 *
 * Not polled: a thread only changes when this user acts. Refinement work runs as
 * a BackgroundTask though, so `useFileDetail`'s status polling is what notices it
 * finished — `useRefine` invalidates this key on success and again when the file
 * settles, so the new turn appears without a second polling loop here.
 */
export function useRefinementThread(id: number, mode: RefinableMode, enabled = true) {
  return useQuery({
    queryKey: queryKeys.refinement(id, mode),
    queryFn: () => refinementApi.thread(id, mode),
    enabled,
  });
}

/** Queue one refinement instruction. */
export function useRefine(id: number, mode: RefinableMode) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (instruction: string) => refinementApi.refine(id, mode, instruction),
    onSuccess: () => {
      // The record is now SUMMARIZING; the detail poll drives the rest.
      void queryClient.invalidateQueries({ queryKey: queryKeys.file(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.versions(id, mode) });
    },
  });
}

/**
 * Restore an earlier version.
 *
 * Synchronous on the server and it returns the updated thread, so the response is
 * written straight into the cache instead of triggering a refetch.
 */
export function useRestoreRefinement(id: number, mode: RefinableMode) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (turnIndex: number) => refinementApi.restore(id, mode, turnIndex),
    onSuccess: (thread) => {
      queryClient.setQueryData(queryKeys.refinement(id, mode), thread);
      queryClient.setQueryData(queryKeys.versions(id, mode), thread);
      // The live summary/explanation changed, so the detail view is stale.
      void queryClient.invalidateQueries({ queryKey: queryKeys.file(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.audioInfo(id) });
    },
  });
}

/** Discard the conversation (the current text is kept). */
export function useClearRefinement(id: number, mode: RefinableMode) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => refinementApi.clear(id, mode),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.refinement(id, mode) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.versions(id, mode) });
    },
  });
}

/** Version history thread for any output mode (full_text, summarize, explain). */
export function useVersionThread(id: number, mode: OutputMode, enabled = true) {
  return useQuery({
    queryKey: queryKeys.versions(id, mode),
    queryFn: () => refinementApi.versions(id, mode),
    enabled,
  });
}

/** Restore an earlier version across any output mode. */
export function useRestoreVersion(id: number, mode: OutputMode) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (turnIndex: number) => refinementApi.restoreVersion(id, mode, turnIndex),
    onSuccess: (thread) => {
      queryClient.setQueryData(queryKeys.versions(id, mode), thread);
      if (mode !== 'full_text') {
        queryClient.setQueryData(queryKeys.refinement(id, mode), thread);
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.file(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.audioInfo(id) });
    },
  });
}

/** Discard version history for any output mode (current live text is kept). */
export function useClearVersions(id: number, mode: OutputMode) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => refinementApi.clearVersions(id, mode),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.versions(id, mode) });
      if (mode !== 'full_text') {
        void queryClient.invalidateQueries({ queryKey: queryKeys.refinement(id, mode) });
      }
    },
  });
}

/** Inline AI selection rewrite using the local Gemma model. */
export function useRewriteSelection(id: number) {
  return useMutation({
    mutationFn: (payload: RewriteSelectionRequest) =>
      filesApi.rewriteSelection(id, payload),
  });
}

/* ==========================================================================
   Profile picture (backend §5.12)
   ========================================================================== */

/**
 * The current user's picture as an object URL, or null for the initials.
 *
 * The endpoint is authenticated, so the image is fetched as a blob rather than
 * pointed at with `<img src>` — the same constraint the audio player has. The URL
 * is revoked when it is replaced or the component unmounts; object URLs live
 * until revoked, so skipping that leaks a blob per render.
 *
 * `hasAvatar` gates the fetch so accounts using initials — the default — make no
 * request at all.
 */
export function useAvatarUrl(hasAvatar: boolean): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    // No state write on this path: setting state synchronously in an effect body
    // triggers a cascading render. The derived return below covers it instead.
    if (!hasAvatar) return;

    let cancelled = false;
    let created: string | null = null;

    void avatarApi
      .url()
      .then((objectUrl) => {
        if (cancelled) {
          // Unmounted while in flight — release it rather than orphan it.
          URL.revokeObjectURL(objectUrl);
          return;
        }
        created = objectUrl;
        setUrl(objectUrl);
      })
      .catch(() => {
        // 404 is ordinary (no picture set); anything else falls back to initials.
      });

    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
      // Cleared here rather than in the body: cleanup runs before the next run,
      // so a stale (already revoked) URL is never handed back for rendering.
      setUrl(null);
    };
  }, [hasAvatar]);

  // Guard the in-between frame: state may still hold the previous URL for one
  // render after `hasAvatar` flips, and a revoked URL renders as a broken image.
  return hasAvatar ? url : null;
}

/** Upload or replace the picture, then refresh the cached user. */
export function useUploadAvatar() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => avatarApi.upload(file),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
  });
}

/** Remove it and go back to the generated initials. */
export function useRemoveAvatar() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => avatarApi.remove(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
  });
}

/**
 * Live step progress for a running job (backend §5.14).
 *
 * Reads the same `/status` poll `useFileDetail` already drives — no second
 * request. Returns null when nothing is tracked, which includes every
 * single-step job, so the caller falls back to an indeterminate bar rather than
 * inventing a percentage.
 */
export function useJobProgress(id: number): JobProgress | null {
  const queryClient = useQueryClient();
  const queryHash = hashKey(queryKeys.fileStatus(id));

  // Deliberately NOT a second useQuery on the status key. Observers sharing a
  // key share one Query, and the last to set options wins — so a passive
  // observer here (no queryFn, or `skipToken`) overwrites the queryFn belonging
  // to the poll `useFileDetail` owns, and the next tick throws. Subscribing to
  // the cache reads the same entry without ever owning the query, so there is
  // nothing to conflict over and still no second request.
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === queryHash) onStoreChange();
      }),
    [queryClient, queryHash],
  );

  const getSnapshot = useCallback(
    () =>
      queryClient.getQueryData<FileStatus>(queryKeys.fileStatus(id))?.progress ??
      null,
    [queryClient, id],
  );

  // The server snapshot is null: there is no cache during SSR, and null is
  // already the "nothing tracked" case the caller handles.
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}

export function useCollections() {
  return useQuery({
    queryKey: queryKeys.collections,
    queryFn: collectionsApi.list,
    staleTime: 30_000,
  });
}

export function useCreateCollection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: CollectionCreate) => collectionsApi.create(payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.collections });
    },
  });
}

export function useUpdateCollection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: CollectionUpdate }) =>
      collectionsApi.update(id, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.collections });
    },
  });
}

export function useDeleteCollection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => collectionsApi.remove(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.collections });
      void queryClient.invalidateQueries({ queryKey: queryKeys.files });
    },
  });
}

export function useAssignCollection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ fileId, collectionId }: { fileId: number; collectionId: number | null }) =>
      filesApi.assignCollection(fileId, collectionId),
    onSuccess: (_, vars) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.collections });
      void queryClient.invalidateQueries({ queryKey: queryKeys.files });
      void queryClient.invalidateQueries({ queryKey: queryKeys.file(vars.fileId), exact: true });
    },
  });
}

export function useBulkAssignCollection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ fileIds, collectionId }: { fileIds: number[]; collectionId: number | null }) =>
      collectionsApi.bulkAssign(fileIds, collectionId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.collections });
      void queryClient.invalidateQueries({ queryKey: queryKeys.files });
    },
  });
}

/* ==========================================================================
   Custom Pronunciation Lexicon & Document Study Notes
   ========================================================================== */

export function usePronunciationLexicon() {
  return useQuery({
    queryKey: queryKeys.lexicon,
    queryFn: userApi.lexicon,
    staleTime: 60_000,
  });
}

export function useUpdatePronunciationLexicon() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (entries: PronunciationRule[]) => userApi.updateLexicon(entries),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.lexicon, updated);
    },
  });
}

export function useStudyNotes(fileId: number, enabled = true) {
  return useQuery({
    queryKey: queryKeys.studyNotes(fileId),
    queryFn: () => notesApi.list(fileId),
    enabled,
  });
}

export function useAddStudyNote(fileId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: StudyNoteCreate) => notesApi.create(fileId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.studyNotes(fileId) });
    },
  });
}

export function useUpdateStudyNote(fileId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ noteId, payload }: { noteId: string; payload: StudyNoteUpdate }) =>
      notesApi.update(fileId, noteId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.studyNotes(fileId) });
    },
  });
}

export function useDeleteStudyNote(fileId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (noteId: string) => notesApi.remove(fileId, noteId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.studyNotes(fileId) });
    },
  });
}
