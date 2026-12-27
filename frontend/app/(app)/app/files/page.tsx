'use client';

import {
  Bot,
  ClipboardPaste,
  FileImage,
  Folder,
  FolderPlus,
  LayoutGrid,
  List,
  Plus,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';

import { CollectionChatModal } from '@/components/files/CollectionChatModal';
import { FileCard, FileRow } from '@/components/files/FileCard';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Modal } from '@/components/ui/Modal';
import { FadeInView, StaggerGroup, StaggerItem } from '@/components/ui/Motion';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';
import {
  useAssignCollection,
  useBulkAssignCollection,
  useCollections,
  useCreateCollection,
  useDeleteCollection,
  useFiles,
  useTierValue,
  useUndoableFileDelete,
} from '@/lib/hooks/queries';
import { useDebounce } from '@/lib/hooks/useDebounce';
import { usePasteTextModalStore } from '@/lib/stores/pasteTextModal';
import { setPref, usePrefs } from '@/lib/stores/prefs';
import { searchApi, type FileSearchResult } from '@/lib/api/endpoints';
import { useMediaToken } from '@/lib/api/mediaToken';
import { fileDetailHref } from '@/lib/utils/routes';
import { cn } from '@/lib/utils/cn';
import { STATUS_LABEL } from '@/lib/utils/format';
import { canExplain, type FileRead, type ProcessingStatus } from '@/types/api';

type SortKey = 'date' | 'name';
type CollectionFilter = 'ALL' | 'UNFILED' | number;
const UNDO_MS = 5000;

const FOLDER_COLORS = [
  '#2563EB',
  '#059669',
  '#D97706',
  '#7C3AED',
  '#DC2626',
  '#0F766E',
];

const STATUS_FILTERS: (ProcessingStatus | 'ALL')[] = [
  'ALL',
  'EXTRACTED',
  'COMPLETED',
  'PENDING_OCR',
  'FAILED',
];

