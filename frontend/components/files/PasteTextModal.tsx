'use client';

import { useQueryClient } from '@tanstack/react-query';
import { ClipboardPaste, FileText, Folder, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { useDuplicateUpload } from '@/components/files/DuplicateFileModal';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { ApiError } from '@/lib/api/client';
import { filesApi } from '@/lib/api/endpoints';
import { queryKeys, useCollections } from '@/lib/hooks/queries';
import {
  buildPastedDocumentFile,
  derivePastedTitle,
  MAX_PASTE_BYTES,
  measurePastedText,
  sanitizePastedFilename,
  usePasteTextModalStore,
} from '@/lib/stores/pasteTextModal';
import { requestGuardedNavigate } from '@/lib/stores/unsavedGuard';
import { formatBytes } from '@/lib/utils/format';
import { fileDetailHref } from '@/lib/utils/routes';

export function PasteTextModal() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const isOpen = usePasteTextModalStore((s) => s.isOpen);
  const collectionId = usePasteTextModalStore((s) => s.defaultCollectionId);
  const setCollectionId = usePasteTextModalStore((s) => s.setDefaultCollectionId);
  const close = usePasteTextModalStore((s) => s.close);

  const { data: collections = [] } = useCollections();
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const { uploadFile, duplicateModal } = useDuplicateUpload({
    onOpenExisting: () => {
      setTitle('');
      setBody('');
      close();
    },
  });

  useEffect(() => {
    if (!isOpen) return;
    const frame = window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen]);

  const metrics = useMemo(() => measurePastedText(body), [body]);
  const previewFilename = useMemo(() => {
    if (!title.trim() && !body.trim()) return 'Pasted Note.md';
    return sanitizePastedFilename(derivePastedTitle(title, body));
  }, [title, body]);

  const isTooLarge = metrics.byteLength > MAX_PASTE_BYTES;
  const canSubmit = metrics.charCount > 0 && !isTooLarge && !submitting;

  const handlePasteFromClipboard = async () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
      toast.error('Clipboard access is unavailable here. Click inside the box and press Ctrl+V.');
      textareaRef.current?.focus();
      return;
    }
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip || !clip.trim()) {
        toast.message('Your clipboard doesn’t contain any text right now.');
        return;
      }
      setBody((prev) => (prev.trim() ? `${prev.replace(/\s+$/, '')}\n\n${clip}` : clip));
      textareaRef.current?.focus();
    } catch {
      toast.error('Clipboard permission was blocked. Click inside the box and press Ctrl+V.');
      textareaRef.current?.focus();
    }
  };

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const { file, filename } = buildPastedDocumentFile(title, body);
      const result = await uploadFile(file);

      if (result.status === 'uploaded') {
        if (collectionId !== null) {
          try {
            await filesApi.assignCollection(result.file.id, collectionId);
          } catch {
            // Non-fatal: the document itself uploaded cleanly.
          }
        }
        void queryClient.invalidateQueries({ queryKey: queryKeys.files });
        if (collectionId !== null) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.collections });
        }
        const createdId = result.file.id;
        setTitle('');
        setBody('');
        close();
        toast.success(`Saved "${filename}" to your library.`);
        requestGuardedNavigate(() => router.push(fileDetailHref(createdId)));
      } else if (result.status === 'opened') {
        setTitle('');
        setBody('');
        close();
      }
    } catch (error) {
      toast.error(
        error instanceof ApiError
          ? error.message
          : 'Couldn’t create document from pasted text. Try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleShortcutKeyDown = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && canSubmit) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  return (
    <>
      <Modal
        open={isOpen}
        onClose={() => {
          // Keep the modal mounted while uploadFile (or DuplicateFileModal) is active.
          if (!submitting) close();
        }}
        title="Write or paste text"
        description="Type or paste notes, articles, lecture transcripts, or Markdown. VoxMind will format, index, and unlock Summarize, Explain, Read-Along Audio, Study Pack, and Diagram Studio."
        size="lg"
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <span className="text-caption text-muted">
              Press <kbd className="rounded border border-line bg-paper-alt px-1.5 py-0.5 font-mono text-[11px] text-ink">Ctrl</kbd>
              {' + '}
              <kbd className="rounded border border-line bg-paper-alt px-1.5 py-0.5 font-mono text-[11px] text-ink">Enter</kbd>
              {' to create'}
            </span>
            <div className="flex items-center gap-2">
              {body.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={submitting}
                  leadingIcon={<Trash2 className="size-3.5" aria-hidden="true" />}
                  onClick={() => {
                    setBody('');
                    textareaRef.current?.focus();
                  }}
                >
                  Clear
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={submitting}
                onClick={close}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={submitting}
                disabled={!canSubmit}
                onClick={() => void handleSubmit()}
              >
                Create &amp; Open
              </Button>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          <div className={collections.length > 0 ? 'grid gap-3 sm:grid-cols-[1fr_13rem]' : undefined}>
            <div>
              <label
                htmlFor="paste-doc-title"
                className="mb-1.5 block text-caption font-semibold text-ink"
              >
                Title <span className="font-normal text-muted">(optional)</span>
              </label>
              <input
                id="paste-doc-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onKeyDown={handleShortcutKeyDown}
                disabled={submitting}
                maxLength={100}
                placeholder="Auto-detected from the first line if left blank"
                className="h-10 w-full rounded-md border border-line bg-paper px-3 text-body text-ink placeholder:text-muted/70 focus:border-blue focus:outline-none focus:ring-2 focus:ring-blue/20 disabled:opacity-60"
              />
            </div>

            {collections.length > 0 && (
              <div>
                <label
                  htmlFor="paste-doc-folder"
                  className="mb-1.5 flex items-center gap-1.5 text-caption font-semibold text-ink"
                >
                  <Folder className="size-3.5 text-muted" aria-hidden="true" />
                  Folder
                </label>
                <select
                  id="paste-doc-folder"
                  value={collectionId ?? ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCollectionId(val ? Number(val) : null);
                  }}
                  disabled={submitting}
                  className="h-10 w-full rounded-md border border-line bg-paper px-2.5 text-body text-ink focus:border-blue focus:outline-none focus:ring-2 focus:ring-blue/20 disabled:opacity-60"
                >
                  <option value="">No folder</option>
                  {collections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label
                htmlFor="paste-doc-body"
                className="text-caption font-semibold text-ink"
              >
                Document text
              </label>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handlePasteFromClipboard()}
                className="inline-flex items-center gap-1.5 rounded-md border border-line bg-paper-alt px-2.5 py-1 text-caption font-semibold text-blue-ink transition-colors hover:border-blue/40 hover:bg-blue-wash disabled:opacity-50"
              >
                <ClipboardPaste className="size-3.5" aria-hidden="true" />
                Paste from clipboard
              </button>
            </div>

            <textarea
              ref={textareaRef}
              id="paste-doc-body"
              rows={11}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={handleShortcutKeyDown}
              disabled={submitting}
              placeholder="Paste or type your text here… Supports plain text and Markdown headings, lists, quotes, and code blocks."
              className="w-full max-h-[48vh] min-h-[12rem] resize-y rounded-lg border border-line bg-paper px-3.5 py-3 text-body leading-relaxed text-ink placeholder:text-muted/70 focus:border-blue focus:outline-none focus:ring-2 focus:ring-blue/20 disabled:opacity-60"
            />

            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-caption text-muted">
              <div className="flex min-w-0 items-center gap-1.5">
                <FileText className="size-3.5 shrink-0 text-blue-ink" aria-hidden="true" />
                <span className="truncate font-medium text-ink" title={previewFilename}>
                  {previewFilename}
                </span>
              </div>

              {isTooLarge ? (
                <span role="alert" className="font-semibold text-coral-ink">
                  Too large ({formatBytes(metrics.byteLength)} — max {formatBytes(MAX_PASTE_BYTES)})
                </span>
              ) : metrics.wordCount > 0 ? (
                <span className="tabular">
                  {metrics.wordCount.toLocaleString()}{' '}
                  {metrics.wordCount === 1 ? 'word' : 'words'} · ~{metrics.readMinutes}m read · ~
                  {metrics.listenMinutes}m listen
                </span>
              ) : (
                <span>Supports plain text &amp; Markdown</span>
              )}
            </div>
          </div>
        </div>
      </Modal>
      {duplicateModal}
    </>
  );
}
