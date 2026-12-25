'use client';

/**
 * Sidebar upload action.
 *
 * Two deliberate behaviours:
 *
 * 1. It is HIDDEN on the app home page. That page already leads with the
 *    dropzone and its own "Browse files" button, so a second control pointing
 *    at the same thing was noise — and it used to be worse than noise: it
 *    linked to `/app?upload=1`, which from `/app` was a no-op navigation that
 *    looked like a dead button.
 *
 * 2. Everywhere else it opens the file picker immediately, rather than routing
 *    to the home page and making the user click "Browse files" as a second
 *    step. This is why the input lives here instead of on the home page: a
 *    browser only opens a file dialog from a user gesture, and a gesture does
 *    not survive a route change — "navigate, then auto-open" cannot work. Owning
 *    the input locally keeps it to one click from any screen.
 *
 * On success it goes straight to the document's result screen, which is where
 * the extracted text appears.
 */

import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { fileDetailHref } from '@/lib/utils/routes';

import { useDuplicateUpload } from '@/components/files/DuplicateFileModal';
import { ApiError } from '@/lib/api/client';
import { queryKeys } from '@/lib/hooks/queries';
import { requestGuardedNavigate } from '@/lib/stores/unsavedGuard';
import { cn } from '@/lib/utils/cn';

export function SidebarUpload({
  collapsed = false,
  onNavigate,
}: {
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const { uploadFile, duplicateModal } = useDuplicateUpload({
    onOpenExisting: () => onNavigate?.(),
  });

  // The home page owns uploading; showing this there would be two buttons for
  // one job.
  if (pathname === '/app') return null;

  const handleFiles = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    let lastId: number | null = null;
    let successCount = 0;

    for (const file of files) {
      try {
        const result = await uploadFile(file);
        if (result.status === 'uploaded') {
          lastId = result.file.id;
          successCount++;
        } else if (result.status === 'opened') {
          if (successCount > 0) {
            void queryClient.invalidateQueries({ queryKey: queryKeys.files });
          }
          setBusy(false);
          return;
        }
      } catch (error) {
        toast.error(
          error instanceof ApiError ? error.message : `Failed to upload ${file.name}.`,
        );
      }
    }
    setBusy(false);
    void queryClient.invalidateQueries({ queryKey: queryKeys.files });

    if (successCount > 0) {
      toast.success(
        successCount === 1
          ? 'Document uploaded successfully.'
          : `${successCount} documents uploaded successfully.`,
      );
      onNavigate?.();
      if (files.length === 1 && lastId) {
        const targetId = lastId;
        requestGuardedNavigate(() => router.push(fileDetailHref(targetId)));
      } else {
        requestGuardedNavigate(() => router.push('/app/files'));
      }
    }
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        accept=".pdf,.docx,.doc,.txt,.epub,.pptx,.ppt,.rtf,.md,.markdown,.jpg,.jpeg,.png,.tiff,.tif,.heic,.heif,.webp"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          // Reset first, so picking the same file twice still fires onChange.
          event.target.value = '';
          if (files.length > 0) void handleFiles(files);
        }}
      />
      <button
        type="button"
        disabled={busy}
        onClick={() => inputRef.current?.click()}
        title={collapsed ? 'Upload' : undefined}
        className={cn(
          'mb-6 inline-flex items-center justify-center gap-2 rounded-md bg-blue',
          'font-display font-bold text-white transition-all duration-[140ms]',
          'ease-[var(--ease-spring)] hover:bg-blue-ink active:scale-[0.97]',
          'disabled:cursor-not-allowed disabled:opacity-60',
          collapsed ? 'h-11 w-full' : 'h-11 w-full px-4',
        )}
      >
        <Plus className="size-4" aria-hidden="true" />
        {!collapsed && (busy ? 'Uploading…' : 'Upload')}
      </button>
      {duplicateModal}
    </>
  );
}
