'use client';

import { History, RotateCcw, Send, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { MarkdownView } from '@/components/files/MarkdownView';
import { Button } from '@/components/ui/Button';
import { ApiError } from '@/lib/api/client';
import {
  useClearRefinement,
  useRefine,
  useRefinementThread,
  useRestoreRefinement,
} from '@/lib/hooks/queries';
import type { RefinableMode, RefinementTurn } from '@/types/api';

const MAX_INSTRUCTION = 500;

const SUGGESTIONS = [
  'Make this shorter',
  'Add more detail',
  'Use bullet points',
  'Simpler language',
];

/**
 * The refinement conversation for one output.
 *
 * Each instruction produces a complete new version, so this reads as a thread of
 * "you asked → here's the result" rather than a message log. Every past version is
 * restorable, and restoring appends a turn instead of truncating, so the history
 * is never destroyed by going back.
 *
 * `busy` comes from the page's job state: refinement runs as a BackgroundTask and
 * reuses the SUMMARIZING status, so the composer is locked while any text job is
 * in flight — the backend would 409 anyway.
 */
export function RefinementPanel({
  fileId,
  mode,
  busy,
}: {
  fileId: number;
  mode: RefinableMode;
  busy: boolean;
}) {
  const { data: thread, isPending } = useRefinementThread(fileId, mode);
  const refine = useRefine(fileId, mode);
  const restore = useRestoreRefinement(fileId, mode);
  const clear = useClearRefinement(fileId, mode);

  const [instruction, setInstruction] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);

  const turns = thread?.turns ?? [];
  // Turn 0 is the baseline, which the main view already shows above this panel.
  const conversation = turns.filter((t) => t.turn_index > 0);
  const locked = busy || refine.isPending || restore.isPending;

  // Keep the newest exchange in view as the thread grows.
  useEffect(() => {
    if (showHistory && conversation.length > 0) {
      endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [conversation.length, showHistory]);

  if (isPending || !thread) return null;

  // Tier C can't run an instruction-following model. Say so plainly instead of
  // showing an input that will fail.
  if (!thread.available) {
    return (
      <div className="mt-4 rounded-[var(--r-md)] border border-line bg-paper-alt p-4">
        <p className="flex items-start gap-2 text-sm text-muted">
          <Sparkles className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{thread.reason ?? 'Refining is not available on this device.'}</span>
        </p>
      </div>
    );
  }

  // Nothing generated yet — the parent shows a "Summarize this" prompt instead.
  if (!thread.current) return null;

  const submit = async () => {
    const text = instruction.trim();
    if (!text || locked) return;
    try {
      await refine.mutateAsync(text);
      setInstruction('');
      setShowHistory(true);
    } catch (err) {
      toast.error(
        err instanceof ApiError ? err.message : 'That change could not be applied.',
      );
    }
  };

  const onRestore = async (turn: RefinementTurn) => {
    try {
      await restore.mutateAsync(turn.turn_index);
      toast.success(`Restored version ${turn.turn_index + 1}.`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not restore that version.');
    }
  };

  return (
    <section
      className="mt-4 rounded-[var(--r-md)] border border-line bg-card p-4"
      aria-label="Refine this text"
    >
      <header className="flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <Sparkles className="size-4 text-blue-ink" aria-hidden="true" />
          Ask for changes
        </h3>

        {conversation.length > 0 && (
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={<History className="size-4" aria-hidden="true" />}
              onClick={() => setShowHistory((v) => !v)}
              aria-expanded={showHistory}
            >
              {showHistory ? 'Hide' : `History (${conversation.length})`}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={<Trash2 className="size-4" aria-hidden="true" />}
              onClick={() => {
                void clear.mutateAsync().then(() => setShowHistory(false));
              }}
              aria-label="Discard the conversation. Your current text is kept."
            >
              Clear
            </Button>
          </div>
        )}
      </header>

      {showHistory && conversation.length > 0 && (
        <ol className="stagger mt-3 space-y-3 border-t border-line pt-3">
          {conversation.map((turn) => (
            <li key={turn.id}>
              <TurnRow
                turn={turn}
                isCurrent={turn.turn_index === turns[turns.length - 1]?.turn_index}
                disabled={locked}
                onRestore={() => void onRestore(turn)}
              />
            </li>
          ))}
          {/* Baseline sits at the end of the list as the oldest restore target. */}
          <li>
            <TurnRow
              turn={turns[0]}
              isCurrent={turns.length === 1}
              disabled={locked}
              onRestore={() => void onRestore(turns[0])}
            />
          </li>
          <div ref={endRef} />
        </ol>
      )}

      <div className="mt-3 flex items-end gap-2">
        <label className="sr-only" htmlFor={`refine-${mode}`}>
          Describe the change you want
        </label>
        <textarea
          id={`refine-${mode}`}
          rows={2}
          value={instruction}
          maxLength={MAX_INSTRUCTION}
          disabled={locked}
          placeholder="e.g. make this shorter, or add more detail on costs"
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => {
            // Enter sends; Shift+Enter is a newline.
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void submit();
            }
          }}
          className="min-h-[2.75rem] flex-1 resize-y rounded-[var(--r-sm)] border border-line bg-paper px-3 py-2 text-sm text-ink placeholder:text-muted focus:border-blue focus:outline-none disabled:opacity-60"
        />
        <Button
          onClick={() => void submit()}
          disabled={!instruction.trim() || locked}
          loading={refine.isPending}
          leadingIcon={<Send className="size-4" aria-hidden="true" />}
        >
          Apply
        </Button>
      </div>

      {conversation.length === 0 && !locked && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setInstruction(s)}
              className="rounded-full border border-line px-2.5 py-1 text-xs text-muted transition-colors hover:border-blue hover:text-ink"
            >
              {s}
            </button>
          ))}
        </div>
      )}

      <p className="mt-2 text-xs text-muted">
        Changes stay grounded in the original document — VoxMind won&apos;t invent
        details the file doesn&apos;t contain.
      </p>
    </section>
  );
}

