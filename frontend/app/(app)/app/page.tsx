'use client';

import { useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';

import { Companion } from '@/components/companion/Companion';
import { DropZone } from '@/components/files/DropZone';
import { StatusChip } from '@/components/files/StatusChip';
import { Card } from '@/components/ui/Card';
import { EmptyState, ProgressBar, Skeleton } from '@/components/ui/States';
import { ApiError } from '@/lib/api/client';
import { filesApi } from '@/lib/api/endpoints';
import { queryKeys, useFiles } from '@/lib/hooks/queries';
import { useAuthStore } from '@/lib/stores/auth';
import {
  formatFileType,
  formatImageCount,
  formatPageCount,
  formatRelative,
} from '@/lib/utils/format';
import { needsImageAnalysis } from '@/types/api';

interface QueueItem {
  id: string;
  name: string;
  progress: number;
  status: 'uploading' | 'done' | 'failed';
  error?: string;
}

export default function AppHomePage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const { data: files, isPending } = useFiles();
  const [queue, setQueue] = useState<QueueItem[]>([]);

  const recent = files?.slice(0, 5) ?? [];
  const firstRun = !isPending && (files?.length ?? 0) === 0;

  /**
   * Uploads run SEQUENTIALLY, matching Tier B/C concurrency of 1–2 jobs.
   * Firing them all at once would just queue them server-side while making the
   * UI claim more is happening than is.
   */
  const handleFiles = async (incoming: File[]) => {
    for (const file of incoming) {
      const id = `${file.name}-${Date.now()}-${Math.random()}`;
      setQueue((q) => [...q, { id, name: file.name, progress: 0, status: 'uploading' }]);

      try {
        const uploaded = await filesApi.upload(file, {
          onProgress: (percent) =>
            setQueue((q) =>
              q.map((item) => (item.id === id ? { ...item, progress: percent } : item)),
            ),
        });

        setQueue((q) =>
          q.map((item) =>
            item.id === id ? { ...item, progress: 100, status: 'done' } : item,
          ),
        );
        void queryClient.invalidateQueries({ queryKey: queryKeys.files });

        // The REQUIRED path auto-triggers: an image or scanned PDF has no text
        // at all until /process runs, so making the user click for it would be
        // pointless friction (Decision 3). The OPTIONAL embedded-image path is
        // never auto-triggered here — that stays the user's choice.
        if (needsImageAnalysis({ status: uploaded.status })) {
          void filesApi.process(uploaded.id).catch(() => undefined);
        }

        // A single upload goes straight to its result; a batch stays put so the
        // queue remains visible.
        if (incoming.length === 1) router.push(`/app/files/${uploaded.id}`);
      } catch (error) {
        const message =
          error instanceof ApiError ? error.message : 'Upload failed. Try again.';
        setQueue((q) =>
          q.map((item) =>
            item.id === id ? { ...item, status: 'failed', error: message } : item,
          ),
        );
        toast.error(message);
      }
    }
  };

  const greeting = firstRun
    ? 'Let’s start with your first document.'
    : 'Ready when you are.';

  return (
    <div className="mx-auto w-full max-w-app px-4 py-8 sm:px-6 sm:py-10">
      <div className="flex items-center gap-4">
        <Companion mood={queue.some((q) => q.status === 'uploading') ? 'thinking' : 'happy'} size="md" />
        <div>
          <h2 className="font-display text-h1 font-bold text-ink">
            {user?.name ? `Hi, ${user.name.split(' ')[0]}.` : 'Hi.'}
          </h2>
          <p className="text-body text-muted">{greeting}</p>
        </div>
      </div>

      <div className="mt-7">
        <DropZone onFiles={handleFiles} />
      </div>

      {queue.length > 0 && (
        <ul className="mt-5 space-y-2">
          {queue.map((item) => (
            <li key={item.id}>
              <Card className="flex items-center gap-4 p-3.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-label font-semibold text-ink">
                    {item.name}
                  </p>
                  {item.status === 'failed' ? (
                    <p className="text-caption text-coral-ink">{item.error}</p>
                  ) : (
                    <ProgressBar
                      // A real byte percentage — the ONE place a determinate bar
                      // is honest, since processing itself reports no progress.
                      value={item.status === 'done' ? 100 : item.progress}
                      className="mt-1.5"
                    />
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setQueue((q) => q.filter((i) => i.id !== item.id))}
                  aria-label={`Dismiss ${item.name}`}
                  className="rounded-sm p-1.5 text-muted hover:text-ink"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <section className="mt-10" aria-labelledby="recent-heading">
        <div className="flex items-baseline justify-between">
          <h3 id="recent-heading" className="font-display text-h2 font-bold text-ink">
            Recent
          </h3>
          {(files?.length ?? 0) > 5 && (
            <Link
              href="/app/files"
              className="rounded-sm text-caption font-semibold text-blue-ink underline-offset-2 hover:underline"
            >
              See all
            </Link>
          )}
        </div>

        {isPending ? (
          <div className="mt-4 space-y-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-16 w-full rounded-lg" />
            ))}
          </div>
        ) : firstRun ? (
          <EmptyState
            className="mt-2"
            title="Nothing here yet."
            description="Drop in a PDF, a Word file, or a photo of a page and VoxMind will read it out loud."
          />
        ) : (
          <ul className="mt-4 space-y-2">
            {recent.map((file) => {
              const meta = [
                formatFileType(file.file_type),
                formatPageCount(file.page_count),
                formatImageCount(file.embedded_image_count),
                formatRelative(file.created_at),
              ].filter(Boolean);

              return (
                <li key={file.id}>
                  <Link href={`/app/files/${file.id}`} className="block rounded-lg">
                    <Card className="flex items-center gap-4 p-4 transition-transform duration-[140ms] hover:-translate-y-0.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-display text-h3 font-bold text-ink">
                          {file.original_filename}
                        </p>
                        <p className="mt-0.5 truncate text-caption text-muted">
                          {meta.join(' · ')}
                        </p>
                      </div>
                      <StatusChip status={file.status} />
                    </Card>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
