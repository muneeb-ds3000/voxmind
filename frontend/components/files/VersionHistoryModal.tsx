'use client';

/**
 * Shared version history & word-diff viewer across Full Text, Summary, and Explain.
 *
 * `TurnVersionRow` is shared with the Copilot Drawer's Refine tab so diffing
 * and rollback behave identically everywhere with zero duplicated logic.
 */

import {
  ChevronDown,
  ChevronRight,
  GitCompareArrows,
  History,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import { MarkdownView } from '@/components/files/MarkdownView';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { ApiError } from '@/lib/api/client';
import {
  useClearVersions,
  useRestoreVersion,
  useVersionThread,
} from '@/lib/hooks/queries';
import { cn } from '@/lib/utils/cn';
import { computeTextDiff } from '@/lib/utils/textDiff';
import type { OutputMode, RefinementTurn } from '@/types/api';

const MODE_LABEL: Record<OutputMode, string> = {
  full_text: 'Full Text',
  summarize: 'Summary',
  explain: 'Explanation',
};

export interface TurnVersionRowProps {
  turn: RefinementTurn;
  previousTurn: RefinementTurn | null;
  isCurrent: boolean;
  disabled: boolean;
  onRestore: () => void;
}

export function TurnVersionRow({
  turn,
  previousTurn,
  isCurrent,
  disabled,
  onRestore,
}: TurnVersionRowProps) {
  const [view, setView] = useState<'closed' | 'preview' | 'diff'>('closed');

  const restoredFrom =
    typeof turn.restored_from_turn_index === 'number'
      ? turn.restored_from_turn_index
      : null;
  const isRestore = restoredFrom !== null;

  const label = isRestore
    ? `Restored Version ${restoredFrom + 1}`
    : turn.instruction === '(edited by hand)'
      ? 'Edited manually'
      : turn.instruction
        ? turn.instruction
        : 'Original baseline version';

  const diff = useMemo(() => {
    if (view !== 'diff' || !previousTurn) return null;
    return computeTextDiff(previousTurn.result, turn.result);
  }, [previousTurn, turn.result, view]);

  const timestamp = useMemo(() => {
    const d = new Date(turn.created_at);
    return Number.isNaN(d.getTime())
      ? ''
      : d.toLocaleString(undefined, {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        });
  }, [turn.created_at]);

  return (
    <div
      className={cn(
        'rounded-xl border p-2.5 text-xs transition-colors',
        isCurrent
          ? 'border-blue/50 bg-blue-wash/30'
          : 'border-line bg-card hover:border-line/80',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded bg-paper-alt px-1.5 py-0.5 text-[10px] font-bold text-ink">
              v{turn.turn_index + 1}
            </span>
            {isCurrent && (
              <span className="rounded bg-blue px-1.5 py-0.5 text-[10px] font-bold text-white">
                Active
              </span>
            )}
            {timestamp && (
              <span className="text-[10px] text-muted">{timestamp}</span>
            )}
          </div>
          <p className="mt-1 font-medium text-ink break-words">{label}</p>
        </div>

        {!isCurrent && (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={onRestore}
            className="h-7 shrink-0 px-2 text-[11px] font-semibold text-blue hover:bg-blue-wash"
          >
            <RotateCcw className="mr-1 h-3 w-3" />
            Restore
          </Button>
        )}
      </div>

      {/* Expandable Preview & Word Diff toggles */}
      <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-muted">
        <button
          type="button"
          onClick={() =>
            setView((v) => (v === 'preview' ? 'closed' : 'preview'))
          }
          className="inline-flex items-center gap-1 font-medium hover:text-ink"
        >
          {view === 'preview' ? (
            <ChevronDown className="size-3" />
          ) : (
            <ChevronRight className="size-3" />
          )}
          <span>{view === 'preview' ? 'Hide snapshot' : 'View snapshot'}</span>
        </button>

        {previousTurn && (
          <button
            type="button"
            onClick={() => setView((v) => (v === 'diff' ? 'closed' : 'diff'))}
            className={cn(
              'inline-flex items-center gap-1 font-medium transition-colors',
              view === 'diff' ? 'text-blue-ink' : 'hover:text-ink',
            )}
          >
            <GitCompareArrows className="size-3" />
            <span>
              {view === 'diff'
                ? 'Hide diff'
                : `Compare vs v${previousTurn.turn_index + 1}`}
            </span>
          </button>
        )}
      </div>

      {view === 'preview' && (
        <div className="mt-2 max-h-48 overflow-y-auto rounded-lg border border-line/60 bg-paper-alt p-3 text-xs leading-relaxed">
          <MarkdownView>{turn.result}</MarkdownView>
        </div>
      )}

      {view === 'diff' && diff && (
        <div className="mt-2 rounded-lg border border-line/60 bg-paper-alt p-2.5">
          <div className="mb-1.5 flex items-center gap-2 text-[10px] font-semibold">
            <span className="rounded bg-mint-wash px-1.5 py-0.5 text-mint-ink">
              +{diff.addedWords} words
            </span>
            <span className="rounded bg-rose-100/80 px-1.5 py-0.5 text-crimson dark:bg-rose-950/50">
              −{diff.removedWords} words
            </span>
            {!diff.changed && (
              <span className="text-muted">No text changes from previous version</span>
            )}
          </div>
          <div className="max-h-48 overflow-y-auto whitespace-pre-wrap text-[11px] leading-relaxed text-ink">
            {diff.ops.map((op, i) => {
              if (op.type === 'added') {
                return (
                  <ins
                    key={i}
                    className="rounded-xs bg-mint-wash px-0.5 font-medium text-mint-ink no-underline"
                  >
                    {op.value}
                  </ins>
                );
              }
              if (op.type === 'removed') {
                return (
                  <del
                    key={i}
                    className="rounded-xs bg-rose-100/80 px-0.5 text-crimson line-through dark:bg-rose-950/50"
                  >
                    {op.value}
                  </del>
                );
              }
              return <span key={i}>{op.value}</span>;
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function VersionHistoryModal({
  fileId,
  mode,
  open,
  onClose,
}: {
  fileId: number;
  mode: OutputMode;
  open: boolean;
  onClose: () => void;
}) {
  const { data: thread, isLoading, isError } = useVersionThread(
    fileId,
    mode,
    open,
  );
  const restore = useRestoreVersion(fileId, mode);
  const clear = useClearVersions(fileId, mode);
  const [confirmClear, setConfirmClear] = useState(false);

  const turns = thread?.turns ?? [];

  const handleRestore = async (turn: RefinementTurn) => {
    try {
      await restore.mutateAsync(turn.turn_index);
      toast.success(`Restored ${MODE_LABEL[mode]} to Version ${turn.turn_index + 1}.`);
      onClose();
    } catch (err) {
      toast.error(
        err instanceof ApiError
          ? err.message
          : 'Could not restore that version.',
      );
    }
  };

  const handleClear = async () => {
    try {
      await clear.mutateAsync();
      setConfirmClear(false);
      toast.success('Edit history cleared. Current document version kept.');
    } catch (err) {
      toast.error(
        err instanceof ApiError ? err.message : 'Could not clear version history.',
      );
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`${MODE_LABEL[mode]} Version History`}
      description="Inspect snapshots, compare word diffs across edits, and roll back non-destructively at any time."
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <div>
            {turns.length > 1 &&
              (confirmClear ? (
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="danger"
                    loading={clear.isPending}
                    onClick={() => void handleClear()}
                  >
                    Confirm clear history
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirmClear(false)}
                  >
                    Keep
                  </Button>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  leadingIcon={<Trash2 className="size-3.5" />}
                  onClick={() => setConfirmClear(true)}
                >
                  Clear history
                </Button>
              ))}
          </div>
          <Button size="sm" variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <div className="max-h-[60vh] space-y-2.5 overflow-y-auto pr-1">
        {isLoading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted">
            <History className="size-4 animate-pulse" />
            <span>Loading versions…</span>
          </div>
        ) : isError ? (
          <p className="py-6 text-center text-xs text-crimson">
            Failed to load version history.
          </p>
        ) : turns.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-paper p-6 text-center text-xs text-muted">
            No saved edits yet for {MODE_LABEL[mode]}. Saving an edit records a version snapshot automatically.
          </div>
        ) : (
          [...turns]
            .reverse()
            .map((turn) => {
              const previousTurn =
                turn.turn_index > 0
                  ? turns.find((t) => t.turn_index === turn.turn_index - 1) ?? null
                  : null;
              return (
                <TurnVersionRow
                  key={turn.id}
                  turn={turn}
                  previousTurn={previousTurn}
                  isCurrent={turn.turn_index === turns[turns.length - 1]?.turn_index}
                  disabled={restore.isPending || clear.isPending}
                  onRestore={() => void handleRestore(turn)}
                />
              );
            })
        )}
      </div>
    </Modal>
  );
}
