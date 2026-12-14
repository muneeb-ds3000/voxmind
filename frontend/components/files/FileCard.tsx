'use client';

/**
 * File card (grid) and file row (list) for the library (brief §9.2, §11).
 *
 * Both are the same data in two shapes; the library's grid/list toggle picks
 * which. Selection is opt-in: when `onSelectChange` is passed a checkbox
 * appears, and clicking the body toggles selection instead of navigating, so
 * multi-select and open never fight each other.
 */

import { Folder, Trash2 } from 'lucide-react';
import Link from 'next/link';

import { FileTypeIcon } from '@/components/files/FileTypeIcon';
import { StatusChip } from '@/components/files/StatusChip';
import { Checkbox } from '@/components/ui/Checkbox';
import { SpotlightCard } from '@/components/ui/Motion';
import { cn } from '@/lib/utils/cn';
import { fileDetailHref } from '@/lib/utils/routes';
import {
  formatBytes,
  formatFileType,
  formatImageCount,
  formatPageCount,
  formatRelative,
} from '@/lib/utils/format';
import type { DocumentCollection, FileRead } from '@/types/api';

function metaLine(file: FileRead): string {
  return [
    formatFileType(file.file_type),
    formatPageCount(file.page_count),
    formatImageCount(file.embedded_image_count),
    formatBytes(file.size_bytes),
  ]
    .filter(Boolean)
    .join(' · ');
}

interface FileItemProps {
  file: FileRead;
  selected?: boolean;
  onSelectChange?: (selected: boolean) => void;
  collections?: DocumentCollection[];
  onAssignCollection?: (fileId: number, collectionId: number | null) => void;
  onDelete?: (file: FileRead) => void;
}