export default function DocumentsPage() {
  const { data: files, isPending, error, refetch } = useFiles();
  const { data: collections = [] } = useCollections();
  const tier = useTierValue();
  const createCollection = useCreateCollection();
  const deleteCollection = useDeleteCollection();
  const assignCollection = useAssignCollection();
  const bulkAssignCollection = useBulkAssignCollection();
  const { stage } = useUndoableFileDelete();
  const { libraryView, libraryCardStyle } = usePrefs();
  const mediaToken = useMediaToken();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<ProcessingStatus | 'ALL'>('ALL');
  const [collectionFilter, setCollectionFilter] = useState<CollectionFilter>('ALL');
  const [sort, setSort] = useState<SortKey>('date');
  const [isSelecting, setIsSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [deleteTargetIds, setDeleteTargetIds] = useState<number[] | null>(null);

  // Subject Folder creation & cross-doc AI chat states
  const [isNewFolderOpen, setIsNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderColor, setNewFolderColor] = useState(FOLDER_COLORS[0]);
  const [folderChatOpen, setFolderChatOpen] = useState(false);
  const [bulkFolderTarget, setBulkFolderTarget] = useState<string>('');

  const debouncedSearch = useDebounce(search, 300);
  const trimmedSearch = debouncedSearch.trim();
  const hasSearchQuery = trimmedSearch.length >= 2;
  const [searchState, setSearchState] = useState<{
    query: string;
    results: FileSearchResult[];
  }>({ query: '', results: [] });

  useEffect(() => {
    if (!hasSearchQuery) return;
    let active = true;
    searchApi
      .search(trimmedSearch)
      .then((res) => {
        if (active) setSearchState({ query: trimmedSearch, results: res });
      })
      .catch(() => {
        if (active) setSearchState({ query: trimmedSearch, results: [] });
      });
    return () => {
      active = false;
    };
  }, [hasSearchQuery, trimmedSearch]);

  const searchResults =
    hasSearchQuery && searchState.query === trimmedSearch ? searchState.results : [];

  const unfiledCount = useMemo(
    () => (files ?? []).filter((f) => f.collection_id == null).length,
    [files],
  );

  const activeCollection = useMemo(
    () =>
      typeof collectionFilter === 'number'
        ? collections.find((c) => c.id === collectionFilter) ?? null
        : null,
    [collections, collectionFilter],
  );

  const visible = useMemo(() => {
    if (!files) return [];
    const term = debouncedSearch.trim().toLowerCase();
    const filtered = files.filter((f) => {
      const matchesSearch = !term || f.original_filename.toLowerCase().includes(term);
      const matchesStatus = statusFilter === 'ALL' || f.status === statusFilter;
      const matchesCollection =
        collectionFilter === 'ALL'
          ? true
          : collectionFilter === 'UNFILED'
            ? f.collection_id == null
            : f.collection_id === collectionFilter;
      return matchesSearch && matchesStatus && matchesCollection;
    });
    return [...filtered].sort((a, b) =>
      sort === 'name'
        ? a.original_filename.localeCompare(b.original_filename)
        : b.created_at.localeCompare(a.created_at),
    );
  }, [files, debouncedSearch, statusFilter, collectionFilter, sort]);

  const selectionMode = isSelecting || selected.size > 0;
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

  const deleteModalFiles = useMemo(
    () =>
      deleteTargetIds
        ? (files ?? []).filter((f) => deleteTargetIds.includes(f.id))
        : [],
    [deleteTargetIds, files],
  );

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    try {
      const created = await createCollection.mutateAsync({
        name: trimmed,
        color: newFolderColor,
      });
      toast.success(`Folder “${created.name}” created.`);
      setNewFolderName('');
      setIsNewFolderOpen(false);
      setCollectionFilter(created.id);
    } catch {
      toast.error('Could not create folder.');
    }
  };

  const handleDeleteFolder = async (colId: number, colName: string) => {
    try {
      await deleteCollection.mutateAsync(colId);
      if (collectionFilter === colId) setCollectionFilter('ALL');
      toast.success(`Deleted folder “${colName}”. Documents remain in your library.`);
    } catch {
      toast.error('Could not delete folder.');
    }
  };

  const handleSingleAssign = async (fileId: number, colId: number | null) => {
    try {
      await assignCollection.mutateAsync({ fileId, collectionId: colId });
      toast.success(colId === null ? 'Removed from folder.' : 'Moved to folder.');
    } catch {
      toast.error('Failed to assign folder.');
    }
  };

  const handleBulkMove = async () => {
    if (selected.size === 0 || !bulkFolderTarget) return;
    const colId = bulkFolderTarget === 'unfiled' ? null : Number(bulkFolderTarget);
    try {
      await bulkAssignCollection.mutateAsync({
        fileIds: [...selected],
        collectionId: colId,
      });
      toast.success(
        `Updated folder for ${selected.size} document${selected.size === 1 ? '' : 's'}.`,
      );
      setSelected(new Set());
      setIsSelecting(false);
      setBulkFolderTarget('');
    } catch {
      toast.error('Could not move selected documents.');
    }
  };

  const runDelete = () => {
    const ids = deleteTargetIds ?? [];
    if (ids.length === 0) return;
    const names = deleteModalFiles.map((f) => f.original_filename);
    setDeleteTargetIds(null);
    const remaining = new Set(selected);
    ids.forEach((id) => remaining.delete(id));
    setSelected(remaining);
    if (remaining.size === 0) {
      setIsSelecting(false);
    }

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
    <div className="mx-auto w-full max-w-app px-5 py-5 sm:px-8 sm:py-6 lg:px-10">
      {/* Subject Folders Strip */}
      <FadeInView className="mb-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setCollectionFilter('ALL')}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors',
            collectionFilter === 'ALL'
              ? 'border-blue bg-blue text-white'
              : 'border-line bg-card text-ink hover:border-blue/40',
          )}
        >
          <span>All Documents</span>
          <span className="opacity-75">({files?.length ?? 0})</span>
        </button>

        <button
          type="button"
          onClick={() => setCollectionFilter('UNFILED')}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors',
            collectionFilter === 'UNFILED'
              ? 'border-blue bg-blue text-white'
              : 'border-line bg-card text-muted hover:border-blue/40 hover:text-ink',
          )}
        >
          <span>Unfiled</span>
          <span className="opacity-75">({unfiledCount})</span>
        </button>

        {collections.map((col) => {
          const active = collectionFilter === col.id;
          const count =
            col.file_count ??
            (files ?? []).filter((f) => f.collection_id === col.id).length;
          return (
            <div key={col.id} className="inline-flex items-center">
              <button
                type="button"
                onClick={() => setCollectionFilter(col.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors',
                  active
                    ? 'border-ink bg-ink text-paper shadow-xs'
                    : 'border-line bg-card text-ink hover:border-blue/40',
                )}
              >
                <span
                  className="size-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: col.color }}
                />
                <Folder className="size-3.5 shrink-0 opacity-80" aria-hidden="true" />
                <span>{col.name}</span>
                <span className="opacity-70">({count})</span>
              </button>
              {active && (
                <button
                  type="button"
                  onClick={() => void handleDeleteFolder(col.id, col.name)}
                  title={`Delete folder “${col.name}”`}
                  aria-label={`Delete folder ${col.name}`}
                  className="ml-1 rounded-full p-1 text-muted hover:bg-coral-wash hover:text-coral transition-colors"
                >
                  <Trash2 className="size-3.5" />
                </button>
              )}
            </div>
          );
        })}

        <Button
          size="sm"
          variant="secondary"
          leadingIcon={<FolderPlus className="size-3.5" />}
          onClick={() => setIsNewFolderOpen((v) => !v)}
          className="h-8 rounded-full px-3 text-xs"
        >
          New Folder
        </Button>

        <Button
          size="sm"
          variant="secondary"
          leadingIcon={<ClipboardPaste className="size-3.5 text-blue-ink" />}
          onClick={() =>
            usePasteTextModalStore
              .getState()
              .open({ collectionId: typeof collectionFilter === 'number' ? collectionFilter : null })
          }
          className="h-8 rounded-full px-3 text-xs"
        >
          Paste text
        </Button>

        {activeCollection && (
          <Button
            size="sm"
            variant="primary"
            leadingIcon={<Bot className="size-3.5" />}
            onClick={() => setFolderChatOpen(true)}
            className="ml-auto h-8 rounded-full px-3.5 text-xs"
          >
            Ask Folder AI ({activeCollection.name})
          </Button>
        )}
      </FadeInView>

      {isNewFolderOpen && (
        <form
          onSubmit={handleCreateFolder}
          className="mb-5 flex flex-wrap items-center gap-2.5 rounded-xl border border-blue/30 bg-blue-wash/25 p-3"
        >
          <input
            type="text"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder="Subject folder name (e.g., Operating Systems, Calculus)…"
            maxLength={120}
            autoFocus
            className="min-w-[220px] flex-1 rounded-lg border border-line bg-card px-3 py-1.5 text-xs text-ink placeholder:text-muted focus:border-blue focus:outline-none"
          />
          <div className="flex items-center gap-1.5" role="group" aria-label="Folder color">
            {FOLDER_COLORS.map((hex) => (
              <button
                key={hex}
                type="button"
                onClick={() => setNewFolderColor(hex)}
                aria-label={`Color ${hex}`}
                className={cn(
                  'size-5 rounded-full border-2 transition-transform',
                  newFolderColor === hex ? 'scale-110 border-ink' : 'border-transparent',
                )}
                style={{ backgroundColor: hex }}
              />
            ))}
          </div>
          <Button
            type="submit"
            size="sm"
            loading={createCollection.isPending}
            disabled={!newFolderName.trim()}
            leadingIcon={<Plus className="size-3.5" />}
          >
            Create
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setIsNewFolderOpen(false)}
          >
            Cancel
          </Button>
        </form>
      )}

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

          {libraryView === 'grid' && (
            <div
              role="group"
              aria-label="Card display style"
              className="flex overflow-hidden rounded-md border-[1.5px] border-line"
            >
              <button
                type="button"
                onClick={() => setPref('libraryCardStyle', 'minimal')}
                aria-pressed={libraryCardStyle === 'minimal'}
                title="Minimal document cards"
                className={cn(
                  'inline-flex h-10 items-center gap-1.5 px-2.5 text-caption font-semibold transition-colors',
                  libraryCardStyle === 'minimal'
                    ? 'bg-blue text-white'
                    : 'bg-card text-muted hover:text-ink',
                )}
              >
                <Square className="size-3.5" aria-hidden="true" />
                <span className="hidden md:inline">Minimal</span>
              </button>
              <button
                type="button"
                onClick={() => setPref('libraryCardStyle', 'preview')}
                aria-pressed={libraryCardStyle === 'preview'}
                title="Show Page 1 preview thumbnail on cards"
                className={cn(
                  'inline-flex h-10 items-center gap-1.5 border-l border-line px-2.5 text-caption font-semibold transition-colors',
                  libraryCardStyle === 'preview'
                    ? 'bg-blue text-white'
                    : 'bg-card text-muted hover:text-ink',
                )}
              >
                <FileImage className="size-3.5" aria-hidden="true" />
                <span className="hidden md:inline">Preview</span>
              </button>
            </div>
          )}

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

          {visible.length > 0 && (
            <Button
              size="sm"
              variant={selectionMode ? 'primary' : 'secondary'}
              onClick={() => {
                if (selectionMode) {
                  setSelected(new Set());
                  setIsSelecting(false);
                } else {
                  setIsSelecting(true);
                }
              }}
              className="h-10 shrink-0 px-3"
            >
              {selectionMode ? 'Done' : 'Select'}
            </Button>
          )}
        </div>
      </FadeInView>

      {/* Selection bar */}
      {selectionMode && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-md border-[1.5px] border-blue/25 bg-blue-wash px-4 py-2.5">
          <Checkbox
            checked={allVisibleSelected}
            indeterminate={someVisibleSelected && !allVisibleSelected}
            onChange={toggleAll}
            aria-label="Select all"
          />
          <span className="flex-1 text-label font-semibold text-blue-ink">
            {selected.size} selected
          </span>
          {collections.length > 0 && (
            <div className="flex items-center gap-1.5">
              <select
                value={bulkFolderTarget}
                onChange={(e) => setBulkFolderTarget(e.target.value)}
                aria-label="Choose target folder"
                className="rounded-md border border-blue/30 bg-card px-2.5 py-1.5 text-xs font-medium text-ink focus:border-blue"
              >
                <option value="">Move to folder…</option>
                <option value="unfiled">Remove from folder (Unfiled)</option>
                {collections.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name}
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                variant="secondary"
                disabled={selected.size === 0 || !bulkFolderTarget}
                loading={bulkAssignCollection.isPending}
                onClick={() => void handleBulkMove()}
              >
                Move
              </Button>
            </div>
          )}
          <Button
            size="sm"
            variant="danger"
            disabled={selected.size === 0}
            leadingIcon={<Trash2 className="size-3.5" aria-hidden="true" />}
            onClick={() => setDeleteTargetIds([...selected])}
          >
            Delete
          </Button>
          <button
            type="button"
            onClick={() => {
              setSelected(new Set());
              setIsSelecting(false);
            }}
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
              <Link
                key={`${res.file_id}-${res.matched_field}`}
                href={fileDetailHref(res.file_id)}
                className="rounded-lg border border-line bg-card p-3 transition hover:border-blue hover:shadow-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-ink truncate">{res.filename}</span>
                  <span className="rounded-full bg-paper px-2 py-0.5 text-[10px] font-medium text-blue-ink border border-line">
                    {res.matched_field}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted line-clamp-2">{res.snippet}</p>
              </Link>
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
            description="Try a different search, folder, or status filter."
          />
        ) : libraryView === 'grid' ? (
          <StaggerGroup
            key={`grid-${collectionFilter}-${statusFilter}-${sort}-${visible.map((f) => f.id).join(',')}`}
            scrollReveal={false}
            className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
          >
            {visible.map((file) => (
              <StaggerItem key={file.id}>
                <FileCard
                  file={file}
                  selected={selected.has(file.id)}
                  collections={collections}
                  cardStyle={libraryCardStyle}
                  mediaToken={mediaToken}
                  onAssignCollection={(fId, cId) => void handleSingleAssign(fId, cId)}
                  onDelete={(f) => setDeleteTargetIds([f.id])}
                  onSelectChange={
                    selectionMode ? (on) => toggleOne(file.id, on) : undefined
                  }
                />
              </StaggerItem>
            ))}
          </StaggerGroup>
        ) : (
          <StaggerGroup
            key={`list-${collectionFilter}-${statusFilter}-${sort}-${visible.map((f) => f.id).join(',')}`}
            scrollReveal={false}
            className="space-y-2.5"
          >
            {visible.map((file) => (
              <StaggerItem key={file.id}>
                <FileRow
                  file={file}
                  selected={selected.has(file.id)}
                  collections={collections}
                  onAssignCollection={(fId, cId) => void handleSingleAssign(fId, cId)}
                  onDelete={(f) => setDeleteTargetIds([f.id])}
                  onSelectChange={
                    selectionMode ? (on) => toggleOne(file.id, on) : undefined
                  }
                />
              </StaggerItem>
            ))}
          </StaggerGroup>
        )}
      </div>

      <DeleteModal
        open={deleteTargetIds !== null && deleteModalFiles.length > 0}
        files={deleteModalFiles}
        onCancel={() => setDeleteTargetIds(null)}
        onConfirm={runDelete}
      />

      <CollectionChatModal
        isOpen={folderChatOpen}
        onClose={() => setFolderChatOpen(false)}
        collection={activeCollection}
        canUseAi={canExplain(tier)}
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
