'use client';

import {
  AlertCircle,
  Check,
  Copy,
  GitBranch,
  GripVertical,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import { useState, type DragEvent, type ReactNode } from 'react';
import { toast } from 'sonner';

import { MarkdownView } from '@/components/files/MarkdownView';
import { MermaidDiagram } from '@/components/files/MermaidDiagram';
import { ApiError } from '@/lib/api/client';
import { studyApi } from '@/lib/api/endpoints';
import { cn } from '@/lib/utils/cn';
import type { CodeBlockRange } from '@/lib/utils/codeBlockMerge';
import type { CodeStudyResponse } from '@/types/api';

const CODE_DRAG_MIME = 'application/x-voxmind-codeblock';

/** Active in-tab dragged snippet fallback (HTML5 dragover hides dataTransfer payloads). */
let activeDraggedRange: CodeBlockRange | null = null;

interface CodeStudyBlockProps {
  fileId?: number;
  className?: string;
  children: ReactNode;
  canUseAi?: boolean;
  blockRange?: CodeBlockRange;
  onMergeCodeBlocks?: (
    source: CodeBlockRange,
    target: CodeBlockRange,
    position: 'before' | 'after',
  ) => Promise<void> | void;
}

function extractLanguage(className?: string): string | null {
  if (!className) return null;
  const match = className.match(/language-([\w+-]+)/);
  return match ? match[1] : null;
}

function extractRawCode(children: ReactNode): string {
  if (typeof children === 'string') return children;
  if (Array.isArray(children)) return children.map((c) => extractRawCode(c)).join('');
  return String(children ?? '');
}

function sameRange(a: CodeBlockRange | null | undefined, b: CodeBlockRange | null | undefined): boolean {
  return Boolean(a && b && a.startLine === b.startLine && a.endLine === b.endLine);
}

export function CodeStudyBlock({
  fileId,
  className,
  children,
  canUseAi = true,
  blockRange,
  onMergeCodeBlocks,
}: CodeStudyBlockProps) {
  const language = extractLanguage(className);
  const rawCode = extractRawCode(children).trim();

  const [loadingAction, setLoadingAction] = useState<'explain' | 'flowchart' | null>(null);
  const [result, setResult] = useState<CodeStudyResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [dropPos, setDropPos] = useState<'before' | 'after' | null>(null);
  const [merging, setMerging] = useState(false);

  const canDragMerge = Boolean(blockRange && onMergeCodeBlocks);

  const runStudy = async (action: 'explain' | 'flowchart') => {
    if (!fileId || !rawCode) return;
    if (!canUseAi) {
      toast.info('Code Explanation and Flowchart generation require Tier A or Tier B.');
      return;
    }
    setLoadingAction(action);
    setErrorMsg(null);
    try {
      const res = await studyApi.codeStudy(fileId, {
        code: rawCode,
        language,
        action,
      });
      setResult(res);
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Could not analyze this code block right now.';
      setErrorMsg(msg);
      toast.error(msg);
    } finally {
      setLoadingAction(null);
    }
  };

  const handleCopyCode = async () => {
    if (!rawCode) return;
    try {
      await navigator.clipboard.writeText(rawCode);
      setCopiedCode(true);
      toast.success('Code snippet copied');
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      toast.error('Could not copy automatically — select text and press Ctrl+C.');
    }
  };

  const handleDragStart = (e: DragEvent<HTMLButtonElement>) => {
    if (!blockRange) return;
    activeDraggedRange = blockRange;
    try {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(CODE_DRAG_MIME, JSON.stringify(blockRange));
      e.dataTransfer.setData('text/plain', rawCode);
    } catch {
      /* fallback uses activeDraggedRange */
    }
  };

  const handleDragEnd = () => {
    activeDraggedRange = null;
    setDropPos(null);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!canDragMerge || !blockRange) return;
    const isCodeDrag =
      e.dataTransfer.types.includes(CODE_DRAG_MIME) || activeDraggedRange !== null;
    if (!isCodeDrag || sameRange(activeDraggedRange, blockRange)) return;

    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const pos: 'before' | 'after' =
      e.clientY - rect.top < rect.height / 2 ? 'before' : 'after';
    if (dropPos !== pos) {
      setDropPos(pos);
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDropPos(null);
    }
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    setDropPos(null);
    if (!canDragMerge || !blockRange || !onMergeCodeBlocks || merging) return;

    let source: CodeBlockRange | null = activeDraggedRange;
    const rawPayload = e.dataTransfer.getData(CODE_DRAG_MIME);
    if (rawPayload) {
      try {
        const parsed = JSON.parse(rawPayload) as Partial<CodeBlockRange>;
        if (
          typeof parsed.startLine === 'number' &&
          typeof parsed.endLine === 'number'
        ) {
          source = { startLine: parsed.startLine, endLine: parsed.endLine };
        }
      } catch {
        /* keep activeDraggedRange */
      }
    }
    activeDraggedRange = null;
    if (!source || sameRange(source, blockRange)) return;

    e.preventDefault();
    e.stopPropagation();

    const rect = e.currentTarget.getBoundingClientRect();
    const position: 'before' | 'after' =
      e.clientY - rect.top < rect.height / 2 ? 'before' : 'after';

    setMerging(true);
    try {
      await onMergeCodeBlocks(source, blockRange, position);
    } finally {
      setMerging(false);
    }
  };

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(e) => void handleDrop(e)}
      className={cn(
        'relative space-y-2 rounded-md transition-all',
        dropPos && 'ring-2 ring-blue/60 bg-blue-wash/15',
      )}
    >
      {dropPos === 'before' && (
        <div
          data-find-ignore="true"
          className="rounded-md border border-dashed border-blue bg-blue-wash/80 px-2.5 py-1 text-center text-[11px] font-semibold text-blue-ink"
        >
          Drop here to combine dragged snippet above
        </div>
      )}

      <div
        data-find-ignore="true"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-line/60 pb-2 text-[11px]"
      >
        <div className="flex items-center gap-1.5">
          {canDragMerge && (
            <button
              type="button"
              draggable
              onDragStart={handleDragStart}
              onDragEnd={handleDragEnd}
              title="Drag onto another code snippet to combine above or below"
              aria-label="Drag to merge with another code snippet"
              className="inline-flex cursor-grab items-center rounded p-0.5 text-muted hover:bg-paper hover:text-ink active:cursor-grabbing"
            >
              <GripVertical className="size-3.5" aria-hidden="true" />
            </button>
          )}
          <span className="font-mono font-semibold uppercase tracking-wider text-muted">
            {language || 'code'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {rawCode.length > 0 && (
            <button
              type="button"
              onClick={() => void handleCopyCode()}
              title="Copy code snippet"
              className="inline-flex items-center gap-1 rounded-md border border-line bg-card px-2 py-0.5 text-[11px] font-medium text-ink transition-colors hover:border-blue/40 hover:bg-paper-alt"
            >
              {copiedCode ? (
                <Check className="size-3 text-mint-ink" />
              ) : (
                <Copy className="size-3 text-muted" />
              )}
              <span>{copiedCode ? 'Copied' : 'Copy'}</span>
            </button>
          )}

          {fileId && rawCode.length > 0 && (
            <>
              <button
                type="button"
                disabled={loadingAction !== null}
                onClick={() => void runStudy('explain')}
                title={canUseAi ? 'Explain this code step-by-step' : 'Requires Tier A or Tier B'}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors',
                  !canUseAi
                    ? 'border-line bg-paper text-muted opacity-65'
                    : 'border-blue/30 bg-blue-wash/60 text-blue-ink hover:bg-blue-wash',
                )}
              >
                {loadingAction === 'explain' ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Sparkles className="size-3" />
                )}
                <span>Explain Code</span>
              </button>

              <button
                type="button"
                disabled={loadingAction !== null}
                onClick={() => void runStudy('flowchart')}
                title={canUseAi ? 'Generate execution flowchart' : 'Requires Tier A or Tier B'}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors',
                  !canUseAi
                    ? 'border-line bg-paper text-muted opacity-65'
                    : 'border-line bg-card text-ink hover:border-blue/40 hover:bg-paper-alt',
                )}
              >
                {loadingAction === 'flowchart' ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <GitBranch className="size-3 text-blue" />
                )}
                <span>Flowchart</span>
              </button>
            </>
          )}
        </div>
      </div>

      <div className="overflow-x-auto rounded-md border border-line/60 bg-paper/75 px-3 py-2">
        <pre className="m-0 select-text whitespace-pre font-mono text-xs leading-relaxed text-ink">
          <code className="select-text">{children}</code>
        </pre>
      </div>

      {errorMsg && (
        <div
          data-find-ignore="true"
          className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-coral/30 bg-coral-wash/35 px-3 py-2 text-xs text-coral whitespace-normal break-words"
        >
          <span className="flex items-center gap-1.5">
            <AlertCircle className="size-3.5 shrink-0" />
            <span>{errorMsg}</span>
          </span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-muted hover:text-ink"
            aria-label="Dismiss code analysis error"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {result && (
        <div
          data-find-ignore="true"
          className="mt-2.5 max-w-full overflow-x-hidden rounded-xl border border-blue/25 bg-card p-3.5 shadow-2xs space-y-2.5 font-sans whitespace-normal break-words"
        >
          <div className="flex items-center justify-between border-b border-line pb-2 text-xs">
            <span className="font-semibold text-blue-ink flex items-center gap-1.5">
              {result.action === 'flowchart' ? (
                <>
                  <GitBranch className="size-3.5" />
                  <span>Execution Flowchart</span>
                </>
              ) : (
                <>
                  <Sparkles className="size-3.5" />
                  <span>Code Study Breakdown</span>
                </>
              )}
            </span>
            <button
              type="button"
              onClick={() => setResult(null)}
              aria-label="Close code study panel"
              className="rounded p-0.5 text-muted hover:text-ink"
            >
              <X className="size-3.5" />
            </button>
          </div>

          {result.action === 'explain' && result.explanation && (
            <div className="min-w-0 max-w-full text-xs leading-relaxed text-ink whitespace-normal break-words [&_pre]:overflow-x-auto [&_pre]:whitespace-pre">
              <MarkdownView>{result.explanation}</MarkdownView>
            </div>
          )}

          {result.action === 'flowchart' && result.mermaid && (
            <MermaidDiagram
              code={result.mermaid}
              title={`${language ? `${language} ` : ''}Control Flow`}
              onRegenerate={() => void runStudy('flowchart')}
              isRegenerating={loadingAction === 'flowchart'}
            />
          )}
        </div>
      )}

      {dropPos === 'after' && (
        <div
          data-find-ignore="true"
          className="rounded-md border border-dashed border-blue bg-blue-wash/80 px-2.5 py-1 text-center text-[11px] font-semibold text-blue-ink"
        >
          Drop here to combine dragged snippet below
        </div>
      )}
    </div>
  );
}
