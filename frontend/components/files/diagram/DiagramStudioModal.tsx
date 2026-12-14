'use client';

import {
  Copy,
  Download,
  FileImage,
  FilePlus2,
  FolderOpen,
  History,
  Info,
  Loader2,
  Network,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { type ChangeEvent, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { DiagramMiniPreview } from '@/components/files/diagram/DiagramMiniPreview';
import {
  StructuredDiagramCanvas,
  type StructuredDiagramHandle,
} from '@/components/files/diagram/StructuredDiagramCanvas';
import { Button } from '@/components/ui/Button';
import { ApiError } from '@/lib/api/client';
import { fileDetailHref } from '@/lib/utils/routes';
import {
  type DiagramFlowState,
  type DiagramGenerateRequest,
  type DiagramStudioState,
  type DiagramSummary,
  type DiagramWhiteboardState,
  diagramsApi,
  studyApi,
} from '@/lib/api/endpoints';
import {
  downloadVoxDiagramFile,
  parseVoxDiagramFile,
} from '@/lib/diagram/diagramFileFormat';
import { useModalJobProgress } from '@/lib/hooks/useModalJobProgress';
import { useNotificationsStore } from '@/lib/stores/notifications';
import { DARK_THEMES, resolveThemeName, usePrefs } from '@/lib/stores/prefs';
import { cn } from '@/lib/utils/cn';
import {
  assignOptimalEdgeHandles,
  layoutFlowGraph,
} from '@/lib/utils/diagramLayout';
import { formatRelative } from '@/lib/utils/format';

interface DiagramStudioModalProps {
  isOpen: boolean;
  onClose: () => void;
  fileId?: number | null;
  filename?: string;
  initialDiagramId?: number | null;
  startBlank?: boolean;
  canGenerate: boolean;
  onDiagramsChanged?: () => void;
}

const VALID_DIAGRAM_TYPES = new Set<
  'architecture' | 'flowchart' | 'class' | 'concept' | 'sequence'
>(['architecture', 'flowchart', 'class', 'concept', 'sequence']);

const EMPTY_FLOW: DiagramFlowState = {
  nodes: [],
  edges: [],
  direction: 'TB',
};

const EMPTY_WHITEBOARD: DiagramWhiteboardState = {
  elements: [],
  app_state: {},
};

const DOC_CONTEXT_RE =
  /\b(?:this|the|my|uploaded)\s+(?:doc|document|file|pdf|paper|book|novel|story|article|text|chapter|section|slides?|notes?)\b|\b(?:based\s+on|from\s+the\s+text|above|chapter\s+\d+|section\s+\d+|author|protagonist|characters?|summarize|summary\s+of)\b/i;

const FILENAME_STOPWORDS = new Set([
  'document',
  'slides',
  'lecture',
  'notes',
  'chapter',
  'paper',
  'article',
  'study',
  'guide',
  'intro',
  'introduction',
  'overview',
  'draft',
  'final',
  'version',
]);

function detectDocReference(prompt: string, filename?: string): boolean {
  const cleaned = prompt.trim();
  if (!cleaned) return true;
  if (DOC_CONTEXT_RE.test(cleaned)) return true;
  if (filename) {
    const stem = filename.replace(/\.[^/.]+$/, '').toLowerCase();
    const stemTokens = stem
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 5 && !FILENAME_STOPWORDS.has(t));
    const promptTokens = new Set(
      cleaned
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 4),
    );
    if (stemTokens.some((tok) => promptTokens.has(tok))) {
      return true;
    }
  }
  return false;
}

