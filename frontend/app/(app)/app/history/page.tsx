'use client';

import { ExternalLink, Play, Search, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import { FileTypeIcon } from '@/components/files/FileTypeIcon';
import { Chip } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { FadeInView, SpotlightCard, StaggerGroup, StaggerItem } from '@/components/ui/Motion';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';
import { useHistory, useUndoableFileDelete } from '@/lib/hooks/queries';
import { useDebounce } from '@/lib/hooks/useDebounce';
import { useAudioStore } from '@/lib/stores/audio';
import { dayGroupLabel, formatDuration, formatRelative } from '@/lib/utils/format';
import { fileDetailHref } from '@/lib/utils/routes';
import type { HistoryEntry, OutputMode, ProcessingStatus } from '@/types/api';

const MODE_LABEL: Record<OutputMode, string> = {
  full_text: 'Full text',
  summarize: 'Summary',
  explain: 'Explanation',
};

const STATUS_FILTERS: (ProcessingStatus | 'ALL')[] = ['ALL', 'COMPLETED', 'EXTRACTED', 'FAILED'];
const UNDO_MS = 5000;

export default function HistoryPage() {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<ProcessingStatus | 'ALL'>('ALL');
  const debouncedSearch = useDebounce(search, 300);

  const {
    data,
    isPending,
    error,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useHistory({
    status: statusFilter === 'ALL' ? undefined : statusFilter,
    search: debouncedSearch.trim() || undefined,
  });

  const { stage } = useUndoableFileDelete();
  const loadAudio = useAudioStore((s) => s.load);

  const entries = useMemo(
    () => data?.pages.flatMap((p) => p.items) ?? [],
    [data],
  );
  const total = data?.pages[0]?.total ?? 0;

  // Group consecutive entries by day. The API is already reverse-chronological,
  // so a single pass keeps the order and just inserts headers.
  const groups = useMemo(() => {
    const out: { label: string; items: HistoryEntry[] }[] = [];
    for (const entry of entries) {
      const label = dayGroupLabel(entry.created_at);
      const last = out[out.length - 1];
      if (last?.label === label) last.items.push(entry);
      else out.push({ label, items: [entry] });
    }
    return out;
  }, [entries]);

  const handlePlay = async (entry: HistoryEntry) => {
    if (!entry.audio) return;
    await loadAudio({
      fileId: entry.file_id,
      filename: entry.original_filename,
      mode: entry.audio.output_mode,
      durationSeconds: entry.audio.duration_seconds,
    });
  };

  const handleDelete = (entry: HistoryEntry) => {
    const { commit, undo } = stage([entry.file_id]);
    let undone = false;
    const timer = window.setTimeout(() => void commit(), UNDO_MS);
    toast(`Deleted “${entry.original_filename}”`, {
      duration: UNDO_MS,
      action: {
        label: 'Undo',
        onClick: () => {
          if (undone) return;
          undone = true;
          window.clearTimeout(timer);
          undo();
        },
      },
    });
    void refetch();
  };

  return (
    <div className="mx-auto w-full max-w-app px-5 py-5 sm:px-8 sm:py-6 lg:px-10">
      <FadeInView className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by filename"
            aria-label="Search history"
            className="w-full rounded-md border-[1.5px] border-line bg-card py-2.5 pl-9 pr-3 text-body text-ink placeholder:text-muted focus:border-blue"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as ProcessingStatus | 'ALL')}
          aria-label="Filter by status"
          className="rounded-md border-[1.5px] border-line bg-card px-3 py-2.5 text-label font-medium text-ink focus:border-blue"
        >
          {STATUS_FILTERS.map((s) => (
            <option key={s} value={s}>
              {s === 'ALL' ? 'All' : s === 'COMPLETED' ? 'With audio' : s === 'EXTRACTED' ? 'Processed' : 'Failed'}
            </option>
          ))}
        </select>
      </FadeInView>

      <div className="mt-6">
        {isPending ? (
          <div className="space-y-2">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-16 w-full rounded-lg" />
            ))}
          </div>
        ) : error ? (
          <ErrorState
            title="Couldn’t load your history"
            action={<Button onClick={() => refetch()}>Try again</Button>}
          />
        ) : entries.length === 0 ? (
          <EmptyState
            title="No history yet."
            description="Documents you process will show up here."
          />
        ) : (
          <>
            {groups.map((group) => (
              <section key={group.label} className="mb-6" aria-labelledby={`day-${group.label}`}>
                <h2
                  id={`day-${group.label}`}
                  className="mb-2 text-label font-semibold uppercase tracking-wide text-muted"
                >
                  {group.label}
                </h2>
                <StaggerGroup className="space-y-2.5">
                  {group.items.map((entry) => (
                    <StaggerItem key={entry.file_id}>
                      <HistoryRow
                        entry={entry}
                        onPlay={() => handlePlay(entry)}
                        onDelete={() => handleDelete(entry)}
                      />
                    </StaggerItem>
                  ))}
                </StaggerGroup>
              </section>
            ))}

            {hasNextPage && (
              <div className="flex flex-col items-center gap-2 pt-2">
                <Button
                  variant="secondary"
                  loading={isFetchingNextPage}
                  onClick={() => fetchNextPage()}
                >
                  Load more
                </Button>
                <p className="text-caption text-muted tabular">
                  Showing {entries.length} of {total}
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function HistoryRow({
  entry,
  onPlay,
  onDelete,
}: {
  entry: HistoryEntry;
  onPlay: () => void;
  onDelete: () => void;
}) {
  const produced: string[] = [];
  if (entry.has_summary) produced.push('Summary');
  if (entry.has_explanation) produced.push('Explanation');
  if (produced.length === 0 && entry.has_extracted_text) produced.push('Text');

  return (
    <SpotlightCard tone={entry.audio ? 'mint' : 'blue'} className="p-4">
      <div className="flex items-center gap-4">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-paper-alt text-blue-ink">
          <FileTypeIcon
            fileType={entry.file_type}
            category={entry.category}
            className="size-4.5"
          />
        </span>

      <div className="min-w-0 flex-1">
        <p className="truncate font-display text-h3 font-bold text-ink">
          {entry.original_filename}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {produced.map((p) => (
            <Chip key={p} tone="blue">
              {p}
            </Chip>
          ))}
          {entry.audio && (
            <Chip tone="mint">
              🔊 {MODE_LABEL[entry.audio.output_mode]} ·{' '}
              <span className="tabular">
                {formatDuration(entry.audio.duration_seconds)}
              </span>
            </Chip>
          )}
          <span className="text-caption text-muted">
            {formatRelative(entry.created_at)}
          </span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {entry.audio && (
          <button
            type="button"
            onClick={onPlay}
            aria-label={`Play audio for ${entry.original_filename}`}
            className="rounded-sm p-2 text-muted transition-colors hover:text-blue-ink"
          >
            <Play className="size-4" aria-hidden="true" />
          </button>
        )}
        <Link
          href={fileDetailHref(entry.file_id)}
          aria-label={`Open ${entry.original_filename}`}
          className="rounded-sm p-2 text-muted transition-colors hover:text-ink"
        >
          <ExternalLink className="size-4" aria-hidden="true" />
        </Link>
        <button
          type="button"
          onClick={onDelete}
          aria-label={`Delete ${entry.original_filename}`}
          className="rounded-sm p-2 text-muted transition-colors hover:text-coral-ink"
        >
          <Trash2 className="size-4" aria-hidden="true" />
        </button>
      </div>
      </div>
    </SpotlightCard>
  );
}
