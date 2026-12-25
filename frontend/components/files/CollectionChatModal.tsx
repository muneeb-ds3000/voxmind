'use client';

import Link from 'next/link';
import {
  AlertTriangle,
  Bot,
  FileText,
  FolderOpen,
  Loader2,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { MarkdownView } from '@/components/files/MarkdownView';
import { Button } from '@/components/ui/Button';
import { ApiError } from '@/lib/api/client';
import { collectionsApi } from '@/lib/api/endpoints';
import { cn } from '@/lib/utils/cn';
import { fileDetailHref } from '@/lib/utils/routes';
import type { CollectionCitation, DocumentCollection } from '@/types/api';

interface CollectionChatModalProps {
  isOpen: boolean;
  onClose: () => void;
  collection: DocumentCollection | null;
  canUseAi: boolean;
}

interface FolderMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: CollectionCitation[];
}

const STARTER_PROMPTS = [
  'Summarize the core themes across all files in this folder',
  'Compare algorithms, methods, or definitions across these notes',
  'Create a combined exam revision checklist from this subject folder',
];

export function CollectionChatModal({
  isOpen,
  onClose,
  collection,
  canUseAi,
}: CollectionChatModalProps) {
  if (!isOpen || !collection || typeof document === 'undefined') return null;
  return (
    <CollectionChatModalInner
      key={collection.id}
      collection={collection}
      canUseAi={canUseAi}
      onClose={onClose}
    />
  );
}

function CollectionChatModalInner({
  collection,
  canUseAi,
  onClose,
}: {
  collection: DocumentCollection;
  canUseAi: boolean;
  onClose: () => void;
}) {
  const [messages, setMessages] = useState<FolderMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const nextIdRef = useRef(1);
  const chatAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
      chatAbortRef.current?.abort();
      chatAbortRef.current = null;
    };
  }, [onClose]);

  const sendQuestion = async (override?: string) => {
    const q = (override ?? input).trim();
    if (!q || sending) return;
    if (!canUseAi) {
      toast.error('Folder AI Q&A requires Tier A, B, or C hardware.');
      return;
    }

    const userMsg: FolderMessage = {
      id: `u-${nextIdRef.current++}`,
      role: 'user',
      content: q,
    };
    setMessages((prev) => [...prev, userMsg]);
    if (!override) setInput('');
    setSending(true);

    chatAbortRef.current?.abort();
    const controller = new AbortController();
    chatAbortRef.current = controller;

    try {
      const history = messages.map((m) => ({ role: m.role, content: m.content }));
      const res = await collectionsApi.chat(
        collection.id,
        q,
        history,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${nextIdRef.current++}`,
          role: 'assistant',
          content: res.answer,
          citations: res.citations,
        },
      ]);
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg =
        err instanceof ApiError ? err.message : 'Folder Q&A failed. Try again in a moment.';
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${nextIdRef.current++}`,
          role: 'assistant',
          content: msg,
        },
      ]);
    } finally {
      if (!controller.signal.aborted) {
        setSending(false);
      }
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="flex h-[82vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-line bg-card shadow-2xl animate-rise"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line bg-paper-alt px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="flex size-8 items-center justify-center rounded-xl text-white shrink-0"
              style={{ backgroundColor: collection.color || '#2563EB' }}
            >
              <FolderOpen className="size-4" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-ink">
                Ask Folder AI · {collection.name}
              </h2>
              <p className="text-[11px] text-muted">
                Cross-document grounded Q&amp;A across {collection.file_count}{' '}
                {collection.file_count === 1 ? 'document' : 'documents'} (100% local)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Folder AI"
            className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-ink"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Tier D Notice */}
        {!canUseAi && (
          <div className="border-b border-amber-ink/20 bg-amber-wash/45 px-5 py-2.5 text-xs text-amber-ink flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0" />
            <span>
              Interactive cross-document Q&amp;A requires Tier A, B, or C. Switch hardware tier or inspect files individually.
            </span>
          </div>
        )}

        {/* Chat Thread */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center space-y-4">
              <div className="flex size-12 items-center justify-center rounded-2xl bg-blue-wash text-blue-ink">
                <Sparkles className="size-6" />
              </div>
              <div className="space-y-1 max-w-md">
                <p className="text-sm font-semibold text-ink">
                  Query every document inside “{collection.name}”
                </p>
                <p className="text-xs text-muted">
                  Answers combine evidence across documents in this folder and cite exact filenames you can open with one click.
                </p>
              </div>
              <div className="grid w-full max-w-lg gap-2">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={!canUseAi || sending}
                    onClick={() => void sendQuestion(prompt)}
                    className="rounded-xl border border-line bg-paper/70 px-3.5 py-2.5 text-left text-xs font-medium text-ink hover:border-blue hover:bg-blue-wash/30 disabled:opacity-50 transition-colors"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={cn(
                  'flex gap-3',
                  m.role === 'user' ? 'justify-end' : 'justify-start',
                )}
              >
                {m.role === 'assistant' && (
                  <div className="mt-1 flex size-7 shrink-0 items-center justify-center rounded-lg bg-blue text-white">
                    <Bot className="size-4" />
                  </div>
                )}
                <div
                  className={cn(
                    'max-w-[85%] rounded-2xl px-4 py-3 text-xs leading-relaxed',
                    m.role === 'user'
                      ? 'bg-blue text-white font-medium'
                      : 'border border-line bg-paper/80 text-ink',
                  )}
                >
                  {m.role === 'assistant' ? (
                    <MarkdownView>{m.content}</MarkdownView>
                  ) : (
                    <span>{m.content}</span>
                  )}

                  {m.citations && m.citations.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5 border-t border-line/60 pt-2">
                      {m.citations.map((c, idx) => (
                        <Link
                          key={`${c.file_id}-${idx}`}
                          href={fileDetailHref(c.file_id)}
                          onClick={onClose}
                          title={c.snippet}
                          className="inline-flex items-center gap-1 rounded-md border border-blue/25 bg-blue-wash/60 px-2 py-0.5 text-[11px] font-medium text-blue-ink hover:bg-blue-wash"
                        >
                          <FileText className="size-3" />
                          <span className="truncate max-w-[180px]">{c.filename}</span>
                          {c.page_number ? <span>· p.{c.page_number}</span> : null}
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))
          )}

          {sending && (
            <div className="flex items-center gap-2 text-xs text-muted">
              <Loader2 className="size-4 animate-spin text-blue" />
              <span>Synthesizing cross-document answer locally…</span>
            </div>
          )}
        </div>

        {/* Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendQuestion();
          }}
          className="flex items-center gap-2 border-t border-line bg-paper-alt px-4 py-3"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={sending || !canUseAi || collection.file_count === 0}
            placeholder={
              collection.file_count === 0
                ? 'Assign at least 1 document to this folder first…'
                : 'Ask a question spanning all files in this folder…'
            }
            className="flex-1 rounded-xl border border-line bg-card px-3.5 py-2 text-xs text-ink placeholder:text-muted focus:border-blue focus:outline-none focus:ring-1 focus:ring-blue disabled:opacity-60"
          />
          <Button
            type="submit"
            size="sm"
            disabled={sending || !canUseAi || !input.trim() || collection.file_count === 0}
            leadingIcon={<Send className="size-3.5" />}
          >
            Ask
          </Button>
        </form>
      </div>
    </div>,
    document.body,
  );
}
