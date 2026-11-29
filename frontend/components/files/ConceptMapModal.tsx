'use client';

import { AlertCircle, Loader2, Network, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { MermaidDiagram } from '@/components/files/MermaidDiagram';
import { Button } from '@/components/ui/Button';
import { filesApi, studyApi } from '@/lib/api/endpoints';
import { ApiError } from '@/lib/api/client';
import type { JobProgress } from '@/types/api';

interface ConceptMapModalProps {
  isOpen: boolean;
  onClose: () => void;
  fileId: number;
  filename: string;
  canGenerate: boolean;
}

export function ConceptMapModal({
  isOpen,
  onClose,
  fileId,
  filename,
  canGenerate,
}: ConceptMapModalProps) {
  const [mermaidCode, setMermaidCode] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [liveProgress, setLiveProgress] = useState<JobProgress | null>(null);

  const handleGenerate = useCallback(
    async (force = false) => {
      if (!canGenerate) {
        setErrorMsg('Concept Map generation requires Tier A or Tier B.');
        return;
      }
      setIsGenerating(true);
      setErrorMsg(null);
      setLiveProgress(null);
      try {
        const res = await studyApi.generateConceptMap(fileId, force);
        setMermaidCode(res.mermaid);
        toast.success(force ? 'Concept Map regenerated.' : 'Concept Map ready!');
      } catch (err) {
        const msg =
          err instanceof ApiError ? err.message : 'Failed to generate Concept Map.';
        setErrorMsg(msg);
      } finally {
        setIsGenerating(false);
        setLiveProgress(null);
      }
    },
    [canGenerate, fileId],
  );

  // Poll backend /status for live job_progress while Concept Map is generating.
  useEffect(() => {
    if (!isGenerating) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const st = await filesApi.status(fileId);
        const prog = st.progress;
        if (
          !cancelled &&
          prog &&
          !prog.done &&
          (prog.stage.toLowerCase().includes('concept') || prog.stage.toLowerCase().includes('mermaid'))
        ) {
          setLiveProgress(prog);
        }
      } catch {
        /* ignore transient polling errors */
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), 900);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [fileId, isGenerating]);

  // Try loading cached Concept Map when opened; generate on cache miss when allowed.
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const loadOrCreate = async () => {
      setIsLoading(true);
      setErrorMsg(null);
      try {
        const cached = await studyApi.getConceptMap(fileId);
        if (!cancelled) {
          setMermaidCode(cached.mermaid);
          setIsLoading(false);
        }
      } catch (err) {
        if (cancelled) return;
        setIsLoading(false);
        if (err instanceof ApiError && err.status === 404) {
          if (canGenerate) {
            void handleGenerate(false);
          } else {
            setErrorMsg('No cached Concept Map yet. Interactive generation requires Tier A or Tier B.');
          }
        } else {
          setErrorMsg(err instanceof ApiError ? err.message : 'Could not load Concept Map.');
        }
      }
    };
    void loadOrCreate();
    return () => {
      cancelled = true;
    };
  }, [isOpen, fileId, canGenerate, handleGenerate]);

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-line bg-card shadow-2xl animate-rise"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line bg-paper-alt px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex size-8 items-center justify-center rounded-xl bg-blue-wash text-blue-ink shrink-0">
              <Network className="size-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-ink">Visual Concept Map</h2>
              <p className="truncate text-[11px] text-muted">{filename}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {canGenerate && mermaidCode && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleGenerate(true)}
                disabled={isGenerating}
                leadingIcon={<RefreshCw className={isGenerating ? 'size-3.5 animate-spin' : 'size-3.5'} />}
              >
                Regenerate
              </Button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Concept Map"
              className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-ink"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {(isLoading || isGenerating) && (
            <div className="flex h-64 flex-col items-center justify-center gap-3 text-center">
              <Loader2 className="size-8 animate-spin text-blue" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-ink">
                  {liveProgress?.stage || (isLoading ? 'Loading cached Concept Map…' : 'Mapping key concepts with local AI…')}
                </p>
                {liveProgress && liveProgress.total > 0 && (
                  <p className="text-xs text-muted">
                    Step {Math.min(Math.max(liveProgress.current, 1), liveProgress.total)} of {liveProgress.total}
                  </p>
                )}
              </div>
            </div>
          )}

          {!isLoading && !isGenerating && errorMsg && (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-coral/30 bg-coral-wash/35 p-8 text-center">
              <AlertCircle className="size-8 text-coral" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-ink">Concept Map unavailable</p>
                <p className="text-xs text-muted max-w-md">{errorMsg}</p>
              </div>
              {canGenerate && (
                <Button size="sm" onClick={() => void handleGenerate(true)}>
                  Retry Generation
                </Button>
              )}
            </div>
          )}

          {!isLoading && !isGenerating && !errorMsg && mermaidCode && (
            <MermaidDiagram
              code={mermaidCode}
              title={filename.replace(/\.[^.]+$/, '')}
              onRegenerate={canGenerate ? () => void handleGenerate(true) : undefined}
              isRegenerating={isGenerating}
            />
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
