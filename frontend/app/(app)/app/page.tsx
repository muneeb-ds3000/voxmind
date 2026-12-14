'use client';

import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, BookOpen, Cpu, FileText, Sparkles, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';

import { Companion } from '@/components/companion/Companion';
import { DropZone } from '@/components/files/DropZone';
import { useDuplicateUpload } from '@/components/files/DuplicateFileModal';
import { FileTypeIcon } from '@/components/files/FileTypeIcon';
import { StatusChip } from '@/components/files/StatusChip';
import { MagneticWrap } from '@/components/marketing/MagneticWrap';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { KineticHeadline } from '@/components/ui/KineticText';
import {
  FadeInView,
  SpotlightCard,
  StaggerGroup,
  StaggerItem,
} from '@/components/ui/Motion';
import { EmptyState, ProgressBar, Skeleton } from '@/components/ui/States';
import { ApiError } from '@/lib/api/client';
import { filesApi } from '@/lib/api/endpoints';
import { queryKeys, useFiles, useTier } from '@/lib/hooks/queries';
import { useAuthStore } from '@/lib/stores/auth';
import { fileDetailHref } from '@/lib/utils/routes';
import {
  formatBytes,
  formatFileType,
  formatImageCount,
  formatPageCount,
  formatRelative,
} from '@/lib/utils/format';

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
  const { data: tierInfo } = useTier();
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [loadingSample, setLoadingSample] = useState(false);
  const { uploadFile, duplicateModal } = useDuplicateUpload();

  const recent = files?.slice(0, 6) ?? [];
  const latestDoc = recent[0] ?? null;
  const firstRun = !isPending && (files?.length ?? 0) === 0;
  const totalDocs = files?.length ?? 0;
  const readyDocs = (files ?? []).filter(
    (f) => f.status === 'EXTRACTED' || f.status === 'COMPLETED',
  ).length;
  const totalBytes = (files ?? []).reduce((sum, f) => sum + f.size_bytes, 0);

  const handleLoadSample = async () => {
    setLoadingSample(true);
    try {
      const created = await filesApi.createSample();
      await queryClient.invalidateQueries({ queryKey: queryKeys.files });
      toast.success('Sample showcase document loaded.');
      router.push(fileDetailHref(created.id));
    } catch (error) {
      toast.error(
        error instanceof ApiError
          ? error.message
          : 'Couldn’t load the sample document.',
      );
    } finally {
      setLoadingSample(false);
    }
  };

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
        const result = await uploadFile(file, {
          onProgress: (percent) =>
            setQueue((q) =>
              q.map((item) => (item.id === id ? { ...item, progress: percent } : item)),
            ),
        });

        if (result.status !== 'uploaded') {
          setQueue((q) => q.filter((item) => item.id !== id));
          if (result.status === 'opened') return;
          continue;
        }

        const uploaded = result.file;
        setQueue((q) =>
          q.map((item) =>
            item.id === id ? { ...item, progress: 100, status: 'done' } : item,
          ),
        );
        void queryClient.invalidateQueries({ queryKey: queryKeys.files });

        // The REQUIRED OCR path is NOT triggered here any more. It used to be,
        // and it never once fired: the check read the status off the upload
        // response, which is built before the server's background extraction
        // runs and so is always UPLOADED — never PENDING_OCR. The backend now
        // chains OCR itself at the end of extraction, which also survives the
        // user closing the tab. See extraction/pipeline.run_extraction.

        // A single upload goes straight to its result; a batch stays put so the
        // queue remains visible.
        if (incoming.length === 1) router.push(fileDetailHref(uploaded.id));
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
    <div className="mx-auto w-full max-w-app px-5 py-5 sm:px-8 sm:py-6 lg:px-10">
      {/* Bento Workspace Pulse Header */}
      <FadeInView className="grid gap-4 lg:grid-cols-[1.25fr_0.75fr]">
        <SpotlightCard tone="blue" className="p-4 sm:p-5">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div className="flex items-center gap-4">
              <Companion
                mood={queue.some((q) => q.status === 'uploading') ? 'thinking' : 'happy'}
                size="md"
              />
              <div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-wash px-3 py-1 text-caption font-semibold text-blue-ink">
                  ✦ Local-first reading workspace
                </span>
                <KineticHeadline
                  as="h2"
                  lines={[user?.name ? `Hi, ${user.name.split(' ')[0]}.` : 'Hi.']}
                  className="mt-2 font-display text-h1 font-bold text-ink"
                />
                <p className="text-body text-muted">{greeting}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
              <MagneticWrap strength={0.22} maxOffset={8}>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={loadingSample}
                  leadingIcon={<Sparkles className="size-4 text-blue-ink" aria-hidden="true" />}
                  onClick={() => void handleLoadSample()}
                >
                  Try sample document
                </Button>
              </MagneticWrap>
            </div>
          </div>
        </SpotlightCard>

        <div className="grid grid-cols-2 gap-4">
          <Link href="/app/files" className="block h-full">
            <SpotlightCard tone="blue" className="flex h-full flex-col justify-between p-4">
              <div className="flex items-center justify-between text-muted">
                <span className="text-caption font-semibold uppercase tracking-wide">Library</span>
                <FileText className="size-4 text-blue-ink" aria-hidden="true" />
              </div>
              <div className="mt-3">
                <p className="font-display text-h1 font-extrabold text-ink tabular">
                  {totalDocs}
                </p>
                <p className="text-caption text-muted">
                  {readyDocs} ready · {formatBytes(totalBytes)}
                </p>
              </div>
            </SpotlightCard>
          </Link>

          <Link href="/app/system" className="block h-full">
            <SpotlightCard tone="mint" className="flex h-full flex-col justify-between p-4">
              <div className="flex items-center justify-between text-muted">
                <span className="text-caption font-semibold uppercase tracking-wide">Hardware</span>
                <Cpu className="size-4 text-mint-ink" aria-hidden="true" />
              </div>
              <div className="mt-3">
                <p className="font-display text-h2 font-extrabold text-ink">
                  {tierInfo?.tier && tierInfo.tier !== 'BELOW_MIN'
                    ? `Tier ${tierInfo.tier}`
                    : 'Local AI'}
                </p>
                <p className="text-caption text-mint-ink font-medium">
                  {tierInfo?.usable_gpu ? 'GPU accelerated' : 'On-device CPU'}
                </p>
              </div>
            </SpotlightCard>
          </Link>
        </div>
      </FadeInView>

      {latestDoc && (
        <FadeInView delay={0.04} className="mt-3">
          <SpotlightCard
            tone={latestDoc.status === 'COMPLETED' ? 'mint' : 'blue'}
            className="bg-paper-alt px-5 py-3.5"
          >
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
              <div className="flex min-w-0 items-center gap-3.5">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-line bg-card text-blue-ink">
                  <FileTypeIcon fileType={latestDoc.file_type} category={latestDoc.category} />
                </span>
                <div className="min-w-0">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-blue-ink">
                    Continue reading
                  </p>
                  <p className="truncate font-display text-h3 font-bold text-ink">
                    {latestDoc.original_filename}
                  </p>
                  <p className="truncate text-caption text-muted">
                    {[
                      formatFileType(latestDoc.file_type),
                      formatPageCount(latestDoc.page_count),
                      formatRelative(latestDoc.created_at),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
              </div>
              <MagneticWrap strength={0.22} maxOffset={8} className="shrink-0 self-end">
                <Link href={fileDetailHref(latestDoc.id)}>
                  <Button size="sm" trailingIcon={<ArrowRight className="size-3.5" aria-hidden="true" />}>
                    Resume
                  </Button>
                </Link>
              </MagneticWrap>
            </div>
          </SpotlightCard>
        </FadeInView>
      )}

      <FadeInView delay={0.06} className="mt-4">
        <DropZone onFiles={handleFiles} />
      </FadeInView>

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

      <section className="mt-6" aria-labelledby="recent-heading">
        <div className="flex items-baseline justify-between">
          <div>
            <h3 id="recent-heading" className="font-display text-h2 font-bold text-ink">
              Recent documents
            </h3>
            <p className="text-caption text-muted">
              Pick up where you left off — read, summarize, explain, or listen.
            </p>
          </div>
          {(files?.length ?? 0) > 6 && (
            <Link
              href="/app/files"
              className="inline-flex items-center gap-1 rounded-sm text-caption font-semibold text-blue-ink underline-offset-2 hover:underline"
            >
              See all ({files?.length})
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </Link>
          )}
        </div>

        {isPending ? (
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-28 w-full rounded-lg" />
            ))}
          </div>
        ) : firstRun ? (
          <EmptyState
            className="mt-4"
            title="Nothing here yet."
            description="Drop in a PDF, a Word file, or a photo of a page — or load our interactive sample guide to explore every feature immediately."
            action={
              <Button
                variant="secondary"
                loading={loadingSample}
                leadingIcon={<BookOpen className="size-4" aria-hidden="true" />}
                onClick={() => void handleLoadSample()}
              >
                Load sample showcase document
              </Button>
            }
          />
        ) : (
          <StaggerGroup className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {recent.map((file) => {
              const meta = [
                formatFileType(file.file_type),
                formatPageCount(file.page_count),
                formatImageCount(file.embedded_image_count),
                formatRelative(file.created_at),
              ].filter(Boolean);

              return (
                <StaggerItem key={file.id}>
                  <Link href={fileDetailHref(file.id)} className="block h-full rounded-lg">
                    <SpotlightCard
                      tone={file.status === 'COMPLETED' ? 'mint' : 'blue'}
                      className="flex h-full flex-col justify-between gap-4 p-5"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-paper-alt text-blue-ink">
                          <FileTypeIcon fileType={file.file_type} category={file.category} />
                        </span>
                        <StatusChip status={file.status} />
                      </div>
                      <div className="min-w-0">
                        <p className="truncate font-display text-h3 font-bold text-ink">
                          {file.original_filename}
                        </p>
                        <p className="mt-1 truncate text-caption text-muted">
                          {meta.join(' · ')}
                        </p>
                      </div>
                    </SpotlightCard>
                  </Link>
                </StaggerItem>
              );
            })}
          </StaggerGroup>
        )}
      </section>
      {duplicateModal}
    </div>
  );
}
