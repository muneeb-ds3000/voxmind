'use client';

/**
 * The passages a reader has muted for narration, and how to change them.
 *
 * Supports both whole-line muting and sub-sentence phrase muting.
 *
 * Optimistic on purpose: muting is a reading gesture, and a paragraph that
 * takes a round trip to fade out feels broken. The set is applied immediately
 * and rolled back if the server refuses.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { audioApi } from '@/lib/api/endpoints';
import { narrationKey } from '@/components/files/MutableMarkdown';

export function useMutedLines(fileId: number) {
  const [muted, setMuted] = useState<Set<string>>(new Set());
  const [mutedPhrases, setMutedPhrases] = useState<Set<string>>(new Set());
  const [ready, setReady] = useState(false);
  const previous = useRef<{ lines: Set<string>; phrases: Set<string> }>({
    lines: new Set(),
    phrases: new Set(),
  });

  useEffect(() => {
    let cancelled = false;
    void audioApi
      .mutedLines(fileId)
      .then((res) => {
        if (!cancelled) {
          setMuted(new Set(res.lines));
          setMutedPhrases(new Set(res.phrases ?? []));
        }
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

      const next = new Set(muted);
      for (const key of keys) {
        if (mute) next.add(key);
        else next.delete(key);
      }

      previous.current = { lines: muted, phrases: mutedPhrases };
      setMuted(next);

      void audioApi
        .setMutedLines(fileId, [...next], [...mutedPhrases])
        .then((res) => {
          setMuted(new Set(res.lines));
          setMutedPhrases(new Set(res.phrases ?? []));
        })
        .catch(() => {
          setMuted(previous.current.lines);
          setMutedPhrases(previous.current.phrases);
          toast.error('Couldn’t save that. Try again.');
        });
    },
    [fileId, muted, mutedPhrases],
  );

  const togglePhrase = useCallback(
    (phrase: string, mute: boolean) => {
      const key = narrationKey(phrase);
      if (!key) return;

      const nextPhrases = new Set(mutedPhrases);
      if (mute) nextPhrases.add(key);
      else nextPhrases.delete(key);

      previous.current = { lines: muted, phrases: mutedPhrases };
      setMutedPhrases(nextPhrases);

      void audioApi
        .setMutedLines(fileId, [...muted], [...nextPhrases])
        .then((res) => {
          setMuted(new Set(res.lines));
          setMutedPhrases(new Set(res.phrases ?? []));
        })
        .catch(() => {
          setMuted(previous.current.lines);
          setMutedPhrases(previous.current.phrases);
          toast.error('Couldn’t save that phrase mute. Try again.');
        });
    },
    [fileId, muted, mutedPhrases],
  );

  const reload = useCallback(async () => {
    try {
      const res = await audioApi.mutedLines(fileId);
      setMuted(new Set(res.lines));
      setMutedPhrases(new Set(res.phrases ?? []));
      return res.lines.length + (res.phrases?.length ?? 0);
    } catch {
      return muted.size + mutedPhrases.size;
    }
  }, [fileId, muted.size, mutedPhrases.size]);

  return { muted, mutedPhrases, toggle, togglePhrase, reload, ready };
}