export function DiagramStudioModal({
  isOpen,
  onClose,
  fileId = null,
  filename = '',
  initialDiagramId = null,
  startBlank = false,
  canGenerate,
  onDiagramsChanged,
}: DiagramStudioModalProps) {
  const { theme } = usePrefs();
  const isDark = DARK_THEMES.has(resolveThemeName(theme));

  const flowRef = useRef<StructuredDiagramHandle>(null);
  const voxFileInputRef = useRef<HTMLInputElement>(null);

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [showTips, setShowTips] = useState(true);
  const [useDocContext, setUseDocContext] = useState(typeof fileId === 'number');
  const [docContextManual, setDocContextManual] = useState(false);

  const [activeDiagramId, setActiveDiagramId] = useState<number | null>(null);
  const [diagramType, setDiagramType] =
    useState<NonNullable<DiagramGenerateRequest['diagram_type']>>('architecture');
  const [direction, setDirection] = useState<'TB' | 'LR'>('TB');
  const [customPrompt, setCustomPrompt] = useState('');
  const [title, setTitle] = useState('');

  const [flowState, setFlowState] = useState<DiagramFlowState>(EMPTY_FLOW);
  const savedWhiteboardRef = useRef<DiagramWhiteboardState>(EMPTY_WHITEBOARD);
  const [aiGenerated, setAiGenerated] = useState(false);
  const [readyVersion, setReadyVersion] = useState(0);

  // Saved Diagrams Drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerScope, setDrawerScope] = useState<'current' | 'all'>(() =>
    typeof fileId === 'number' ? 'current' : 'all',
  );
  const [drawerSearch, setDrawerSearch] = useState('');
  const [savedDiagrams, setSavedDiagrams] = useState<DiagramSummary[]>([]);
  const [loadingDrawer, setLoadingDrawer] = useState(false);

  const defaultDocTitle = filename
    ? filename.replace(/\.[^.]+$/, '')
    : 'Untitled Diagram';

  const refreshSavedDiagrams = useCallback(async () => {
    setLoadingDrawer(true);
    try {
      const rows = await diagramsApi.list(
        typeof fileId === 'number' && drawerScope === 'current'
          ? { fileId }
          : undefined,
      );
      setSavedDiagrams(rows);
      return rows;
    } catch {
      return [];
    } finally {
      setLoadingDrawer(false);
    }
  }, [drawerScope, fileId]);

  const buildCurrentState = useCallback((): DiagramStudioState => {
    const nextFlow = flowRef.current ? flowRef.current.getFlowState() : flowState;
    return {
      active_engine: 'flow',
      diagram_type: diagramType,
      title: title.trim() || defaultDocTitle,
      flow: nextFlow,
      whiteboard: savedWhiteboardRef.current,
      ai_generated: aiGenerated,
    };
  }, [aiGenerated, defaultDocTitle, diagramType, flowState, title]);

  const persistWorkspace = useCallback(
    async (opts?: { silent?: boolean; forceNewCopy?: boolean }) => {
      const payload = buildCurrentState();
      const targetTitle = opts?.forceNewCopy
        ? `${payload.title} (Copy)`
        : payload.title;
      payload.title = targetTitle;
      setFlowState(payload.flow);
      setSaving(true);
      try {
        let savedRecordId = activeDiagramId;
        if (opts?.forceNewCopy || activeDiagramId === null) {
          const created = await diagramsApi.create({
            title: targetTitle,
            file_id: typeof fileId === 'number' ? fileId : null,
            diagram_type: diagramType,
            state: payload,
          });
          savedRecordId = created.id;
          setActiveDiagramId(created.id);
          setTitle(created.title);
        } else {
          const updated = await diagramsApi.update(activeDiagramId, {
            title: targetTitle,
            diagram_type: diagramType,
            state: payload,
          });
          setTitle(updated.title);
        }

        // Keep legacy per-file cache mirrored when linked to a document
        if (typeof fileId === 'number' && !opts?.forceNewCopy) {
          void studyApi.saveDiagram(fileId, payload).catch(() => {});
        }

        setDirty(false);
        void refreshSavedDiagrams();
        onDiagramsChanged?.();

        if (!opts?.silent) {
          toast.success(
            `Saved "${targetTitle}" (#${savedRecordId}) to My Diagrams — reopen anytime from Diagrams or export .voxdiagram.`,
          );
          useNotificationsStore.getState().pushNotification({
            kind: 'system',
            title: `Diagram saved: ${targetTitle}`,
            description:
              typeof fileId === 'number' && filename
                ? `Linked to "${filename}" · Available in Diagrams`
                : 'Stored in My Diagrams',
            href: '/app/diagrams',
          });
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
      activeDiagramId,
      buildCurrentState,
      diagramType,
      fileId,
      filename,
      onDiagramsChanged,
      refreshSavedDiagrams,
    ],
  );

  const applyLoadedDetail = useCallback(
    (detail: {
      id: number | null;
      title: string;
      diagram_type: string;
      ai_generated?: boolean;
      state: DiagramStudioState;
    }) => {
      const rawType = (detail.diagram_type || '').toLowerCase();
      const validType = VALID_DIAGRAM_TYPES.has(
        rawType as 'architecture' | 'flowchart' | 'class' | 'concept' | 'sequence',
      )
        ? (rawType as 'architecture' | 'flowchart' | 'class' | 'concept' | 'sequence')
        : 'architecture';
      setActiveDiagramId(detail.id);
      setDiagramType(validType);
      setDirection(detail.state.flow?.direction === 'LR' ? 'LR' : 'TB');
      setTitle(detail.title || defaultDocTitle);
      setFlowState(detail.state.flow ?? EMPTY_FLOW);
      savedWhiteboardRef.current = detail.state.whiteboard ?? EMPTY_WHITEBOARD;
      setAiGenerated(Boolean(detail.ai_generated ?? detail.state.ai_generated));
      setDirty(detail.id === null && (detail.state.flow?.nodes?.length ?? 0) > 0);
      setReadyVersion((v) => v + 1);
    },
    [defaultDocTitle],
  );

  // Load workspace whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    Promise.resolve().then(async () => {
      if (cancelled) return;
      setDrawerScope(typeof fileId === 'number' ? 'current' : 'all');
      setLoading(true);
      try {
        const list = await diagramsApi.list(
          typeof fileId === 'number' ? { fileId } : undefined,
        );
        if (cancelled) return;
        setSavedDiagrams(list);

        if (typeof initialDiagramId === 'number') {
          const detail = await diagramsApi.get(initialDiagramId);
          if (!cancelled) applyLoadedDetail(detail);
          return;
        }

        if (startBlank) {
          applyLoadedDetail({
            id: null,
            title: typeof fileId === 'number' ? `${defaultDocTitle} Diagram` : 'Untitled Diagram',
            diagram_type: 'architecture',
            state: {
              active_engine: 'flow',
              diagram_type: 'architecture',
              title: '',
              flow: EMPTY_FLOW,
              whiteboard: EMPTY_WHITEBOARD,
            },
          });
          return;
        }

        if (typeof fileId === 'number' && list.length > 0) {
          const detail = await diagramsApi.get(list[0].id);
          if (!cancelled) applyLoadedDetail(detail);
          return;
        }

        if (typeof fileId === 'number') {
          try {
            const legacy = await studyApi.getDiagram(fileId);
            if (!cancelled) {
              applyLoadedDetail({
                id: null,
                title: legacy.title || defaultDocTitle,
                diagram_type: legacy.diagram_type || 'architecture',
                ai_generated: legacy.ai_generated,
                state: legacy,
              });
            }
            return;
          } catch {
            /* fall through to clean canvas */
          }
        }

        if (!cancelled) {
          applyLoadedDetail({
            id: null,
            title: defaultDocTitle,
            diagram_type: 'architecture',
            state: {
              active_engine: 'flow',
              diagram_type: 'architecture',
              title: defaultDocTitle,
              flow: EMPTY_FLOW,
              whiteboard: EMPTY_WHITEBOARD,
            },
          });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [applyLoadedDetail, defaultDocTitle, fileId, initialDiagramId, isOpen, startBlank]);

  useEffect(() => {
    if (!isOpen || !drawerOpen) return;
    let active = true;
    Promise.resolve().then(() => {
      if (active) void refreshSavedDiagrams();
    });
    return () => {
      active = false;
    };
  }, [drawerOpen, drawerScope, isOpen, refreshSavedDiagrams]);

  // Poll live /status job_progress during local AI generation
  const liveProgress = useModalJobProgress({
    fileId,
    active: generating && typeof fileId === 'number',
  });

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setDocContextManual(false);
      setUseDocContext(typeof fileId === 'number');
    });
    return () => {
      active = false;
    };
  }, [isOpen, fileId]);

  // Ctrl+S inside modal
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

  const handleOpenSavedDiagram = async (diagramId: number) => {
    if (dirty) {
      await persistWorkspace({ silent: true });
    }
    setLoading(true);
    try {
      const detail = await diagramsApi.get(diagramId);
      applyLoadedDetail(detail);
      setDrawerOpen(false);
    } catch {
      toast.error('Could not open selected diagram.');
    } finally {
      setLoading(false);
    }
  };

  const handleCreateNewBlank = async () => {
    const current = buildCurrentState();
    if (dirty && (current.flow.nodes.length > 0 || activeDiagramId !== null)) {
      await persistWorkspace({ silent: true });
    }
    const nextNum = savedDiagrams.length + 1;
    const nextTitle =
      typeof fileId === 'number'
        ? `${defaultDocTitle} (${nextNum})`
        : `Diagram ${nextNum}`;
    applyLoadedDetail({
      id: null,
      title: nextTitle,
      diagram_type: diagramType,
      ai_generated: false,
      state: {
        active_engine: 'flow',
        diagram_type: diagramType,
        title: nextTitle,
        flow: EMPTY_FLOW,
        whiteboard: EMPTY_WHITEBOARD,
      },
    });
    setDirty(false);
    setDrawerOpen(false);
    toast.info('Started a fresh blank diagram.');
  };

  const handleDeleteSavedDiagram = async (diagramId: number, diagTitle: string) => {
    try {
      await diagramsApi.remove(diagramId);
      setSavedDiagrams((prev) => prev.filter((d) => d.id !== diagramId));
      onDiagramsChanged?.();
      if (activeDiagramId === diagramId) {
        setActiveDiagramId(null);
        setDirty(true);
      }
      toast.success(`Deleted "${diagTitle}".`);
    } catch {
      toast.error('Could not delete diagram.');
    }
  };

  const handleDuplicateSavedDiagram = async (diagramId: number) => {
    try {
      const dup = await diagramsApi.duplicate(diagramId);
      await refreshSavedDiagrams();
      onDiagramsChanged?.();
      applyLoadedDetail(dup);
      toast.success(`Opened copy "${dup.title}".`);
    } catch {
      toast.error('Could not duplicate diagram.');
    }
  };

  const handleSaveVoxFile = () => {
    const state = buildCurrentState();
    const outFile = downloadVoxDiagramFile(
      title.trim() || defaultDocTitle,
      diagramType,
      state,
    );
    toast.success(`Downloaded editable diagram file "${outFile}".`);
    useNotificationsStore.getState().pushNotification({
      kind: 'download',
      title: 'Saved .voxdiagram file',
      description: outFile,
      href: '/app/diagrams',
    });
  };

  const handleImportVoxFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseVoxDiagramFile(text, file.name);
      if (dirty && activeDiagramId !== null) {
        await persistWorkspace({ silent: true });
      }
      applyLoadedDetail({
        id: null,
        title: parsed.title,
        diagram_type: parsed.diagram_type,
        ai_generated: parsed.state.ai_generated,
        state: parsed.state,
      });
      setDirty(true);
      toast.success(`Loaded "${parsed.title}" — click Save to keep it in My Diagrams.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not open diagram file.');
    }
  };

  const handleGenerateAi = async () => {
    const promptText = customPrompt.trim();
    if ((typeof fileId !== 'number' || !useDocContext) && !promptText) {
      toast.info('Describe what diagram you want AI to build (e.g. E-commerce architecture with 3 frames).');
      return;
    }
    if (!canGenerate) {
      toast.error('AI diagram generation requires Tier A, B, or C hardware.');
      return;
    }
    setGenerating(true);
    try {
      const res =
        typeof fileId === 'number'
          ? await studyApi.generateDiagram(fileId, {
              diagram_type: 'auto',
              prompt: promptText,
              direction,
              use_document_context: useDocContext,
            })
          : await diagramsApi.generate({
              diagram_type: 'auto',
              prompt: promptText,
              direction,
            });
      const laidOutNodes = layoutFlowGraph(
        res.flow.nodes,
        res.flow.edges,
        direction,
      );
      const routedEdges = assignOptimalEdgeHandles(laidOutNodes, res.flow.edges, {
        forceReassign: true,
        direction,
      });
      const nextFlow: DiagramFlowState = {
        nodes: laidOutNodes,
        edges: routedEdges,
        direction,
      };
      const resolvedType = VALID_DIAGRAM_TYPES.has(
        res.diagram_type as 'architecture' | 'flowchart' | 'class' | 'concept' | 'sequence',
      )
        ? (res.diagram_type as 'architecture' | 'flowchart' | 'class' | 'concept' | 'sequence')
        : diagramType;
      const nextTitle = res.title || title || defaultDocTitle;
      setDiagramType(resolvedType);
      setFlowState(nextFlow);
      setTitle(nextTitle);
      setAiGenerated(true);
      setDirty(false);

      if (flowRef.current) {
        flowRef.current.loadFlowState(nextFlow);
      } else {
        setReadyVersion((v) => v + 1);
      }

      // Mirror freshly generated diagram into multi-diagram store
      const payload: DiagramStudioState = {
        active_engine: 'flow',
        diagram_type: resolvedType,
        title: nextTitle,
        flow: nextFlow,
        whiteboard: savedWhiteboardRef.current,
        ai_generated: true,
      };
      if (activeDiagramId !== null) {
        await diagramsApi.update(activeDiagramId, {
          title: nextTitle,
          diagram_type: resolvedType,
          state: payload,
        });
      } else {
        const created = await diagramsApi.create({
          title: nextTitle,
          file_id: typeof fileId === 'number' ? fileId : null,
          diagram_type: resolvedType,
          state: payload,
        });
        setActiveDiagramId(created.id);
      }
      void refreshSavedDiagrams();
      onDiagramsChanged?.();

      toast.success(
        res.is_fallback
          ? 'Created starter outline diagram — drag or edit any node.'
          : `Generated ${laidOutNodes.length}-node diagram with local AI.`,
      );
      useNotificationsStore.getState().pushNotification({
        kind: 'ai',
        title: 'Diagram ready',
        description: nextTitle,
        href: typeof fileId === 'number' ? fileDetailHref(fileId) : '/app/diagrams',
      });
    } catch (err) {
      toast.error(
        err instanceof ApiError
          ? err.message
          : 'Could not generate diagram right now.',
      );
    } finally {
      setGenerating(false);
    }
  };

  const fileStem = (title || defaultDocTitle)
    .trim()
    .replace(/[^a-z0-9-_]+/gi, '-')
    .replace(/^-+|-+$/g, '') || 'diagram';

  const handleExportPng = async () => {
    try {
      await flowRef.current?.exportPng(`${fileStem}-diagram`);
      useNotificationsStore.getState().pushNotification({
        kind: 'download',
        title: 'Exported diagram PNG',
        description: `${fileStem}-diagram.png`,
        href: typeof fileId === 'number' ? fileDetailHref(fileId) : '/app/diagrams',
      });
    } catch {
      toast.error('Could not export PNG.');
    }
  };

  const handleExportSvg = async () => {
    try {
      await flowRef.current?.exportSvg(`${fileStem}-diagram`);
      useNotificationsStore.getState().pushNotification({
        kind: 'download',
        title: 'Exported diagram SVG',
        description: `${fileStem}-diagram.svg`,
        href: typeof fileId === 'number' ? fileDetailHref(fileId) : '/app/diagrams',
      });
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
    const cur = buildCurrentState();
    if (dirty && (cur.flow.nodes.length > 0 || activeDiagramId !== null)) {
      void persistWorkspace({ silent: true });
    }
    onClose();
  };

  const filteredDrawerDiagrams = savedDiagrams.filter((d) => {
    const q = drawerSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      d.title.toLowerCase().includes(q) ||
      d.diagram_type.toLowerCase().includes(q) ||
      (d.filename || '').toLowerCase().includes(q)
    );
  });

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-x-0 bottom-0 top-[var(--desktop-tb-h,0px)] z-50 flex flex-col bg-paper text-ink"
      role="dialog"
      aria-modal="true"
      aria-label="Diagram Studio"
    >
      {/* Hidden .voxdiagram file input */}
      <input
        ref={voxFileInputRef}
        type="file"
        accept=".voxdiagram,.json,application/json"
        onChange={(e) => void handleImportVoxFile(e)}
        className="hidden"
      />

      {/* Top Studio Header */}
      <header className="flex flex-wrap items-center justify-between gap-2.5 border-b-[1.5px] border-line bg-card px-4 py-2 sm:px-5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-blue/30 bg-blue-wash text-blue-ink">
            <Network className="size-4.5" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                aria-label="Diagram title"
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setDirty(true);
                }}
                placeholder="Untitled Diagram"
                className="min-w-[150px] max-w-[260px] rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-body font-bold text-ink hover:border-line focus:border-blue focus:bg-paper focus:outline-none"
              />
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
            <p className="truncate px-1.5 text-[10.5px] text-muted">
              {typeof fileId === 'number' && filename
                ? `Linked to ${filename}`
                : 'Standalone Diagram Workspace'}
              {activeDiagramId ? ` · #${activeDiagramId}` : ' · New unsaved draft'}
            </p>
          </div>
        </div>

        {/* Workspace, Disk File & Export Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant={drawerOpen ? 'primary' : 'ghost'}
            onClick={() => setDrawerOpen((v) => !v)}
            leadingIcon={<History className="size-3.5" aria-hidden="true" />}
            title="Browse, open, duplicate, or delete saved diagrams"
          >
            Diagrams ({savedDiagrams.length})
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void handleCreateNewBlank()}
            leadingIcon={<FilePlus2 className="size-3.5" aria-hidden="true" />}
            title="Create a new blank diagram without overwriting existing ones"
          >
            New
          </Button>
          <Button
            size="sm"
            variant={dirty || activeDiagramId === null ? 'primary' : 'secondary'}
            loading={saving}
            onClick={() => void persistWorkspace()}
            leadingIcon={<Save className="size-3.5" aria-hidden="true" />}
            title="Save workspace to library (Ctrl+S)"
          >
            Save
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={saving}
            onClick={() => void persistWorkspace({ forceNewCopy: true })}
            title="Save a separate copy in your Diagrams library"
          >
            Save Copy
          </Button>

          <div className="mx-0.5 hidden h-5 w-px bg-line sm:block" aria-hidden="true" />

          <Button
            size="sm"
            variant="ghost"
            onClick={() => voxFileInputRef.current?.click()}
            leadingIcon={<FolderOpen className="size-3.5" aria-hidden="true" />}
            title="Open an editable .voxdiagram file from disk"
          >
            Open File
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={handleSaveVoxFile}
            leadingIcon={<Download className="size-3.5" aria-hidden="true" />}
            title="Save an editable .voxdiagram file to your computer"
          >
            .voxdiagram
          </Button>

          <div className="mx-0.5 hidden h-5 w-px bg-line sm:block" aria-hidden="true" />

          <Button
            size="sm"
            variant="ghost"
            onClick={() => void handleCopyPng()}
            leadingIcon={<Copy className="size-3.5" aria-hidden="true" />}
            title="Copy diagram image as PNG"
          >
            Copy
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

      {/* Unified Smart AI Generation Toolbar (Document-aware & Prompt-driven) */}
      <div className="border-b border-line bg-paper-alt/90 px-4 py-2 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="inline-flex items-center gap-1 rounded-md border border-blue/25 bg-blue-wash/70 px-2 py-1 text-[11px] font-bold text-blue-ink"
            title="Local AI automatically picks the best diagram type from your prompt and uses the document only when relevant"
          >
            <Sparkles className="size-3" aria-hidden="true" />
            <span>AI Generator</span>
          </span>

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
            onChange={(e) => {
              const val = e.target.value;
              setCustomPrompt(val);
              if (typeof fileId === 'number' && !docContextManual) {
                setUseDocContext(detectDocReference(val, filename));
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !generating && canGenerate) {
                e.preventDefault();
                void handleGenerateAi();
              }
            }}
            placeholder={
              typeof fileId === 'number'
                ? 'Describe any diagram (related to this file or completely standalone, e.g. "3-layer E-commerce architecture")…'
                : 'Describe any diagram to generate with local AI (e.g. "Microservices architecture with API Gateway & Redis")…'
            }
            className="min-w-[240px] flex-1 rounded-lg border border-line bg-card px-3 py-1.5 text-caption text-ink placeholder:text-muted focus:border-blue focus:outline-none"
          />

          {typeof fileId === 'number' && (
            <button
              type="button"
              role="switch"
              aria-checked={useDocContext}
              onClick={() => {
                setDocContextManual(true);
                setUseDocContext((prev) => !prev);
              }}
              title="Include document text as context for this diagram (auto-detected from prompt unless toggled manually)"
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-caption font-medium transition-colors',
                useDocContext
                  ? 'border-blue/40 bg-blue-wash/80 text-blue-ink'
                  : 'border-line bg-card text-muted hover:text-ink',
              )}
            >
              <span
                className={cn(
                  'size-2 rounded-full',
                  useDocContext ? 'bg-blue' : 'bg-muted/40',
                )}
              />
              <span>Use document context</span>
              {!docContextManual && (
                <span className="rounded bg-paper-alt px-1 py-0.2 text-[10px] font-semibold text-muted">
                  Auto
                </span>
              )}
            </button>
          )}

          <Button
            size="sm"
            variant="primary"
            disabled={!canGenerate || generating}
            loading={generating}
            onClick={() => void handleGenerateAi()}
            leadingIcon={<Sparkles className="size-3.5" aria-hidden="true" />}
            title={
              canGenerate
                ? 'Generate structured nodes and edges with local AI'
                : 'AI diagram generation requires Tier A, B, or C hardware'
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
                <strong>Tip:</strong> Ask for any diagram type naturally (frames, ERDs, sequences, flowcharts, or concepts) — AI uses file context when your prompt relates to it and draws independently otherwise. Click any line midpoint to bend, or right-click any item for quick actions.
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

      {/* Main Canvas Area + Slide-Over Saved Diagrams Drawer */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {loading ? (
          <div className="flex flex-1 items-center justify-center gap-3 text-muted">
            <Loader2 className="size-6 animate-spin text-blue" />
            <span className="text-body font-medium">Loading Diagram Studio…</span>
          </div>
        ) : (
          <StructuredDiagramCanvas
            key={`flow-${fileId ?? 'standalone'}-${activeDiagramId ?? 'new'}-${readyVersion}`}
            ref={flowRef}
            fileId={fileId}
            canGenerate={canGenerate}
            initialState={flowState}
            isDark={isDark}
            onDirtyChange={() => setDirty(true)}
          />
        )}

        {/* Saved Diagrams Drawer */}
        {drawerOpen && (
          <aside
            aria-label="Saved Diagrams Drawer"
            className="absolute inset-y-0 right-0 z-40 flex w-80 max-w-full flex-col border-l-[1.5px] border-line bg-card shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-line bg-paper-alt px-4 py-3">
              <div>
                <h3 className="text-caption font-bold text-ink">Saved Diagrams</h3>
                <p className="text-[10.5px] text-muted">
                  Switch, duplicate, or manage your diagrams
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close Saved Diagrams drawer"
                className="rounded-md p-1 text-muted hover:bg-card hover:text-ink"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-2 border-b border-line/70 p-3">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={drawerSearch}
                  onChange={(e) => setDrawerSearch(e.target.value)}
                  placeholder="Filter saved diagrams…"
                  className="w-full rounded-lg border border-line bg-paper py-1.5 pl-8 pr-3 text-[12px] text-ink placeholder:text-muted focus:border-blue focus:outline-none"
                />
              </div>

              {typeof fileId === 'number' && (
                <div className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-paper p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setDrawerScope('current')}
                    className={cn(
                      'rounded-md py-1 font-semibold transition-colors',
                      drawerScope === 'current'
                        ? 'bg-card text-blue-ink shadow-xs'
                        : 'text-muted hover:text-ink',
                    )}
                  >
                    This Document
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerScope('all')}
                    className={cn(
                      'rounded-md py-1 font-semibold transition-colors',
                      drawerScope === 'all'
                        ? 'bg-card text-blue-ink shadow-xs'
                        : 'text-muted hover:text-ink',
                    )}
                  >
                    All Diagrams
                  </button>
                </div>
              )}
            </div>

            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3 [scrollbar-width:thin]">
              {loadingDrawer ? (
                <div className="flex items-center justify-center py-8 text-xs text-muted">
                  <Loader2 className="mr-2 size-4 animate-spin" /> Loading…
                </div>
              ) : filteredDrawerDiagrams.length === 0 ? (
                <div className="rounded-xl border border-dashed border-line p-5 text-center text-[11.5px] text-muted">
                  No saved diagrams found. Click <strong>Save</strong> to store this workspace.
                </div>
              ) : (
                filteredDrawerDiagrams.map((d) => {
                  const isCurrent = d.id === activeDiagramId;
                  return (
                    <div
                      key={d.id}
                      className={cn(
                        'rounded-xl border p-2.5 transition-colors',
                        isCurrent
                          ? 'border-blue bg-blue-wash/40'
                          : 'border-line bg-paper-alt/60 hover:border-blue/45',
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => void handleOpenSavedDiagram(d.id)}
                        className="block w-full text-left"
                      >
                        <DiagramMiniPreview
                          nodes={d.preview_nodes}
                          className="mb-2 h-20 w-full"
                        />
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[12px] font-bold text-ink">
                            {d.title}
                          </span>
                          {isCurrent && (
                            <span className="shrink-0 rounded-full bg-blue px-1.5 py-0.5 text-[9px] font-bold text-white">
                              Open
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[10.5px] text-muted">
                          {d.node_count} shapes · {d.edge_count} links ·{' '}
                          {formatRelative(d.updated_at)}
                        </p>
                      </button>

                      <div className="mt-2 flex items-center justify-end gap-1 border-t border-line/60 pt-1.5">
                        <button
                          type="button"
                          onClick={() => void handleDuplicateSavedDiagram(d.id)}
                          className="rounded px-2 py-0.5 text-[10.5px] font-semibold text-muted hover:bg-card hover:text-ink"
                        >
                          Duplicate
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteSavedDiagram(d.id, d.title)}
                          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] font-semibold text-coral hover:bg-coral-wash/50"
                        >
                          <Trash2 className="size-3" aria-hidden="true" />
                          Delete
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        )}
      </div>
    </div>,
    document.body,
  );
}
