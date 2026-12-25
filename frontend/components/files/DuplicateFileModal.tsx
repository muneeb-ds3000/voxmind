'use client';

import { FileText } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { ApiError } from '@/lib/api/client';
import { filesApi } from '@/lib/api/endpoints';
import { requestGuardedNavigate } from '../../lib/stores/unsavedGuard';
import { formatBytes, formatRelative } from '@/lib/utils/format';
import { fileDetailHref } from '@/lib/utils/routes';
import type { DuplicateFileExisting, FileRead } from '@/types/api';

export type DuplicateChoice = 'open' | 'copy' | 'cancel';

export interface DuplicatePromptState {
  filename: string;
  existing: DuplicateFileExisting;
}

export function isDuplicateFileError(
  error: unknown,
): error is ApiError & { data: { existing_file: DuplicateFileExisting } } {
  if (!(error instanceof ApiError)) return false;
  if (error.code !== 'DUPLICATE_FILE') return false;
  const existing = error.data?.existing_file;
  return Boolean(existing && typeof existing === 'object' && 'id' in existing);
}

export interface DuplicateFileModalProps {
  open: boolean;
  filename: string;
  existing: DuplicateFileExisting | null;
  onOpenExisting: () => void;
  onUploadCopy: () => void;
  onClose: () => void;
}

export function DuplicateFileModal({
  open,
  filename,
  existing,
  onOpenExisting,
  onUploadCopy,
  onClose,
}: DuplicateFileModalProps) {
  const uploadedWhen = existing?.created_at ? formatRelative(existing.created_at) : null;
  const uploadedSize = existing ? formatBytes(existing.size_bytes) : null;
  const meta = [uploadedSize, uploadedWhen ? `uploaded ${uploadedWhen}` : null]
    .filter(Boolean)
    .join(' · ');

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="File already in your library"
      description={
        filename
          ? `"${filename}" has the exact same content as a document you already uploaded.`
          : 'This file has the exact same content as a document you already uploaded.'
      }
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={onUploadCopy}>
            Upload copy anyway
          </Button>
          <Button type="button" variant="primary" size="sm" onClick={onOpenExisting}>
            Open existing
          </Button>
        </div>
      }
    >
      {existing && (
        <div className="flex items-center gap-3 rounded-lg border border-line bg-paper-alt p-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-md border border-line bg-card text-blue-ink">
            <FileText className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-label font-semibold text-ink">
              {existing.original_filename}
            </p>
            {meta && <p className="truncate text-caption text-muted">{meta}</p>}
          </div>
        </div>
      )}
    </Modal>
  );
}

export type DuplicateUploadOutcome =
  | { status: 'uploaded'; file: FileRead }
  | { status: 'opened'; fileId: number }
  | { status: 'cancelled' };

export function useDuplicateUpload(options?: { onOpenExisting?: (fileId: number) => void }) {
  const router = useRouter();
  const [prompt, setPrompt] = useState<DuplicatePromptState | null>(null);
  const resolverRef = useRef<((choice: DuplicateChoice) => void) | null>(null);
  const onOpenExistingRef = options?.onOpenExisting;

  const resolvePrompt = useCallback((choice: DuplicateChoice) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setPrompt(null);
    resolve?.(choice);
  }, []);

  const askDuplicate = useCallback(
    (filename: string, existing: DuplicateFileExisting) =>
      new Promise<DuplicateChoice>((resolve) => {
        if (resolverRef.current) resolverRef.current('cancel');
        resolverRef.current = resolve;
        setPrompt({ filename, existing });
      }),
    [],
  );

  const uploadFile = useCallback(
    async (
      file: File,
      handlers?: { onProgress?: (p: number) => void; signal?: AbortSignal },
    ): Promise<DuplicateUploadOutcome> => {
      try {
        const uploaded = await filesApi.upload(file, handlers);
        return { status: 'uploaded', file: uploaded };
      } catch (error) {
        if (!isDuplicateFileError(error)) {
          throw error;
        }
        const existing = error.data.existing_file;
        const choice = await askDuplicate(file.name, existing);
        if (choice === 'open') {
          onOpenExistingRef?.(existing.id);
          requestGuardedNavigate(() => router.push(fileDetailHref(existing.id)));
          return { status: 'opened', fileId: existing.id };
        }
        if (choice === 'copy') {
          const uploaded = await filesApi.upload(file, {
            ...handlers,
            allowDuplicate: true,
          });
          return { status: 'uploaded', file: uploaded };
        }
        return { status: 'cancelled' };
      }
    },
    [askDuplicate, onOpenExistingRef, router],
  );

  const duplicateModal = (
    <DuplicateFileModal
      open={prompt !== null}
      filename={prompt?.filename ?? ''}
      existing={prompt?.existing ?? null}
      onOpenExisting={() => resolvePrompt('open')}
      onUploadCopy={() => resolvePrompt('copy')}
      onClose={() => resolvePrompt('cancel')}
    />
  );

  return { uploadFile, duplicateModal };
}
