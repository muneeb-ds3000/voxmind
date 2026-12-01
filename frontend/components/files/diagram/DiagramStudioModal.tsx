'use client';

import {
  ArrowRight,
  Copy,
  FileImage,
  Info,
  Loader2,
  Network,
  PencilRuler,
  Save,
  Sparkles,
  Workflow,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import {
  ExcalidrawWhiteboard,
  type ExcalidrawWhiteboardHandle,
} from '@/components/files/diagram/ExcalidrawWhiteboard';
import {
  StructuredDiagramCanvas,
  type StructuredDiagramHandle,
} from '@/components/files/diagram/StructuredDiagramCanvas';
import { Button } from '@/components/ui/Button';
import { ApiError } from '@/lib/api/client';
import {
  type DiagramEdgeSpec,
  type DiagramFlowState,
  type DiagramGenerateRequest,
  type DiagramNodeSpec,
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
  const whiteboardRef = useRef<ExcalidrawWhiteboardHandle>(null);

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [showTips, setShowTips] = useState(true);
  const [liveProgress, setLiveProgress] = useState<JobProgress | null>(null);

  const [activeEngine, setActiveEngine] = useState<'flow' | 'whiteboard'>('flow');
  const [diagramType, setDiagramType] =
    useState<DiagramGenerateRequest['diagram_type']>('architecture');
  const [direction, setDirection] = useState<'TB' | 'LR'>('TB');
  const [customPrompt, setCustomPrompt] = useState('');
  const [title, setTitle] = useState('');

  // Snapshots kept in sync across engine switches and loads
  const [flowState, setFlowState] = useState<DiagramFlowState>(EMPTY_FLOW);
  const [whiteboardState, setWhiteboardState] =
    useState<DiagramWhiteboardState>(EMPTY_WHITEBOARD);
  const [aiGenerated, setAiGenerated] = useState(false);
  const [readyVersion, setReadyVersion] = useState(0);
  const [pendingTransfer, setPendingTransfer] = useState<{
    nodes: DiagramNodeSpec[];
    edges: DiagramEdgeSpec[];
  } | null>(null);

  const captureCurrentSnapshots = useCallback(() => {
    const nextFlow =
      activeEngine === 'flow' && flowRef.current
        ? flowRef.current.getFlowState()
        : flowState;
    const nextWhiteboard =
      activeEngine === 'whiteboard' && whiteboardRef.current
        ? whiteboardRef.current.getWhiteboardState()
        : whiteboardState;
    return { nextFlow, nextWhiteboard };
  }, [activeEngine, flowState, whiteboardState]);

  const persistWorkspace = useCallback(
    async (opts?: { silent?: boolean; overrideEngine?: 'flow' | 'whiteboard' }) => {
      const { nextFlow, nextWhiteboard } = captureCurrentSnapshots();
      setFlowState(nextFlow);
      setWhiteboardState(nextWhiteboard);
      setSaving(true);
      try {
        const payload: DiagramStudioState = {
          active_engine: opts?.overrideEngine ?? activeEngine,
          diagram_type: diagramType,
          title: title || filename.replace(/\.[^.]+$/, ''),
          flow: nextFlow,
          whiteboard: nextWhiteboard,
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
    [
      activeEngine,
      aiGenerated,
      captureCurrentSnapshots,
      diagramType,
      fileId,
      filename,
      title,
    ],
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
        setActiveEngine(saved.active_engine === 'whiteboard' ? 'whiteboard' : 'flow');
        const validType = DIAGRAM_TYPE_OPTIONS.some(
          (opt) => opt.value === saved.diagram_type,
        )
          ? (saved.diagram_type as DiagramGenerateRequest['diagram_type'])
          : 'architecture';
        setDiagramType(validType);
        setDirection(saved.flow?.direction === 'LR' ? 'LR' : 'TB');
        setTitle(saved.title || filename.replace(/\.[^.]+$/, ''));
        setFlowState(saved.flow ?? EMPTY_FLOW);
        setWhiteboardState(saved.whiteboard ?? EMPTY_WHITEBOARD);
        setAiGenerated(Boolean(saved.ai_generated));
        setDirty(false);
        setReadyVersion((v) => v + 1);
      } catch {
        if (!cancelled) {
          setFlowState(EMPTY_FLOW);
          setWhiteboardState(EMPTY_WHITEBOARD);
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

  // Ctrl+S inside modal (keep Escape free for Excalidraw / React Flow tool deselection)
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

  const switchEngine = (target: 'flow' | 'whiteboard') => {
    if (target === activeEngine) return;
    const { nextFlow, nextWhiteboard } = captureCurrentSnapshots();
    setFlowState(nextFlow);
    setWhiteboardState(nextWhiteboard);
    setActiveEngine(target);
  };

  const handleSendToWhiteboard = () => {
    const currentFlow =
      activeEngine === 'flow' && flowRef.current
        ? flowRef.current.getFlowState()
        : flowState;
    if (currentFlow.nodes.length === 0) {
      toast.info('Add or generate nodes first to transfer into the Whiteboard.');
      return;
    }
    setFlowState(currentFlow);
    setPendingTransfer({
      nodes: currentFlow.nodes,
      edges: currentFlow.edges,
    });
    setActiveEngine('whiteboard');
    setDirty(true);
    toast.success('Converted structured diagram into editable Whiteboard shapes.');
  };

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

      if (activeEngine === 'flow') {
        if (flowRef.current) {
          flowRef.current.loadFlowState(nextFlow);
        } else {
          setReadyVersion((v) => v + 1);
        }
      } else {
        whiteboardRef.current?.loadFromFlowGraph(nextFlow.nodes, nextFlow.edges);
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
      if (activeEngine === 'flow') {
        await flowRef.current?.exportPng(`${fileStem}-diagram`);
      } else {
        await whiteboardRef.current?.exportPng(`${fileStem}-whiteboard`);
      }
    } catch {
      toast.error('Could not export PNG.');
    }
  };

  const handleExportSvg = async () => {
    try {
      if (activeEngine === 'flow') {
        await flowRef.current?.exportSvg(`${fileStem}-diagram`);
      } else {
        await whiteboardRef.current?.exportSvg(`${fileStem}-whiteboard`);
      }
    } catch {
      toast.error('Could not export SVG.');
    }
  };

  const handleCopyPng = async () => {
    try {
      if (activeEngine === 'flow') {
        await flowRef.current?.copyPng();
      } else {
        await whiteboardRef.current?.copyPng();
      }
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

        {/* Engine Switcher */}
        <div
          role="tablist"
          aria-label="Diagram engine"
          className="inline-flex rounded-xl border border-line bg-paper-alt p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeEngine === 'flow'}
            onClick={() => switchEngine('flow')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-caption font-semibold transition-colors',
              activeEngine === 'flow'
                ? 'bg-card text-ink shadow-xs border border-line'
                : 'text-muted hover:text-ink',
            )}
          >
            <Workflow className="size-3.5 text-blue-ink" aria-hidden="true" />
            <span>Structured Diagram</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeEngine === 'whiteboard'}
            onClick={() => switchEngine('whiteboard')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-caption font-semibold transition-colors',
              activeEngine === 'whiteboard'
                ? 'bg-card text-ink shadow-xs border border-line'
                : 'text-muted hover:text-ink',
            )}
          >
            <PencilRuler className="size-3.5 text-mint-ink" aria-hidden="true" />
            <span>Freehand Whiteboard</span>
          </button>
        </div>

        {/* Save + Export Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          {activeEngine === 'flow' && (
            <Button
              size="sm"
              variant="secondary"
              onClick={handleSendToWhiteboard}
              trailingIcon={<ArrowRight className="size-3.5" aria-hidden="true" />}
              title="Convert current structured diagram into editable Whiteboard shapes"
            >
              Send to Whiteboard
            </Button>
          )}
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
                <strong>Local AI tip:</strong> Best precision with{' '}
                <strong>6–15 nodes</strong>. Drag, relabel, add shapes, or send to the
                Freehand Whiteboard to refine any part manually.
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
        ) : activeEngine === 'flow' ? (
          <StructuredDiagramCanvas
            key={`flow-${fileId}-${readyVersion}`}
            ref={flowRef}
            initialState={flowState}
            isDark={isDark}
            onDirtyChange={() => setDirty(true)}
          />
        ) : (
          <ExcalidrawWhiteboard
            key={`wb-${fileId}-${readyVersion}`}
            ref={whiteboardRef}
            initialState={whiteboardState}
            isDark={isDark}
            onDirtyChange={() => setDirty(true)}
            pendingFlowTransfer={pendingTransfer}
            onPendingTransferApplied={() => setPendingTransfer(null)}
          />
        )}
      </div>
    </div>,
    document.body,
  );
}
