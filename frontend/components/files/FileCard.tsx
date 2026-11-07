'use client';

/**
 * File card (grid) and file row (list) for the library (brief §9.2, §11).
 *
 * Both are the same data in two shapes; the library's grid/list toggle picks
 * which. Selection is opt-in: when `onSelectChange` is passed a checkbox
 * appears, and clicking the body toggles selection instead of navigating, so
 * multi-select and open never fight each other.
 */

import Link from 'next/link';

import { FileTypeIcon } from '@/components/files/FileTypeIcon';
import { StatusChip } from '@/components/files/StatusChip';
import { Checkbox } from '@/components/ui/Checkbox';
import { SpotlightCard } from '@/components/ui/Motion';
import { cn } from '@/lib/utils/cn';
import {
  formatBytes,
  formatFileType,
  formatImageCount,
  formatPageCount,
  formatRelative,
} from '@/lib/utils/format';
import type { FileRead } from '@/types/api';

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
}

export function FileCard({ file, selected, onSelectChange }: FileItemProps) {
  const selectable = onSelectChange !== undefined;

  const body = (
    <SpotlightCard
      tone={file.status === 'COMPLETED' ? 'mint' : file.status === 'FAILED' ? 'coral' : 'blue'}
      className={cn(
        'flex h-full flex-col p-5',
        selected && 'border-blue ring-2 ring-blue/20',
      )}
    >
      <div className="flex items-start justify-between gap-2">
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
      <p className="mt-auto pt-3 text-caption text-muted">
        {formatRelative(file.created_at)}
      </p>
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
    <Link href={`/app/files/${file.id}`} className="block rounded-lg">
      {body}
    </Link>
  );
}

export function FileRow({ file, selected, onSelectChange }: FileItemProps) {
  const selectable = onSelectChange !== undefined;

  const inner = (
    <SpotlightCard
      tone={file.status === 'COMPLETED' ? 'mint' : file.status === 'FAILED' ? 'coral' : 'blue'}
      className={cn(
        'p-4',
        selected && 'border-blue ring-2 ring-blue/20',
      )}
    >
      <div className="flex items-center gap-4">
        {selectable && (
          <Checkbox
            checked={Boolean(selected)}
            onChange={onSelectChange}
            aria-label={`Select ${file.original_filename}`}
          />
        )}
        <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-paper-alt text-blue-ink">
          <FileTypeIcon fileType={file.file_type} category={file.category} className="size-4.5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-h3 font-bold text-ink">
            {file.original_filename}
          </p>
          <p className="truncate text-caption text-muted">{metaLine(file)}</p>
        </div>
        <span className="hidden shrink-0 text-caption text-muted sm:block">
          {formatRelative(file.created_at)}
        </span>
        <StatusChip status={file.status} />
      </div>
    </SpotlightCard>
  );

  if (selectable) {
    return (
      <button
        type="button"
        onClick={() => onSelectChange(!selected)}
        className="block w-full rounded-lg text-left"
        aria-pressed={selected}
      >
        {inner}
      </button>
    );
  }
  return (
    <Link href={`/app/files/${file.id}`} className="block rounded-lg">
      {inner}
    </Link>
  );
}
