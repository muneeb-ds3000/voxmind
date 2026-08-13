'use client';

/**
 * The passages a reader has muted for narration, and how to change them.
 *
 * Optimistic on purpose: muting is a reading gesture, and a paragraph that
 * takes a round trip to fade out feels broken. The set is applied immediately
 * and rolled back if the server refuses, which is the same pattern the voice
 * picker and the cleaner-listening switch use.
 *
 * The server owns the canonical set and returns it on every write, so its reply
 * replaces the local guess rather than being merged with it — that keeps two
 * tabs, or a retry after a dropped connection, from drifting apart.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { audioApi } from '@/lib/api/endpoints';
import { narrationKey } from '@/components/files/MutableMarkdown';

export function useMutedLines(fileId: number) {
  const [muted, setMuted] = useState<Set<string>>(new Set());
  const [ready, setReady] = useState(false);
  // Written by every mutation so a failed save can restore exactly what was
  // showing, rather than whatever a later render happened to hold.
  const previous = useRef<Set<string>>(new Set());

  useEffect(() => {
    let cancelled = false;
    void audioApi
      .mutedLines(fileId)
      .then((res) => {
        if (!cancelled) setMuted(new Set(res.lines));
      })
      .catch(() => {
        // Nothing muted is the safe reading: the document is narrated whole.
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [fileId]);

  const toggle = useCallback(
    (lines: string[], mute: boolean) => {
      const keys = lines.map(narrationKey).filter(Boolean);
      if (!keys.length) return;

      // The request is issued HERE, not inside a state updater. React invokes
      // updaters twice under StrictMode, which fired two saves that raced each
      // other — the later one carrying a stale set, so the click appeared to do
      // nothing. An updater must be a pure function of its argument.
      const next = new Set(muted);
      for (const key of keys) {
        if (mute) next.add(key);
        else next.delete(key);
      }

      previous.current = muted;
      setMuted(next);

      void audioApi
        .setMutedLines(fileId, [...next])
        .then((res) => setMuted(new Set(res.lines)))
        .catch(() => {
          setMuted(previous.current);
          toast.error('Couldn’t save that. Try again.');
        });
    },
    [fileId, muted],
  );

  /**
   * Re-read the muted set from the server, returning how many remain.
   *
   * Needed after an edit: the backend drops mutes whose line no longer exists,
   * and the page compares the count to tell the reader that a passage they
   * silenced will be spoken again.
   */
  const reload = useCallback(async () => {
    try {
      const res = await audioApi.mutedLines(fileId);
      setMuted(new Set(res.lines));
      return res.lines.length;
    } catch {
      return muted.size;   // unchanged as far as anyone can tell
    }
  }, [fileId, muted]);

  return { muted, toggle, reload, ready };
}
