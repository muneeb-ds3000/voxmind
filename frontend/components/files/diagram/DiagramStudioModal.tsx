'use client';

import {
  Copy,
  FileImage,
  Info,
  Loader2,
  Network,
  Save,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import {
  StructuredDiagramCanvas,
  type StructuredDiagramHandle,
} from '@/components/files/diagram/StructuredDiagramCanvas';
import { Button } from '@/components/ui/Button';
import { ApiError } from '@/lib/api/client';
import {
  type DiagramFlowState,
  type DiagramGenerateRequest,
  type DiagramStudioState,
  type DiagramWhiteboardState,
  filesApi,
  studyApi,
} from '@/lib/api/endpoints';
import { useNotificationsStore } from '@/lib/stores/notifications';
import { DARK_THEMES, resolveThemeName, usePrefs } from '@/lib/stores/prefs';
import { cn } from '@/lib/utils/cn';
import { layoutFlowGraph } from '@/lib/utils/diagramLayout';
import type { JobProgress } from '@/types/api';

interface DiagramStudioModalProps {
  isOpen: boolean;
  onClose: () => void;
  fileId: number;
  filename: string;
  canGenerate: boolean;
}

const DIAGRAM_TYPE_OPTIONS: Array<{
  value: DiagramGenerateRequest['diagram_type'];
  label: string;
}> = [
  { value: 'architecture', label: 'Architecture / System' },
  { value: 'flowchart', label: 'Flowchart / Process' },
  { value: 'class', label: 'UML / Class Diagram' },
  { value: 'concept', label: 'Concept / Mind Map' },
  { value: 'sequence', label: 'Sequence / Steps' },
];

const EMPTY_FLOW: DiagramFlowState = {
  nodes: [],
  edges: [],
  direction: 'TB',
};

const EMPTY_WHITEBOARD: DiagramWhiteboardState = {
  elements: [],
  app_state: {},
};

export function DiagramStudioModal({
  isOpen,
  onClose,
  fileId,
  filename,
  canGenerate,
}: DiagramStudioModalProps) {
  const { theme } = usePrefs();
  const isDark = DARK_THEMES.has(resolveThemeName(theme));

  const flowRef = useRef<StructuredDiagramHandle>(null);

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [showTips, setShowTips] = useState(true);
  const [liveProgress, setLiveProgress] = useState<JobProgress | null>(null);

  const [diagramType, setDiagramType] =
    useState<DiagramGenerateRequest['diagram_type']>('architecture');
  const [direction, setDirection] = useState<'TB' | 'LR'>('TB');
  const [customPrompt, setCustomPrompt] = useState('');
  const [title, setTitle] = useState('');

  const [flowState, setFlowState] = useState<DiagramFlowState>(EMPTY_FLOW);
  const savedWhiteboardRef = useRef<DiagramWhiteboardState>(EMPTY_WHITEBOARD);
  const [aiGenerated, setAiGenerated] = useState(false);
  const [readyVersion, setReadyVersion] = useState(0);

  const persistWorkspace = useCallback(
    async (opts?: { silent?: boolean }) => {
      const nextFlow = flowRef.current ? flowRef.current.getFlowState() : flowState;
      setFlowState(nextFlow);
      setSaving(true);
      try {
        const payload: DiagramStudioState = {
          active_engine: 'flow',
          diagram_type: diagramType,
          title: title || filename.replace(/\.[^.]+$/, ''),
          flow: nextFlow,
          whiteboard: savedWhiteboardRef.current,
          ai_generated: aiGenerated,
        };
        await studyApi.saveDiagram(fileId, payload);
        setDirty(false);
        if (!opts?.silent) {
          toast.success('Diagram workspace saved.');
        }
      } catch (err) {
        if (!opts?.silent) {
          toast.error(
            err instanceof ApiError ? err.message : 'Could not save diagram.',
          );
        }
      } finally {
        setSaving(false);
      }
    },
    [aiGenerated, diagramType, fileId, filename, flowState, title],
  );

  // Load saved workspace whenever the modal opens for a document
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    Promise.resolve().then(async () => {
      if (cancelled) return;
      setLoading(true);
      try {
        const saved = await studyApi.getDiagram(fileId);
        if (cancelled) return;
        const validType = DIAGRAM_TYPE_OPTIONS.some(
          (opt) => opt.value === saved.diagram_type,
        )
          ? (saved.diagram_type as DiagramGenerateRequest['diagram_type'])
          : 'architecture';
        setDiagramType(validType);
        setDirection(saved.flow?.direction === 'LR' ? 'LR' : 'TB');
        setTitle(saved.title || filename.replace(/\.[^.]+$/, ''));
        setFlowState(saved.flow ?? EMPTY_FLOW);
        savedWhiteboardRef.current = saved.whiteboard ?? EMPTY_WHITEBOARD;
        setAiGenerated(Boolean(saved.ai_generated));
        setDirty(false);
        setReadyVersion((v) => v + 1);
      } catch {
        if (!cancelled) {
          setFlowState(EMPTY_FLOW);
          savedWhiteboardRef.current = EMPTY_WHITEBOARD;
          setTitle(filename.replace(/\.[^.]+$/, ''));
          setDirty(false);
          setReadyVersion((v) => v + 1);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [fileId, filename, isOpen]);

  // Poll live /status job_progress during local AI generation
  useEffect(() => {
    if (!generating) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const st = await filesApi.status(fileId);
        const prog = st.progress;
        if (!cancelled && prog && !prog.done) {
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
  }, [fileId, generating]);

  // Ctrl+S inside modal (keep Escape free for tool cancellation)
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void persistWorkspace();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, persistWorkspace]);

  const handleGenerateAi = async () => {
    if (!canGenerate) {
      toast.error('AI diagram generation requires Tier A or Tier B hardware.');
      return;
    }
    setGenerating(true);
    setLiveProgress(null);
    try {
      const res = await studyApi.generateDiagram(fileId, {
        diagram_type: diagramType,
        prompt: customPrompt.trim(),
        direction,
      });
      const laidOutNodes = layoutFlowGraph(
        res.flow.nodes,
        res.flow.edges,
        direction,
      );
      const nextFlow: DiagramFlowState = {
        nodes: laidOutNodes,
        edges: res.flow.edges,
        direction,
      };
      setFlowState(nextFlow);
      setTitle(res.title || title);
      setAiGenerated(true);
      setDirty(false);

      if (flowRef.current) {
        flowRef.current.loadFlowState(nextFlow);
      } else {
        setReadyVersion((v) => v + 1);
      }

      toast.success(
        res.is_fallback
          ? 'Created starter outline diagram — drag or edit any node.'
          : `Generated ${laidOutNodes.length}-node diagram with local AI.`,
      );
      useNotificationsStore.getState().pushNotification({
        kind: 'ai',
        title: 'Diagram ready',
        description: filename,
        href: `/app/files/${fileId}`,
      });
    } catch (err) {
      toast.error(
        err instanceof ApiError
          ? err.message
          : 'Could not generate diagram right now.',
      );
    } finally {
      setGenerating(false);
      setLiveProgress(null);
    }
  };

  const fileStem = filename.replace(/\.[^.]+$/, '') || 'diagram';

  const handleExportPng = async () => {
    try {
      await flowRef.current?.exportPng(`${fileStem}-diagram`);
    } catch {
      toast.error('Could not export PNG.');
    }
  };

  const handleExportSvg = async () => {
    try {
      await flowRef.current?.exportSvg(`${fileStem}-diagram`);
    } catch {
      toast.error('Could not export SVG.');
    }
  };

  const handleCopyPng = async () => {
    try {
      await flowRef.current?.copyPng();
    } catch {
      toast.error('Could not copy diagram image to clipboard.');
    }
  };

  const handleCloseStudio = () => {
    if (dirty) {
      void persistWorkspace({ silent: true });
    }
    onClose();
  };

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex flex-col bg-paper text-ink"
      role="dialog"
      aria-modal="true"
      aria-label="Diagram Studio"
    >
      {/* Top Studio Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b-[1.5px] border-line bg-card px-4 py-2.5 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-blue/30 bg-blue-wash text-blue-ink">
            <Network className="size-4.5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-body font-bold text-ink">Diagram Studio</h2>
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 text-[10px] font-semibold',
                  saving
                    ? 'bg-blue-wash text-blue-ink'
                    : dirty
                      ? 'bg-sunny-wash text-amber-ink'
                      : 'bg-mint-wash text-mint-ink',
                )}
              >
                {saving ? 'Saving…' : dirty ? 'Unsaved edits' : 'Saved'}
              </span>
            </div>
            <p className="truncate text-[11px] text-muted">{filename}</p>
          </div>
        </div>

        {/* Save + Export Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant={dirty ? 'primary' : 'secondary'}
            loading={saving}
            onClick={() => void persistWorkspace()}
            leadingIcon={<Save className="size-3.5" aria-hidden="true" />}
            title="Save workspace (Ctrl+S)"
          >
            Save
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void handleCopyPng()}
            leadingIcon={<Copy className="size-3.5" aria-hidden="true" />}
            title="Copy diagram image as PNG"
          >
            Copy PNG
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void handleExportPng()}
            leadingIcon={<FileImage className="size-3.5" aria-hidden="true" />}
            title="Download diagram as PNG"
          >
            PNG
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void handleExportSvg()}
            title="Download crisp vector SVG"
          >
            SVG
          </Button>
          <button
            type="button"
            onClick={handleCloseStudio}
            aria-label="Close Diagram Studio"
            className="ml-1 rounded-lg border border-line bg-paper-alt p-1.5 text-muted transition-colors hover:text-ink"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* AI Generation Toolbar */}
      <div className="border-b border-line bg-paper-alt/90 px-4 py-2 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="inline-flex items-center gap-1 rounded-md border border-blue/25 bg-blue-wash/70 px-2 py-1 text-[11px] font-bold text-blue-ink"
            title="Controls what type of diagram the local AI generates from your document"
          >
            <Sparkles className="size-3" aria-hidden="true" />
            <span>AI Generator</span>
          </span>
          <select
            aria-label="AI Diagram type"
            value={diagramType}
            onChange={(e) =>
              setDiagramType(
                e.target.value as DiagramGenerateRequest['diagram_type'],
              )
            }
            className="rounded-lg border border-line bg-card px-2.5 py-1.5 text-caption font-medium text-ink focus:border-blue focus:outline-none"
          >
            {DIAGRAM_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Layout direction"
            value={direction}
            onChange={(e) => setDirection(e.target.value as 'TB' | 'LR')}
            className="rounded-lg border border-line bg-card px-2.5 py-1.5 text-caption font-medium text-ink focus:border-blue focus:outline-none"
          >
            <option value="TB">Top &rarr; Bottom</option>
            <option value="LR">Left &rarr; Right</option>
          </select>

          <input
            type="text"
            value={customPrompt}
            onChange={(e) => setCustomPrompt(e.target.value)}
            placeholder="Optional focus (e.g. Decorator Pattern hierarchy or Auth request flow)…"
            className="min-w-[220px] flex-1 rounded-lg border border-line bg-card px-3 py-1.5 text-caption text-ink placeholder:text-muted focus:border-blue focus:outline-none"
          />

          <Button
            size="sm"
            variant="primary"
            disabled={!canGenerate || generating}
            loading={generating}
            onClick={() => void handleGenerateAi()}
            leadingIcon={<Sparkles className="size-3.5" aria-hidden="true" />}
            title={
              canGenerate
                ? 'Generate structured nodes and edges from this document using local AI'
                : 'AI diagram generation requires Tier A or Tier B hardware'
            }
          >
            {generating
              ? liveProgress?.stage || 'Designing diagram…'
              : 'Generate with AI'}
          </Button>
        </div>

        {showTips && (
          <div className="mt-2 flex items-center justify-between gap-3 rounded-lg border border-blue/25 bg-blue-wash/45 px-3 py-1.5 text-[11px] text-ink">
            <div className="flex items-center gap-2">
              <Info className="size-3.5 shrink-0 text-blue-ink" aria-hidden="true" />
              <span>
                <strong>Tip:</strong> Local AI works best with{' '}
                <strong>6–15 nodes</strong>. Click any sidebar shape then drag on canvas to draw &amp; size it, hold{' '}
                <strong>Ctrl</strong> to pan, or sketch custom symbols with{' '}
                <strong>Ink to Shape (K)</strong>.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowTips(false)}
              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold text-muted hover:text-ink"
            >
              Hide
            </button>
          </div>
        )}
      </div>

      {/* Main Canvas Area */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {loading ? (
          <div className="flex flex-1 items-center justify-center gap-3 text-muted">
            <Loader2 className="size-6 animate-spin text-blue" />
            <span className="text-body font-medium">Loading Diagram Studio…</span>
          </div>
        ) : (
          <StructuredDiagramCanvas
            key={`flow-${fileId}-${readyVersion}`}
            ref={flowRef}
            fileId={fileId}
            canGenerate={canGenerate}
            initialState={flowState}
            isDark={isDark}
            onDirtyChange={() => setDirty(true)}
          />
        )}
      </div>
    </div>,
    document.body,
  );
}
