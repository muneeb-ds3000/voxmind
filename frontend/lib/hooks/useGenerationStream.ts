'use client';

import { useEffect, useRef, useState } from 'react';

import { filesApi } from '@/lib/api/endpoints';

/**
 * The text of a running Summarize/Explain job, as it is produced.
 *
 * Summarizing a long document takes over a minute and that cannot be made
 * faster — the ceiling is the model's decode rate. This changes what the wait
 * looks like: the first words appear in a couple of seconds instead of a bar
 * moving for a minute with nothing to read.
 *
 * Strictly additive. The job writes its result to the database exactly as
 * before; if this connection never opens, or drops halfway, the outcome is
 * identical. That is deliberate — a display feature must not become a second
 * way for the work to fail.
 *
 * Everything is local: the producer is the backend process on this machine.
 */
export function useGenerationStream(fileId: number, active: boolean): string {
  const [text, setText] = useState('');
  // Held in a ref as well so appends do not depend on the previous render.
  const buffer = useRef('');

  useEffect(() => {
    // No setState here on the inactive path: writing state synchronously in an
    // effect body triggers a cascading render. Inactivity is expressed by what
    // this hook RETURNS instead, and the buffer is cleared on teardown.
    if (!active) return;

    buffer.current = '';
    const controller = new AbortController();
    let cancelled = false;

    void filesApi
      .followGeneration(
        fileId,
        (line) => {
          if (cancelled) return;
          const delta = line.delta;
          if (typeof delta === 'string' && delta) {
            buffer.current += delta;
            setText(buffer.current);
          }
        },
        controller.signal,
      )
      .catch(() => {
        // A failed or aborted stream is not a failed job — the page keeps
        // showing progress and the finished text arrives through the normal
        // refresh. Nothing to report to the user here.
      });

    return () => {
      cancelled = true;
      controller.abort();
      buffer.current = '';
      setText('');
    };
  }, [fileId, active]);

  // Gated on `active` so a finished job's text disappears the moment the real,
  // persisted version takes over — rather than both being on screen at once.
  return active ? text : '';
}