export function FileCard({
  file,
  selected,
  onSelectChange,
  collections,
  onAssignCollection,
  onDelete,
}: FileItemProps) {
  const selectable = onSelectChange !== undefined;
  const folder = collections?.find((c) => c.id === file.collection_id) ?? null;

  const body = (
    <SpotlightCard
      tone={file.status === 'COMPLETED' ? 'mint' : file.status === 'FAILED' ? 'coral' : 'blue'}
      className={cn(
        'flex h-full flex-col p-5',
        selected && 'border-blue ring-2 ring-blue/20',
      )}
    >
      <div className={cn('flex items-start justify-between gap-2', onDelete && !selectable && 'pr-8')}>
        <span className="flex size-10 items-center justify-center rounded-md bg-paper-alt text-blue-ink">
          <FileTypeIcon fileType={file.file_type} category={file.category} />
        </span>
        {selectable ? (
          <Checkbox
            checked={Boolean(selected)}
            onChange={onSelectChange}
            aria-label={`Select ${file.original_filename}`}
          />
        ) : (
          <StatusChip status={file.status} />
        )}
      </div>

      <p className="mt-3.5 line-clamp-2 font-display text-h3 font-bold text-ink">
        {file.original_filename}
      </p>
      <p className="mt-1 text-caption text-muted">{metaLine(file)}</p>

      {folder && (
        <div className="mt-2">
          <span
            className="inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold"
            style={{
              borderColor: `${folder.color}45`,
              backgroundColor: `${folder.color}14`,
              color: folder.color,
            }}
          >
            <Folder className="size-2.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{folder.name}</span>
          </span>
        </div>
      )}

      <div
        className={cn(
          'mt-auto flex items-center justify-between gap-2 pt-3 text-caption text-muted',
          onAssignCollection && !selectable && collections?.length ? 'pr-28' : '',
        )}
      >
        <span>{formatRelative(file.created_at)}</span>
        {!selectable && (
          <span className="font-semibold text-blue-ink opacity-0 transition-opacity duration-200 group-hover:opacity-100">
            Open in Studio →
          </span>
        )}
      </div>
      {selectable && (
        <div className="pt-2">
          <StatusChip status={file.status} />
        </div>
      )}
    </SpotlightCard>
  );

  // In selection mode the whole card toggles; otherwise it's a link to detail.
  if (selectable) {
    return (
      <button
        type="button"
        onClick={() => onSelectChange(!selected)}
        className="block w-full rounded-lg text-left"
        aria-pressed={selected}
      >
        {body}
      </button>
    );
  }
  return (
    <div className="relative h-full">
      <Link href={fileDetailHref(file.id)} className="block h-full rounded-lg">
        {body}
      </Link>
      {onDelete && (
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onDelete(file);
          }}
          aria-label={`Remove ${file.original_filename}`}
          title="Remove document"
          className="absolute right-3.5 top-4.5 z-10 flex size-7 items-center justify-center rounded-md border border-transparent text-muted transition-colors hover:border-coral/30 hover:bg-coral-wash hover:text-coral focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral"
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
        </button>
      )}
      {onAssignCollection && collections && collections.length > 0 && (
        <select
          value={file.collection_id ?? ''}
          onChange={(e) => {
            const raw = e.target.value;
            onAssignCollection(file.id, raw === '' ? null : Number(raw));
          }}
          aria-label={`Assign ${file.original_filename} to folder`}
          title="Move to subject folder"
          className="absolute bottom-4 right-4 z-10 max-w-[104px] truncate rounded-md border border-line bg-paper-alt px-1.5 py-0.5 text-[10px] font-medium text-muted hover:border-blue hover:text-ink focus:border-blue focus:outline-none"
        >
          <option value="">{file.collection_id != null ? 'Remove from folder' : 'No folder'}</option>
          {collections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

export function FileRow({
  file,
  selected,
  onSelectChange,
  collections,
  onAssignCollection,
  onDelete,
}: FileItemProps) {
  const selectable = onSelectChange !== undefined;
  const folder = collections?.find((c) => c.id === file.collection_id) ?? null;

  return (
    <SpotlightCard
      tone={file.status === 'COMPLETED' ? 'mint' : file.status === 'FAILED' ? 'coral' : 'blue'}
      className={cn(
        'p-4',
        selected && 'border-blue ring-2 ring-blue/20',
      )}
    >
      <div className="flex items-center gap-3 sm:gap-4">
        {selectable && (
          <Checkbox
            checked={Boolean(selected)}
            onChange={onSelectChange}
            aria-label={`Select ${file.original_filename}`}
          />
        )}
        <Link
          href={fileDetailHref(file.id)}
          onClick={
            selectable
              ? (e) => {
                  e.preventDefault();
                  onSelectChange(!selected);
                }
              : undefined
          }
          className="flex min-w-0 flex-1 items-center gap-3 sm:gap-4 rounded-md focus-visible:outline-none"
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-paper-alt text-blue-ink">
            <FileTypeIcon fileType={file.file_type} category={file.category} className="size-4.5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <p className="truncate font-display text-h3 font-bold text-ink">
                {file.original_filename}
              </p>
              {folder && (
                <span
                  className="hidden sm:inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold"
                  style={{
                    borderColor: `${folder.color}45`,
                    backgroundColor: `${folder.color}14`,
                    color: folder.color,
                  }}
                >
                  <Folder className="size-2.5 shrink-0" aria-hidden="true" />
                  {folder.name}
                </span>
              )}
            </div>
            <p className="truncate text-caption text-muted">{metaLine(file)}</p>
          </div>
          <span className="hidden shrink-0 text-caption text-muted sm:block">
            {formatRelative(file.created_at)}
          </span>
        </Link>

        <div className="flex shrink-0 items-center gap-2">
          {!selectable && onAssignCollection && collections && collections.length > 0 && (
            <select
              value={file.collection_id ?? ''}
              onChange={(e) => {
                const raw = e.target.value;
                onAssignCollection(file.id, raw === '' ? null : Number(raw));
              }}
              aria-label={`Assign ${file.original_filename} to folder`}
              title="Move to subject folder"
              className="w-[104px] truncate rounded-md border border-line bg-paper-alt px-1.5 py-1 text-[10px] font-medium text-muted hover:border-blue hover:text-ink focus:border-blue focus:outline-none"
            >
              <option value="">{file.collection_id != null ? 'Remove from folder' : 'No folder'}</option>
              {collections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
          <StatusChip status={file.status} />
          {!selectable && onDelete && (
            <button
              type="button"
              onClick={() => onDelete(file)}
              aria-label={`Remove ${file.original_filename}`}
              title="Remove document"
              className="flex size-7 items-center justify-center rounded-md border border-transparent text-muted transition-colors hover:border-coral/30 hover:bg-coral-wash hover:text-coral focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </SpotlightCard>
  );
}
