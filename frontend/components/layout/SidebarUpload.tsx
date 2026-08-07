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

import { ApiError } from '@/lib/api/client';
import { filesApi } from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/hooks/queries';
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

  // The home page owns uploading; showing this there would be two buttons for
  // one job.
  if (pathname === '/app') return null;

  const handleFile = async (file: File) => {
    setBusy(true);
    try {
      const uploaded = await filesApi.upload(file);
      void queryClient.invalidateQueries({ queryKey: queryKeys.files });
      onNavigate?.();
      router.push(`/app/files/${uploaded.id}`);
    } catch (error) {
      toast.error(
        error instanceof ApiError ? error.message : 'Upload failed. Try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        className="hidden"
        accept=".pdf,.docx,.doc,.txt,.epub,.pptx,.ppt,.rtf,.md,.markdown,.jpg,.jpeg,.png,.tiff,.tif,.heic,.heif,.webp"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Reset first, so picking the same file twice still fires onChange.
          event.target.value = '';
          if (file) void handleFile(file);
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
    </>
  );
}
