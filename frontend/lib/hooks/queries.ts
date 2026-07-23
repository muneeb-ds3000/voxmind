'use client';

/**
 * Shared TanStack Query hooks.
 *
 * Query keys live here so invalidation is never a guess. The polling policy in
 * `useFileDetail` is the important part: it follows §8.9 exactly, including the
 * detail refetch that a status-only poll can't cover.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryOptions,
} from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';

import { filesApi, historyApi, systemApi } from '@/lib/api/endpoints';
import {
  isTerminalStatus,
  type FileDetail,
  type ProcessingStatus,
  type Tier,
} from '@/types/api';

export const queryKeys = {
  tier: ['system', 'tier'] as const,
  setup: ['system', 'setup'] as const,
  setupProgress: ['system', 'setup', 'progress'] as const,
  files: ['files'] as const,
  file: (id: number) => ['files', id] as const,
  fileStatus: (id: number) => ['files', id, 'status'] as const,
  audioInfo: (id: number) => ['files', id, 'audio', 'info'] as const,
  history: (params: Record<string, unknown>) => ['history', params] as const,
};

/**
 * The active hardware tier.
 *
 * Cached hard: it is a property of the machine, not of the session, and the
 * backend caches its own detection too. Nearly every mixed-content decision
 * takes this as an input, so it must be cheap to read everywhere.
 */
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
  const lastStatus = useRef<ProcessingStatus | null>(null);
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

  useQuery({
    queryKey: queryKeys.fileStatus(id),
    queryFn: async () => {
      const result = await filesApi.status(id);
      if (lastStatus.current !== null && lastStatus.current !== result.status) {
        // The record changed underneath us — pull the fields /status omits.
        void queryClient.invalidateQueries({ queryKey: queryKeys.file(id) });
      }
      lastStatus.current = result.status;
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
    // Stops when the tab is hidden and refetches the moment it returns.
    refetchIntervalInBackground: false,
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

export function useHistory(params: {
  limit?: number;
  offset?: number;
  status?: ProcessingStatus;
  search?: string;
}) {
  return useQuery({
    queryKey: queryKeys.history(params),
    queryFn: () => historyApi.list(params),
    placeholderData: (previous) => previous,
  });
}

export function useDeleteFile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => filesApi.remove(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.files });
      void queryClient.invalidateQueries({ queryKey: ['history'] });
    },
  });
}
