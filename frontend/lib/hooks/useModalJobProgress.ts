'use client';

import { useEffect, useRef, useState } from 'react';

import { filesApi } from '@/lib/api/endpoints';
import type { JobProgress } from '@/types/api';

interface UseModalJobProgressOptions {
  fileId: number | null | undefined;
  active: boolean;
  stageFilter?: (stage: string) => boolean;
  intervalMs?: number;
}

/**
 * In-flight guarded backend `/status` progress poller for modals (Study Pack,
 * Concept Map, Podcast, Diagram Studio). Prevents overlapping requests on slow
 * laptops and clears stale progress whenever `active` is false.
 */
export function useModalJobProgress({
  fileId,
  active,
  stageFilter,
  intervalMs = 1500,
}: UseModalJobProgressOptions): JobProgress | null {
  const [progress, setProgress] = useState<{
    runKey: string;
    value: JobProgress;
  } | null>(null);
  const filterRef = useRef(stageFilter);
  useEffect(() => {
    filterRef.current = stageFilter;
  }, [stageFilter]);

  const runKey = active && typeof fileId === 'number' ? String(fileId) : '';

  useEffect(() => {
    if (!active || typeof fileId !== 'number') return;
    let cancelled = false;
    let inFlight = false;
    const key = String(fileId);

    const poll = async () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      try {
        const st = await filesApi.status(fileId);
        const prog = st.progress;
        if (!cancelled && prog && !prog.done) {
          const fn = filterRef.current;
          if (!fn || fn(prog.stage)) {
            setProgress({ runKey: key, value: prog });
          }
        }
      } catch {
        /* ignore transient polling errors */
      } finally {
        inFlight = false;
      }
    };

    void poll();
    const id = window.setInterval(() => void poll(), intervalMs);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [active, fileId, intervalMs]);

  if (!runKey || !progress || progress.runKey !== runKey) return null;
  return progress.value;
}
