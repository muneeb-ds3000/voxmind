'use client';

import { LayoutGrid, List, Search, Trash2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import { FileCard, FileRow } from '@/components/files/FileCard';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Modal } from '@/components/ui/Modal';
import { FadeInView, StaggerGroup, StaggerItem } from '@/components/ui/Motion';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';
import { useFiles, useUndoableFileDelete } from '@/lib/hooks/queries';
import { useDebounce } from '@/lib/hooks/useDebounce';
import { setPref, usePrefs } from '@/lib/stores/prefs';
import { searchApi, type FileSearchResult } from '@/lib/api/endpoints';
import { useEffect } from 'react';
import { cn } from '@/lib/utils/cn';
import { STATUS_LABEL } from '@/lib/utils/format';
import type { FileRead, ProcessingStatus } from '@/types/api';

type SortKey = 'date' | 'name';
const UNDO_MS = 5000;

const STATUS_FILTERS: (ProcessingStatus | 'ALL')[] = [
  'ALL',
  'EXTRACTED',
  'COMPLETED',
  'PENDING_OCR',
  'FAILED',
];

export default function DocumentsPage() {
  const { data: files, isPending, error, refetch } = useFiles();
  const { stage } = useUndoableFileDelete();
  const { libraryView } = usePrefs();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<ProcessingStatus | 'ALL'>('ALL');
  const [sort, setSort] = useState<SortKey>('date');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);

  const debouncedSearch = useDebounce(search, 300);
  const [searchResults, setSearchResults] = useState<FileSearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  useEffect(() => {
    if (!debouncedSearch || debouncedSearch.trim().length < 2) {
      setSearchResults([]);
      return;
    }
    let active = true;
    setIsSearching(true);
    searchApi
      .search(debouncedSearch.trim())
      .then((res) => {
        if (active) setSearchResults(res);
      })
      .catch(() => {
        if (active) setSearchResults([]);
      })
      .finally(() => {
        if (active) setIsSearching(false);
      });
    return () => {
      active = false;
    };
  }, [debouncedSearch]);

  const visible = useMemo(() => {
    if (!files) return [];
    const term = debouncedSearch.trim().toLowerCase();
    const filtered = files.filter((f) => {
      const matchesSearch = !term || f.original_filename.toLowerCase().includes(term);
      const matchesStatus = statusFilter === 'ALL' || f.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
    return [...filtered].sort((a, b) =>
      sort === 'name'
        ? a.original_filename.localeCompare(b.original_filename)
        : b.created_at.localeCompare(a.created_at),
    );
  }, [files, debouncedSearch, statusFilter, sort]);

  const selectionMode = selected.size > 0;
  const allVisibleSelected =
    visible.length > 0 && visible.every((f) => selected.has(f.id));
  const someVisibleSelected = visible.some((f) => selected.has(f.id));

  const toggleOne = (id: number, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const toggleAll = (on: boolean) =>
    setSelected(() => (on ? new Set(visible.map((f) => f.id)) : new Set()));

  const selectedFiles = (files ?? []).filter((f) => selected.has(f.id));

  const runDelete = () => {
    const ids = [...selected];
    const names = selectedFiles.map((f) => f.original_filename);
    setConfirmOpen(false);
    setSelected(new Set());

    // Deferred delete: the row leaves the list now, the network call fires when
    // the undo window closes. See useUndoableFileDelete for why.
    const { commit, undo } = stage(ids);
    let undone = false;

    const timer = window.setTimeout(async () => {
      const ok = await commit();
      if (!ok) toast.error('Some files couldn’t be deleted. The list was refreshed.');
    }, UNDO_MS);

    toast(
      ids.length === 1 ? `Deleted “${names[0]}”` : `Deleted ${ids.length} documents`,
      {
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
      },
    );
  };

  return (
    <div className="mx-auto w-full max-w-app px-5 py-8 sm:px-8 sm:py-10 lg:px-10">
      {/* Toolbar */}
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
            placeholder="Search documents"
            aria-label="Search documents"
            className="w-full rounded-md border-[1.5px] border-line bg-card py-2.5 pl-9 pr-3 text-body text-ink placeholder:text-muted focus:border-blue"
          />
        </div>

        <div className="flex items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as ProcessingStatus | 'ALL')}
            aria-label="Filter by status"
            className="rounded-md border-[1.5px] border-line bg-card px-3 py-2.5 text-label font-medium text-ink focus:border-blue"
          >
            {STATUS_FILTERS.map((s) => (
              <option key={s} value={s}>
                {s === 'ALL' ? 'All statuses' : STATUS_LABEL[s]}
              </option>
            ))}
          </select>

          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
            aria-label="Sort by"
            className="rounded-md border-[1.5px] border-line bg-card px-3 py-2.5 text-label font-medium text-ink focus:border-blue"
          >
            <option value="date">Newest first</option>
            <option value="name">Name (A–Z)</option>
          </select>

          <div className="flex overflow-hidden rounded-md border-[1.5px] border-line">
            <ViewToggle
              active={libraryView === 'grid'}
              onClick={() => setPref('libraryView', 'grid')}
              label="Grid view"
            >
              <LayoutGrid className="size-4" aria-hidden="true" />
            </ViewToggle>
            <ViewToggle
              active={libraryView === 'list'}
              onClick={() => setPref('libraryView', 'list')}
              label="List view"
            >
              <List className="size-4" aria-hidden="true" />
            </ViewToggle>
          </div>
        </div>
      </FadeInView>

      {/* Selection bar */}
      {selectionMode && (
        <div className="mt-4 flex items-center gap-3 rounded-md border-[1.5px] border-blue/25 bg-blue-wash px-4 py-2.5">
          <Checkbox
            checked={allVisibleSelected}
            indeterminate={someVisibleSelected && !allVisibleSelected}
            onChange={toggleAll}
            aria-label="Select all"
          />
          <span className="flex-1 text-label font-semibold text-blue-ink">
            {selected.size} selected
          </span>
          <Button
            size="sm"
            variant="danger"
            leadingIcon={<Trash2 className="size-3.5" aria-hidden="true" />}
            onClick={() => setConfirmOpen(true)}
          >
            Delete
          </Button>
          <button
            type="button"
            onClick={() => setSelected(new Set())}
            aria-label="Clear selection"
            className="rounded-sm p-1.5 text-blue-ink hover:text-ink"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Cross-Document Full-Text Search Matches (§12.26) */}
      {searchResults.length > 0 && debouncedSearch.trim() && (
        <div className="mb-6 mt-4 rounded-xl border border-blue/30 bg-blue-wash/20 p-4 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-xs font-semibold text-blue-ink uppercase tracking-wider flex items-center gap-1.5">
              <Search className="size-3.5" />
              Cross-Document Matches ({searchResults.length})
            </h3>
            <span className="text-[11px] text-muted">Found in Full Text, Summaries, and Explanations</span>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {searchResults.map((res) => (
              <a
                key={`${res.file_id}-${res.matched_field}`}
                href={`/app/files/${res.file_id}`}
                className="rounded-lg border border-line bg-card p-3 transition hover:border-blue hover:shadow-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-ink truncate">{res.filename}</span>
                  <span className="rounded-full bg-paper px-2 py-0.5 text-[10px] font-medium text-blue-ink border border-line">
                    {res.matched_field}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted line-clamp-2">{res.snippet}</p>
              </a>
            ))}
          </div>
        </div>
      )}

      {/* Body */}
      <div className="mt-6">
        {isPending ? (
          <LibrarySkeleton view={libraryView} />
        ) : error ? (
          <ErrorState
            title="Couldn’t load your documents"
            description="Check that VoxMind is running and try again."
            action={<Button onClick={() => refetch()}>Try again</Button>}
          />
        ) : (files?.length ?? 0) === 0 ? (
          <EmptyState
            title="No documents yet."
            description="Upload a file from Home and it’ll show up here."
          />
        ) : visible.length === 0 ? (
          <EmptyState
            title="Nothing matches that."
            description="Try a different search or clear the status filter."
          />
        ) : libraryView === 'grid' ? (
          <StaggerGroup className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {visible.map((file) => (
              <StaggerItem key={file.id}>
                <FileCard
                  file={file}
                  selected={selected.has(file.id)}
                  onSelectChange={
                    selectionMode ? (on) => toggleOne(file.id, on) : undefined
                  }
                />
              </StaggerItem>
            ))}
          </StaggerGroup>
        ) : (
          <StaggerGroup className="space-y-2.5">
            {visible.map((file) => (
              <StaggerItem key={file.id}>
                <FileRow
                  file={file}
                  selected={selected.has(file.id)}
                  onSelectChange={
                    selectionMode ? (on) => toggleOne(file.id, on) : undefined
                  }
                />
              </StaggerItem>
            ))}
          </StaggerGroup>
        )}

        {/* When not already selecting, a long-press-free way in: a hint row. */}
        {!selectionMode && visible.length > 0 && (
          <button
            type="button"
            onClick={() => visible[0] && toggleOne(visible[0].id, true)}
            className="mt-4 rounded-sm text-caption font-semibold text-blue-ink underline-offset-2 hover:underline"
          >
            Select documents
          </button>
        )}
      </div>

      <DeleteModal
        open={confirmOpen}
        files={selectedFiles}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={runDelete}
      />
    </div>
  );
}

function ViewToggle({
  active,
  onClick,
  label,
  children,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        'flex size-10 items-center justify-center transition-colors',
        active ? 'bg-blue text-white' : 'bg-card text-muted hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}

function DeleteModal({
  open,
  files,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  files: FileRead[];
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const single = files.length === 1;
  return (
    <Modal
      open={open}
      onClose={onCancel}
      tone="danger"
      title={single ? 'Delete this document?' : `Delete ${files.length} documents?`}
      description={
        single
          ? `“${files[0]?.original_filename}” and any audio made from it will be removed.`
          : 'These documents and any audio made from them will be removed.'
      }
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="danger" onClick={onConfirm}>
            Delete
          </Button>
        </>
      }
    >
      {/* State plainly that audio goes too — the cascade is easy to forget. */}
      <p className="text-caption text-muted">
        This also deletes the generated audio. You&rsquo;ll have a few seconds to
        undo.
      </p>
    </Modal>
  );
}

function LibrarySkeleton({ view }: { view: 'grid' | 'list' }) {
  if (view === 'list') {
    return (
      <div className="space-y-2">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-16 w-full rounded-lg" />
        ))}
      </div>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <Skeleton key={i} className="h-40 w-full rounded-lg" />
      ))}
    </div>
  );
}
