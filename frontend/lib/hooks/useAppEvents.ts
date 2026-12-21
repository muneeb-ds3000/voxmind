'use client';

/**
 * Single multiplexed SSE push bus listener (`GET /api/system/events`).
 *
 * Receives real-time `job_progress`, `audio_live_chunk`, `audio_live_done`, and
 * `audio_priority_segment` push frames so active views update instantaneously
 * without hammering HTTP polling timers.
 */

import { useEffect, useRef } from 'react';
import { systemApi } from '@/lib/api/endpoints';

export interface JobProgressPush {
  processed_content_id: number;
  file_id?: number | null;
  stage: string;
  current: number;
  total: number;
  determinate: boolean;
  done: boolean;
  cancelled: boolean;
  queued: boolean;
  queue_position: number;
  waiting_for: string | null;
  elapsed_seconds: number;
  eta_seconds: number | null;
}

export interface AudioLiveChunkPush {
  processed_content_id: number;
  mode: string;
  chunk_index: number;
  completed_segments: number;
  total_segments: number;
  ready_duration: number;
}

export interface AudioPrioritySegmentPush {
  processed_content_id: number;
  mode: string;
  segment_index: number;
}

export interface AppEventsHandlers {
  enabled?: boolean;
  onJobProgress?: (event: JobProgressPush) => void;
  onAudioChunk?: (event: AudioLiveChunkPush) => void;
  onAudioDone?: (event: { processed_content_id: number; mode: string }) => void;
  onAudioPrioritySegment?: (event: AudioPrioritySegmentPush) => void;
}

export function useAppEvents({
  enabled = true,
  onJobProgress,
  onAudioChunk,
  onAudioDone,
  onAudioPrioritySegment,
}: AppEventsHandlers) {
  const handlersRef = useRef({
    onJobProgress,
    onAudioChunk,
    onAudioDone,
    onAudioPrioritySegment,
  });
  useEffect(() => {
    handlersRef.current = {
      onJobProgress,
      onAudioChunk,
      onAudioDone,
      onAudioPrioritySegment,
    };
  });

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof EventSource === 'undefined') {
      return;
    }
    let closed = false;
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = async () => {
      if (closed) return;
      const url = await systemApi.eventsUrl().catch(() => null);
      if (closed || !url) return;
      es = new EventSource(url);
      es.addEventListener('job_progress', (ev) => {
        try {
          const parsed = JSON.parse((ev as MessageEvent).data) as JobProgressPush;
          handlersRef.current.onJobProgress?.(parsed);
        } catch {
          /* ignore malformed event */
        }
      });
      es.addEventListener('audio_live_chunk', (ev) => {
        try {
          const parsed = JSON.parse((ev as MessageEvent).data) as AudioLiveChunkPush;
          handlersRef.current.onAudioChunk?.(parsed);
        } catch {
          /* ignore malformed event */
        }
      });
      es.addEventListener('audio_live_done', (ev) => {
        try {
          const parsed = JSON.parse((ev as MessageEvent).data) as {
            processed_content_id: number;
            mode: string;
          };
          handlersRef.current.onAudioDone?.(parsed);
        } catch {
          /* ignore malformed event */
        }
      });
      es.addEventListener('audio_priority_segment', (ev) => {
        try {
          const parsed = JSON.parse(
            (ev as MessageEvent).data,
          ) as AudioPrioritySegmentPush;
          handlersRef.current.onAudioPrioritySegment?.(parsed);
        } catch {
          /* ignore malformed event */
        }
      });
      es.onerror = () => {
        es?.close();
        es = null;
        if (!closed) {
          retryTimer = setTimeout(() => void connect(), 3000);
        }
      };
    };

    void connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      es?.close();
    };
  }, [enabled]);
}