/** One row of the thread: what was asked (or restored), plus a restore action. */
function TurnRow({
  turn,
  isCurrent,
  disabled,
  onRestore,
}: {
  turn: RefinementTurn;
  isCurrent: boolean;
  disabled: boolean;
  onRestore: () => void;
}) {
  const [expanded, setExpanded] = useState(false);

  // `typeof === 'number'` rather than `!== null`: a field the API omits arrives as
  // undefined, which passes a null check and then renders "version NaN".
  const restoredFrom =
    typeof turn.restored_from_turn_index === 'number'
      ? turn.restored_from_turn_index
      : null;
  const isRestore = restoredFrom !== null;

  const label = isRestore
    ? `Restored version ${restoredFrom + 1}`
    : turn.instruction
      ? turn.instruction
      : 'Original version';

  return (
    <div className="rounded-[var(--r-sm)] border border-line bg-paper-alt p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted">
            Version {turn.turn_index + 1}
            {isCurrent && <span className="ml-1.5 text-blue-ink">· showing now</span>}
          </p>
          <p className="mt-0.5 truncate text-sm text-ink" title={label}>
            {isRestore || !turn.instruction ? (
              // Not something the user typed — render it as a note, not a quote.
              <span className="italic text-muted">{label}</span>
            ) : (
              <>&ldquo;{label}&rdquo;</>
            )}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="sm" onClick={() => setExpanded((v) => !v)}>
            {expanded ? 'Hide' : 'View'}
          </Button>
          {!isCurrent && (
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              leadingIcon={<RotateCcw className="size-4" aria-hidden="true" />}
              onClick={onRestore}
            >
              Restore
            </Button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="mt-3 border-t border-line pt-3 text-sm">
          <MarkdownView>{turn.result}</MarkdownView>
        </div>
      )}
    </div>
  );
}
