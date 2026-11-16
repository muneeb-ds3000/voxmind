'use client';

import { AlertCircle, GitBranch, Loader2, Sparkles, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import { MarkdownView } from '@/components/files/MarkdownView';
import { MermaidDiagram } from '@/components/files/MermaidDiagram';
import { ApiError } from '@/lib/api/client';
import { studyApi } from '@/lib/api/endpoints';
import { cn } from '@/lib/utils/cn';
import type { CodeStudyResponse } from '@/types/api';

interface CodeStudyBlockProps {
  fileId?: number;
  className?: string;
  children: ReactNode;
  canUseAi?: boolean;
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

export function CodeStudyBlock({
  fileId,
  className,
  children,
  canUseAi = true,
}: CodeStudyBlockProps) {
  const language = extractLanguage(className);
  const rawCode = extractRawCode(children).trim();

  const [loadingAction, setLoadingAction] = useState<'explain' | 'flowchart' | null>(null);
  const [result, setResult] = useState<CodeStudyResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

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

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/60 pb-2 text-[11px]">
        <span className="font-mono font-semibold uppercase tracking-wider text-muted">
          {language || 'code'}
        </span>

        {fileId && rawCode.length > 0 && (
          <div className="flex items-center gap-1.5">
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
          </div>
        )}
      </div>

      <div className="overflow-x-auto rounded-md border border-line/60 bg-paper/75 px-3 py-2">
        <pre className="m-0 whitespace-pre font-mono text-xs leading-relaxed text-ink">
          <code>{children}</code>
        </pre>
      </div>

      {errorMsg && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-coral/30 bg-coral-wash/35 px-3 py-2 text-xs text-coral whitespace-normal break-words">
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
        <div className="mt-2.5 max-w-full overflow-x-hidden rounded-xl border border-blue/25 bg-card p-3.5 shadow-2xs space-y-2.5 font-sans whitespace-normal break-words">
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
    </div>
  );
}
