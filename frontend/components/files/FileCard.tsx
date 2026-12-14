'use client';

/**
 * File card (grid — Minimal or Page 1 Preview) and file row (list) for the library.
 *
 * Selection is opt-in: when `onSelectChange` is passed a checkbox appears, and
 * clicking the body toggles selection instead of navigating, so multi-select
 * and open never fight each other.
 */

import { Folder, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { FileTypeIcon } from '@/components/files/FileTypeIcon';
import { StatusChip } from '@/components/files/StatusChip';
import { Checkbox } from '@/components/ui/Checkbox';
import { SpotlightCard } from '@/components/ui/Motion';
import { filesApi } from '@/lib/api/endpoints';
import type { LibraryCardStyle } from '@/lib/stores/prefs';
import { cn } from '@/lib/utils/cn';
import {
  formatBytes,
  formatFileType,
  formatImageCount,
  formatPageCount,
  formatRelative,
} from '@/lib/utils/format';
import { fileDetailHref } from '@/lib/utils/routes';
import type { DocumentCollection, FileRead } from '@/types/api';

const PAGE_PREVIEW_TYPES = new Set(['pdf', 'docx', 'doc', 'pptx', 'ppt']);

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

function resolveCardPreviewUrl(
  file: FileRead,
  mediaToken?: string | null,
): string | null {
  if (file.category === 'IMAGE') {
    return filesApi.rawMediaUrl(file.id, mediaToken);
  }
  const ext = (file.file_type || '').trim().toLowerCase().replace(/^\./, '');
  if (PAGE_PREVIEW_TYPES.has(ext)) {
    return filesApi.pageImageUrl(file.id, 0, mediaToken, { thumb: true });
  }
  return null;
}

interface FileItemProps {
  file: FileRead;
  selected?: boolean;
  onSelectChange?: (selected: boolean) => void;
  collections?: DocumentCollection[];
  onAssignCollection?: (fileId: number, collectionId: number | null) => void;
  onDelete?: (file: FileRead) => void;
  cardStyle?: LibraryCardStyle;
  mediaToken?: string | null;
}

export function FileCard({
  file,
  selected,
  onSelectChange,
  collections,
  onAssignCollection,
  onDelete,
  cardStyle = 'minimal',
  mediaToken,
}: FileItemProps) {
  const selectable = onSelectChange !== undefined;
  const folder = collections?.find((c) => c.id === file.collection_id) ?? null;
  const [imgState, setImgState] = useState<'loading' | 'loaded' | 'error'>('loading');

  const previewUrl =
    cardStyle === 'preview' ? resolveCardPreviewUrl(file, mediaToken) : null;
  const showImage = Boolean(previewUrl && imgState !== 'error');

  const body =
    cardStyle === 'preview' ? (
      <SpotlightCard
        tone={file.status === 'COMPLETED' ? 'mint' : file.status === 'FAILED' ? 'coral' : 'blue'}
        className={cn(
          'group flex h-full flex-col overflow-hidden p-0',
          selected && 'border-blue ring-2 ring-blue/20',
        )}
      >
        {/* Page 1 Live Thumbnail Cover */}
        <div className="relative h-44 w-full overflow-hidden border-b border-line bg-paper-alt">
          {showImage && previewUrl ? (
            <>
              {imgState === 'loading' && (
                <div className="absolute inset-0 animate-pulse bg-paper-alt" aria-hidden="true" />
              )}
              <div className="flex h-full w-full items-start justify-center bg-white/95">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previewUrl}
                  alt={`${file.original_filename} page 1 preview`}
                  loading="lazy"
                  onLoad={() => setImgState('loaded')}
                  onError={() => setImgState('error')}
                  className={cn(
                    'h-full w-full object-cover object-top transition-all duration-300 group-hover:scale-[1.03]',
                    imgState === 'loaded' ? 'opacity-100' : 'opacity-0',
                  )}
                />
              </div>
              <div
                className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-black/25 to-transparent"
                aria-hidden="true"
              />
            </>
          ) : (
            /* Styled miniature sheet fallback for plain text / markdown / epub / rtf */
            <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 bg-paper-alt/80 px-6 text-center">
              <div className="flex size-12 items-center justify-center rounded-xl border border-line bg-card text-blue-ink shadow-xs">
                <FileTypeIcon fileType={file.file_type} category={file.category} />
              </div>
              <div className="w-full max-w-[140px] space-y-1.5 opacity-50" aria-hidden="true">
                <div className="mx-auto h-1.5 w-3/4 rounded-full bg-muted/50" />
                <div className="mx-auto h-1.5 w-full rounded-full bg-muted/35" />
                <div className="mx-auto h-1.5 w-2/3 rounded-full bg-muted/35" />
              </div>
            </div>
          )}

          {/* Top-left format pill / selection checkbox */}
          <div className="absolute left-2.5 top-2.5 z-10 flex items-center gap-1.5">
            {selectable ? (
              <div className="rounded-md bg-card/90 p-0.5 shadow-xs backdrop-blur-xs">
                <Checkbox
                  checked={Boolean(selected)}
                  onChange={onSelectChange}
                  aria-label={`Select ${file.original_filename}`}
                />
              </div>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-md border border-line/80 bg-card/90 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-ink shadow-xs backdrop-blur-xs">
                {formatFileType(file.file_type)}
              </span>
            )}
          </div>

          {/* Top-right status badge (leaves room for delete button when hovered/present) */}
          <div
            className={cn(
              'absolute top-2.5 z-10',
              onDelete && !selectable ? 'right-11' : 'right-2.5',
            )}
          >
            <StatusChip status={file.status} />
          </div>
        </div>

        {/* Metadata Footer */}
        <div className="flex flex-1 flex-col p-4">
          <p className="line-clamp-2 font-display text-body font-bold leading-snug text-ink">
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
                Open →
              </span>
            )}
          </div>
        </div>
      </SpotlightCard>
    ) : (
      <SpotlightCard
        tone={file.status === 'COMPLETED' ? 'mint' : file.status === 'FAILED' ? 'coral' : 'blue'}
        className={cn(
          'group flex h-full flex-col p-5',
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
          className={cn(
            'absolute z-10 flex size-7 items-center justify-center rounded-md border transition-colors hover:border-coral/30 hover:bg-coral-wash hover:text-coral focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral',
            cardStyle === 'preview'
              ? 'right-2.5 top-2.5 border-line/80 bg-card/90 text-muted shadow-xs backdrop-blur-xs'
              : 'right-3.5 top-4.5 border-transparent text-muted',
          )}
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
          className="absolute bottom-3.5 right-3.5 z-10 max-w-[104px] truncate rounded-md border border-line bg-paper-alt px-1.5 py-0.5 text-[10px] font-medium text-muted hover:border-blue hover:text-ink focus:border-blue focus:outline-none"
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
