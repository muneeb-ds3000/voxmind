'use client';

import '@xyflow/react/dist/style.css';

import {
  addEdge,
  Background,
  BackgroundVariant,
  type Connection,
  Controls,
  type Edge,
  getNodesBounds,
  getViewportForBounds,
  MarkerType,
  MiniMap,
  type NodeTypes,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import { toBlob, toPng, toSvg } from 'html-to-image';
import {
  ArrowDownUp,
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronRight,
  CopyPlus,
  Layers,
  Map as MapIcon,
  Maximize2,
  PackagePlus,
  Redo2,
  Search,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import {
  type DragEvent,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';

import { DiagramNode } from '@/components/files/diagram/DiagramNode';
import { ShapeThumbnail } from '@/components/files/diagram/ShapeThumbnail';
import type {
  DiagramFlowState,
  DiagramNodeColor,
  DiagramNodeSpec,
} from '@/lib/api/endpoints';
import {
  CORE_CATEGORIES,
  CORE_SHAPES,
  legacyShapeToCoreId,
} from '@/lib/diagram/coreShapes';
import {
  ensureShapeLoaded,
  getPackShapeList,
  getShapeDefinition,
  isPackLoaded,
  loadManifest,
  loadSearchIndex,
  loadShapePack,
  readEnabledPackIds,
  searchAllShapes,
  useShapeRegistryVersion,
  writeEnabledPackIds,
} from '@/lib/diagram/shapeRegistry';
import type { DiagramPackMeta, DiagramShapeDefinition } from '@/lib/diagram/types';
import { cn } from '@/lib/utils/cn';
import {
  type DiagramRFEdge,
  type DiagramRFNode,
  fromReactFlowEdges,
  fromReactFlowNodes,
  layoutFlowGraph,
  toReactFlowEdges,
  toReactFlowNodes,
} from '@/lib/utils/diagramLayout';

const NODE_TYPES: NodeTypes = {
  diagram: DiagramNode,
};

const COLOR_OPTIONS: Array<{
  id: DiagramNodeColor;
  label: string;
  swatch: string;
}> = [
  { id: 'blue', label: 'Blue', swatch: 'bg-blue' },
  { id: 'mint', label: 'Mint', swatch: 'bg-mint' },
  { id: 'amber', label: 'Amber', swatch: 'bg-amber' },
  { id: 'coral', label: 'Coral', swatch: 'bg-coral' },
  { id: 'purple', label: 'Purple', swatch: 'bg-indigo-500' },
  { id: 'slate', label: 'Slate', swatch: 'bg-muted' },
];

export interface StructuredDiagramHandle {
  getFlowState: () => DiagramFlowState;
  loadFlowState: (next: DiagramFlowState) => void;
  applyLayout: (direction: 'TB' | 'LR') => void;
  fitView: () => void;
  exportPng: (fileStem: string) => Promise<void>;
  exportSvg: (fileStem: string) => Promise<void>;
  copyPng: () => Promise<void>;
}

interface StructuredDiagramCanvasProps {
  initialState: DiagramFlowState;
  isDark: boolean;
  onDirtyChange: () => void;
}

function triggerDownload(url: string, filename: string) {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  if (url.startsWith('blob:')) {
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

const InnerCanvas = forwardRef<StructuredDiagramHandle, StructuredDiagramCanvasProps>(
  function InnerCanvas({ initialState, isDark, onDirtyChange }, ref) {
    const registryVersion = useShapeRegistryVersion();
    const reactFlow = useReactFlow<DiagramRFNode, DiagramRFEdge>();
    const wrapperRef = useRef<HTMLDivElement>(null);

    const [direction, setDirection] = useState<'TB' | 'LR'>(
      initialState.direction ?? 'TB',
    );
    const [showMiniMap, setShowMiniMap] = useState(true);

    // Searchable Multi-Pack Shape Library State
    const [searchQuery, setSearchQuery] = useState('');
    const [manifest, setManifest] = useState<DiagramPackMeta[]>([]);
    const [enabledPackIds, setEnabledPackIds] = useState<string[]>(() =>
      readEnabledPackIds(),
    );
    const [packsModalOpen, setPacksModalOpen] = useState(false);
    const [expandedCats, setExpandedCats] = useState<Record<string, boolean>>({
      'Database, Storage & ERD': true,
      'Flowchart (ISO 5807)': true,
      'Basic & Geometric': true,
    });
    const [packLimitByCat, setPackLimitByCat] = useState<Record<string, number>>({});

    // Undo / Redo snapshot stacks
    const pastRef = useRef<DiagramFlowState[]>([]);
    const futureRef = useRef<DiagramFlowState[]>([]);
    const [historyCounts, setHistoryCounts] = useState({ undo: 0, redo: 0 });

    const onRenameNodeRef = useRef<(nodeId: string, nextLabel: string) => void>(
      () => {},
    );

    const attachCallbacks = useCallback(
      (rfNodes: DiagramRFNode[]): DiagramRFNode[] =>
        rfNodes.map((n) => ({
          ...n,
          data: {
            ...n.data,
            onRename: (nodeId: string, label: string) =>
              onRenameNodeRef.current(nodeId, label),
          },
        })),
      [],
    );

    const [nodes, setNodes, onNodesChangeBase] = useNodesState<DiagramRFNode>(
      attachCallbacks(toReactFlowNodes(initialState.nodes)),
    );
    const [edges, setEdges, onEdgesChangeBase] = useEdgesState<DiagramRFEdge>(
      toReactFlowEdges(initialState.edges),
    );

    // Hydrate offline manifest, search index & enabled shape packs on mount
    useEffect(() => {
      let cancelled = false;
      void loadSearchIndex();
      void loadManifest().then((rows) => {
        if (!cancelled) setManifest(rows);
      });
      return () => {
        cancelled = true;
      };
    }, []);

    useEffect(() => {
      for (const pid of enabledPackIds) {
        if (!isPackLoaded(pid)) {
          void loadShapePack(pid);
        }
      }
    }, [enabledPackIds]);

    const pushUndoSnapshot = useCallback(
      (
        currNodes: DiagramRFNode[],
        currEdges: DiagramRFEdge[],
        currDir: 'TB' | 'LR',
      ) => {
        pastRef.current.push({
          nodes: fromReactFlowNodes(currNodes),
          edges: fromReactFlowEdges(currEdges),
          direction: currDir,
        });
        if (pastRef.current.length > 35) pastRef.current.shift();
        futureRef.current = [];
        setHistoryCounts({
          undo: pastRef.current.length,
          redo: 0,
        });
      },
      [],
    );

    useEffect(() => {
      onRenameNodeRef.current = (nodeId: string, nextLabel: string) => {
        pushUndoSnapshot(nodes, edges, direction);
        setNodes((prev) =>
          prev.map((n) =>
            n.id === nodeId ? { ...n, data: { ...n.data, label: nextLabel } } : n,
          ),
        );
        onDirtyChange();
      };
    }, [direction, edges, nodes, onDirtyChange, pushUndoSnapshot, setNodes]);

    const onNodesChange = useCallback(
      (changes: Parameters<typeof onNodesChangeBase>[0]) => {
        if (changes.toArray().some((c) => c.type !== 'select')) {
          onDirtyChange();
        }
        onNodesChangeBase(changes);
      },
      [onDirtyChange, onNodesChangeBase],
    );

    const onEdgesChange = useCallback(
      (changes: Parameters<typeof onEdgesChangeBase>[0]) => {
        if (changes.toArray().some((c) => c.type !== 'select')) {
          onDirtyChange();
        }
        onEdgesChangeBase(changes);
      },
      [onDirtyChange, onEdgesChangeBase],
    );

    const onConnect = useCallback(
      (connection: Connection) => {
        if (!connection.source || !connection.target) return;
        pushUndoSnapshot(nodes, edges, direction);
        setEdges((eds) =>
          addEdge(
            {
              ...connection,
              id: `e-${Date.now()}`,
              type: 'smoothstep',
              markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
              style: { strokeWidth: 2 },
            },
            eds,
          ),
        );
        onDirtyChange();
      },
      [direction, edges, nodes, onDirtyChange, pushUndoSnapshot, setEdges],
    );

    const insertShapeAt = useCallback(
      async (shapeId: string, coords?: { x: number; y: number }) => {
        const def =
          getShapeDefinition(shapeId) ?? (await ensureShapeLoaded(shapeId));
        if (!def) {
          toast.error('Shape definition unavailable.');
          return;
        }
        pushUndoSnapshot(nodes, edges, direction);
        const id = `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
        const count = nodes.length;
        const pos = coords ?? {
          x: 160 + (count % 4) * 55,
          y: 120 + (count % 4) * 45,
        };
        const defaultColor: DiagramNodeColor =
          def.legacyShape === 'decision'
            ? 'amber'
            : def.legacyShape === 'database'
              ? 'mint'
              : def.legacyShape === 'class'
                ? 'purple'
                : def.legacyShape === 'note'
                  ? 'slate'
                  : 'blue';

        const nextSpec: DiagramNodeSpec = {
          id,
          label: def.name.replace(/\s*\([^)]*\)$/, ''),
          subtitle: def.supportsCompartments ? '+field: Type | +method()' : '',
          shape: def.legacyShape,
          shape_id: def.id,
          color: defaultColor,
          width: def.defaultWidth,
          height: def.defaultHeight,
          position: {
            x: Math.round(pos.x),
            y: Math.round(pos.y),
          },
        };
        const [newRf] = attachCallbacks(toReactFlowNodes([nextSpec]));
        setNodes((prev) => [
          ...prev.map((n) => ({ ...n, selected: false })),
          { ...newRf, selected: true },
        ]);
        onDirtyChange();
      },
      [attachCallbacks, direction, edges, nodes, onDirtyChange, pushUndoSnapshot, setNodes],
    );

    const handleDragStartShape = (
      event: DragEvent<HTMLElement>,
      shapeId: string,
    ) => {
      event.dataTransfer.setData('application/voxmind-shape', shapeId);
      event.dataTransfer.effectAllowed = 'copy';
    };

    const handleCanvasDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
      if (event.dataTransfer.types.includes('application/voxmind-shape')) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }
    }, []);

    const handleCanvasDrop = useCallback(
      (event: DragEvent<HTMLDivElement>) => {
        const shapeId = event.dataTransfer.getData('application/voxmind-shape');
        if (!shapeId) return;
        event.preventDefault();
        const flowPos = reactFlow.screenToFlowPosition({
          x: event.clientX,
          y: event.clientY,
        });
        void insertShapeAt(shapeId, flowPos);
      },
      [insertShapeAt, reactFlow],
    );

    const applyLayout = useCallback(
      (dir: 'TB' | 'LR') => {
        pushUndoSnapshot(nodes, edges, direction);
        const specNodes = fromReactFlowNodes(nodes);
        const specEdges = fromReactFlowEdges(edges);
        const laidOut = layoutFlowGraph(specNodes, specEdges, dir);
        setDirection(dir);
        setNodes(attachCallbacks(toReactFlowNodes(laidOut)));
        onDirtyChange();
        window.requestAnimationFrame(() => {
          void reactFlow.fitView({ padding: 0.2, duration: 280 });
        });
      },
      [
        attachCallbacks,
        direction,
        edges,
        nodes,
        onDirtyChange,
        pushUndoSnapshot,
        reactFlow,
        setNodes,
      ],
    );

    const handleUndo = useCallback(() => {
      const prev = pastRef.current.pop();
      if (!prev) return;
      futureRef.current.push({
        nodes: fromReactFlowNodes(nodes),
        edges: fromReactFlowEdges(edges),
        direction,
      });
      setDirection(prev.direction);
      setNodes(attachCallbacks(toReactFlowNodes(prev.nodes)));
      setEdges(toReactFlowEdges(prev.edges));
      setHistoryCounts({
        undo: pastRef.current.length,
        redo: futureRef.current.length,
      });
      onDirtyChange();
    }, [attachCallbacks, direction, edges, nodes, onDirtyChange, setEdges, setNodes]);

    const handleRedo = useCallback(() => {
      const next = futureRef.current.pop();
      if (!next) return;
      pastRef.current.push({
        nodes: fromReactFlowNodes(nodes),
        edges: fromReactFlowEdges(edges),
        direction,
      });
      setDirection(next.direction);
      setNodes(attachCallbacks(toReactFlowNodes(next.nodes)));
      setEdges(toReactFlowEdges(next.edges));
      setHistoryCounts({
        undo: pastRef.current.length,
        redo: futureRef.current.length,
      });
      onDirtyChange();
    }, [attachCallbacks, direction, edges, nodes, onDirtyChange, setEdges, setNodes]);

    const buildExportParams = useCallback(() => {
      const viewportEl = wrapperRef.current?.querySelector(
        '.react-flow__viewport',
      ) as HTMLElement | null;
      if (!viewportEl || nodes.length === 0) return null;
      const bounds = getNodesBounds(nodes);
      const imageWidth = Math.max(960, Math.round(bounds.width + 180));
      const imageHeight = Math.max(640, Math.round(bounds.height + 180));
      const vp = getViewportForBounds(
        bounds,
        imageWidth,
        imageHeight,
        0.35,
        2,
        0.14,
      );
      return {
        viewportEl,
        imageWidth,
        imageHeight,
        backgroundColor: isDark ? '#0f141b' : '#fffdf7',
        style: {
          width: `${imageWidth}px`,
          height: `${imageHeight}px`,
          transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})`,
        },
      };
    }, [isDark, nodes]);

    useImperativeHandle(
      ref,
      () => ({
        getFlowState: () => ({
          nodes: fromReactFlowNodes(nodes),
          edges: fromReactFlowEdges(edges),
          direction,
        }),
        loadFlowState: (next: DiagramFlowState) => {
          pushUndoSnapshot(nodes, edges, direction);
          setDirection(next.direction ?? 'TB');
          const positioned =
            next.nodes.length > 0 && next.nodes.some((n) => !n.position)
              ? layoutFlowGraph(next.nodes, next.edges, next.direction ?? 'TB')
              : next.nodes;
          setNodes(attachCallbacks(toReactFlowNodes(positioned)));
          setEdges(toReactFlowEdges(next.edges));
          window.requestAnimationFrame(() => {
            void reactFlow.fitView({ padding: 0.2, duration: 280 });
          });
        },
        applyLayout,
        fitView: () => {
          void reactFlow.fitView({ padding: 0.2, duration: 250 });
        },
        exportPng: async (fileStem: string) => {
          const cfg = buildExportParams();
          if (!cfg) {
            toast.error('Add at least one node before exporting.');
            return;
          }
          const dataUrl = await toPng(cfg.viewportEl, {
            backgroundColor: cfg.backgroundColor,
            width: cfg.imageWidth,
            height: cfg.imageHeight,
            pixelRatio: 2,
            style: cfg.style,
          });
          triggerDownload(dataUrl, `${fileStem || 'diagram'}.png`);
        },
        exportSvg: async (fileStem: string) => {
          const cfg = buildExportParams();
          if (!cfg) {
            toast.error('Add at least one node before exporting.');
            return;
          }
          const dataUrl = await toSvg(cfg.viewportEl, {
            backgroundColor: cfg.backgroundColor,
            width: cfg.imageWidth,
            height: cfg.imageHeight,
            style: cfg.style,
          });
          triggerDownload(dataUrl, `${fileStem || 'diagram'}.svg`);
        },
        copyPng: async () => {
          const cfg = buildExportParams();
          if (!cfg) {
            toast.error('Add at least one node before copying.');
            return;
          }
          const blob = await toBlob(cfg.viewportEl, {
            backgroundColor: cfg.backgroundColor,
            width: cfg.imageWidth,
            height: cfg.imageHeight,
            pixelRatio: 2,
            style: cfg.style,
          });
          if (!blob) throw new Error('PNG capture returned empty blob');
          await navigator.clipboard.write([
            new ClipboardItem({ 'image/png': blob }),
          ]);
          toast.success('Copied diagram PNG to clipboard.');
        },
      }),
      [
        applyLayout,
        attachCallbacks,
        buildExportParams,
        direction,
        edges,
        nodes,
        pushUndoSnapshot,
        reactFlow,
        setEdges,
        setNodes,
      ],
    );

    const selectedNode = useMemo(
      () => nodes.find((n) => n.selected) ?? null,
      [nodes],
    );
    const selectedEdge = useMemo(
      () => (!selectedNode ? edges.find((e) => e.selected) ?? null : null),
      [edges, selectedNode],
    );

    const selectedShapeDef = useMemo(() => {
      if (!selectedNode) return undefined;
      const sid =
        selectedNode.data.shapeId || legacyShapeToCoreId(selectedNode.data.shape);
      return getShapeDefinition(sid);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedNode, registryVersion]);

    const sameCategoryAlternates = useMemo(() => {
      if (!selectedShapeDef) return [];
      return CORE_SHAPES.filter((s) => s.category === selectedShapeDef.category);
    }, [selectedShapeDef]);

    const updateSelectedNode = (
      patch: Partial<DiagramRFNode['data']> & {
        nextShapeDef?: DiagramShapeDefinition;
      },
    ) => {
      if (!selectedNode) return;
      const { nextShapeDef, ...dataPatch } = patch;
      setNodes((prev) =>
        prev.map((n) => {
          if (n.id !== selectedNode.id) return n;
          return {
            ...n,
            ...(nextShapeDef
              ? {
                  width: nextShapeDef.defaultWidth,
                  height: nextShapeDef.defaultHeight,
                  style: {
                    width: nextShapeDef.defaultWidth,
                    height: nextShapeDef.defaultHeight,
                  },
                }
              : {}),
            data: {
              ...n.data,
              ...dataPatch,
              ...(nextShapeDef
                ? { shapeId: nextShapeDef.id, shape: nextShapeDef.legacyShape }
                : {}),
            },
          };
        }),
      );
      onDirtyChange();
    };

    const duplicateSelectedNode = () => {
      if (!selectedNode) return;
      pushUndoSnapshot(nodes, edges, direction);
      const copyId = `n-${Date.now().toString(36)}`;
      const cloned: DiagramRFNode = {
        ...selectedNode,
        id: copyId,
        position: {
          x: selectedNode.position.x + 48,
          y: selectedNode.position.y + 48,
        },
        selected: true,
        data: { ...selectedNode.data },
      };
      setNodes((prev) => [
        ...prev.map((n) => ({ ...n, selected: false })),
        cloned,
      ]);
      onDirtyChange();
    };

    const deleteSelectedNode = () => {
      if (!selectedNode) return;
      pushUndoSnapshot(nodes, edges, direction);
      const targetId = selectedNode.id;
      setNodes((prev) => prev.filter((n) => n.id !== targetId));
      setEdges((prev) =>
        prev.filter((e) => e.source !== targetId && e.target !== targetId),
      );
      onDirtyChange();
    };

    const updateSelectedEdge = (
      patch: Partial<Edge> & { styleKind?: 'solid' | 'dashed' },
    ) => {
      if (!selectedEdge) return;
      setEdges((prev) =>
        prev.map((e) => {
          if (e.id !== selectedEdge.id) return e;
          const nextDash =
            patch.styleKind !== undefined
              ? patch.styleKind === 'dashed'
              : Boolean(e.style?.strokeDasharray);
          const nextType = patch.type ?? e.type ?? 'smoothstep';
          return {
            ...e,
            ...(patch.label !== undefined ? { label: patch.label || undefined } : {}),
            ...(patch.animated !== undefined ? { animated: patch.animated } : {}),
            type: nextType,
            style: {
              ...(e.style ?? {}),
              strokeWidth: 2,
              strokeDasharray: nextDash ? '6 4' : undefined,
            },
            data: {
              ...(e.data ?? {}),
              style: nextDash ? 'dashed' : 'solid',
              edge_type: nextType,
            },
          };
        }),
      );
      onDirtyChange();
    };

    const deleteSelectedEdge = () => {
      if (!selectedEdge) return;
      pushUndoSnapshot(nodes, edges, direction);
      setEdges((prev) => prev.filter((e) => e.id !== selectedEdge.id));
      onDirtyChange();
    };

    const handleClearCanvas = () => {
      if (nodes.length === 0) return;
      pushUndoSnapshot(nodes, edges, direction);
      setNodes([]);
      setEdges([]);
      onDirtyChange();
    };

    const toggleCategory = (cat: string) => {
      setExpandedCats((prev) => ({ ...prev, [cat]: !prev[cat] }));
    };

    const togglePackEnabled = (packId: string) => {
      setEnabledPackIds((prev) => {
        const next = prev.includes(packId)
          ? prev.filter((id) => id !== packId)
          : [...prev, packId];
        writeEnabledPackIds(next);
        return next;
      });
    };

    // Core category map
    const coreByCategory = useMemo(() => {
      const map = new Map<string, DiagramShapeDefinition[]>();
      for (const c of CORE_CATEGORIES) map.set(c, []);
      for (const s of CORE_SHAPES) {
        map.get(s.category)?.push(s);
      }
      return map;
    }, []);

    // Enabled pack shapes grouped cleanly
    const enabledPackSections = useMemo(() => {
      return enabledPackIds
        .map((packId) => {
          const meta = manifest.find((m) => m.id === packId);
          const items = getPackShapeList(packId);
          return {
            packId,
            label: meta?.label ?? packId,
            count: meta?.count ?? items.length,
            items,
          };
        })
        .filter((sec) => sec.count > 0 || sec.items.length > 0);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabledPackIds, manifest, registryVersion]);

    // Instant multi-library search results (pre-loads matched packs lazily for crisp thumbnails)
    const searchHits = useMemo(() => {
      if (!searchQuery.trim()) return [];
      return searchAllShapes(searchQuery, { limit: 72, includeUnloadedPacks: true });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [searchQuery, registryVersion]);

    useEffect(() => {
      if (searchHits.length === 0) return;
      const packsToWarm = new Set<string>();
      for (const hit of searchHits.slice(0, 24)) {
        if (hit.packId !== 'core' && !isPackLoaded(hit.packId)) {
          packsToWarm.add(hit.packId);
        }
      }
      for (const pid of packsToWarm) {
        void loadShapePack(pid);
      }
    }, [searchHits]);

    const totalCatalogCount = useMemo(
      () =>
        CORE_SHAPES.length +
        manifest.reduce((acc, row) => acc + (row.count || 0), 0),
      [manifest],
    );

    return (
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Searchable Multi-Pack Shape Library */}
        <aside className="flex w-72 shrink-0 flex-col border-r border-line bg-paper-alt/85">
          {/* Search Input */}
          <div className="border-b border-line/70 p-2.5">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={`Search ${totalCatalogCount.toLocaleString()} shapes…`}
                className="w-full rounded-lg border border-line bg-card py-1.5 pl-8 pr-7 text-[12px] text-ink placeholder:text-muted focus:border-blue focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear shape search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted hover:text-ink"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {/* Scrollable Catalog Tree or Search Results */}
          <div className="min-h-0 flex-1 overflow-y-auto p-2.5 [scrollbar-width:thin]">
            {searchQuery.trim() ? (
              <div className="space-y-2">
                <p className="px-1 text-[10px] font-bold uppercase tracking-wider text-muted">
                  Search Results ({searchHits.length})
                </p>
                {searchHits.length === 0 ? (
                  <p className="px-2 py-6 text-center text-[11px] text-muted">
                    No matching shapes found. Try terms like database, aws, lambda, gate, uml, or router.
                  </p>
                ) : (
                  <div className="grid grid-cols-3 gap-1.5">
                    {searchHits.map((hit) => {
                      const resolved = getShapeDefinition(hit.id);
                      return (
                        <button
                          key={hit.id}
                          type="button"
                          draggable
                          onDragStart={(e) => handleDragStartShape(e, hit.id)}
                          onClick={() => void insertShapeAt(hit.id)}
                          title={`${hit.name} (${hit.category})`}
                          className="group flex flex-col items-center gap-1 rounded-lg border border-line bg-card p-1.5 text-center transition-colors hover:border-blue/60 hover:bg-blue-wash/35"
                        >
                          {resolved ? (
                            <ShapeThumbnail
                              shape={resolved}
                              className="size-8 text-ink"
                            />
                          ) : (
                            <div className="flex size-8 items-center justify-center rounded bg-paper-alt text-[9px] text-muted">
                              …
                            </div>
                          )}
                          <span className="line-clamp-2 w-full text-[10px] leading-tight text-ink">
                            {hit.name}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                {/* 8 Core Parametric Categories (Always Instant) */}
                {CORE_CATEGORIES.map((category) => {
                  const shapes = coreByCategory.get(category) ?? [];
                  const expanded = Boolean(expandedCats[category]);
                  return (
                    <div
                      key={category}
                      className="overflow-hidden rounded-lg border border-line/70 bg-card/70"
                    >
                      <button
                        type="button"
                        onClick={() => toggleCategory(category)}
                        className="flex w-full items-center justify-between gap-1.5 px-2.5 py-2 text-left text-[11px] font-semibold text-ink hover:bg-paper-alt/70"
                      >
                        <span className="truncate">{category}</span>
                        <span className="flex shrink-0 items-center gap-1 text-[10px] text-muted">
                          <span>{shapes.length}</span>
                          {expanded ? (
                            <ChevronDown className="size-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="size-3.5" aria-hidden="true" />
                          )}
                        </span>
                      </button>

                      {expanded && (
                        <div className="grid grid-cols-3 gap-1.5 border-t border-line/60 bg-paper/45 p-2">
                          {shapes.map((shape) => (
                            <button
                              key={shape.id}
                              type="button"
                              draggable
                              onDragStart={(e) => handleDragStartShape(e, shape.id)}
                              onClick={() => void insertShapeAt(shape.id)}
                              title={`Click or drag: ${shape.name}`}
                              className="flex flex-col items-center gap-1 rounded-lg border border-line/80 bg-card p-1.5 text-center transition-colors hover:border-blue/60 hover:bg-blue-wash/35"
                            >
                              <ShapeThumbnail
                                shape={shape}
                                className="size-8 text-blue-ink"
                              />
                              <span className="line-clamp-2 w-full text-[9.5px] leading-tight text-ink">
                                {shape.name.replace(/\s*\([^)]*\)$/, '')}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Enabled Lazy Offline Domain Packs */}
                {enabledPackSections.length > 0 && (
                  <div className="pt-2">
                    <p className="mb-1.5 px-1 text-[10px] font-bold uppercase tracking-wider text-muted">
                      Enabled Libraries
                    </p>
                    <div className="space-y-1.5">
                      {enabledPackSections.map((sec) => {
                        const expanded = Boolean(expandedCats[`pack:${sec.packId}`]);
                        const limit = packLimitByCat[sec.packId] ?? 60;
                        const visible = sec.items.slice(0, limit);
                        return (
                          <div
                            key={sec.packId}
                            className="overflow-hidden rounded-lg border border-line/70 bg-card/70"
                          >
                            <button
                              type="button"
                              onClick={() => toggleCategory(`pack:${sec.packId}`)}
                              className="flex w-full items-center justify-between gap-1.5 px-2.5 py-2 text-left text-[11px] font-semibold text-ink hover:bg-paper-alt/70"
                            >
                              <span className="truncate">{sec.label}</span>
                              <span className="flex shrink-0 items-center gap-1 text-[10px] text-muted">
                                <span>{sec.count}</span>
                                {expanded ? (
                                  <ChevronDown className="size-3.5" aria-hidden="true" />
                                ) : (
                                  <ChevronRight className="size-3.5" aria-hidden="true" />
                                )}
                              </span>
                            </button>

                            {expanded && (
                              <div className="border-t border-line/60 bg-paper/45 p-2">
                                {sec.items.length === 0 ? (
                                  <p className="py-3 text-center text-[11px] text-muted">
                                    Loading pack…
                                  </p>
                                ) : (
                                  <>
                                    <div className="grid grid-cols-3 gap-1.5">
                                      {visible.map((shape) => (
                                        <button
                                          key={shape.id}
                                          type="button"
                                          draggable
                                          onDragStart={(e) =>
                                            handleDragStartShape(e, shape.id)
                                          }
                                          onClick={() => void insertShapeAt(shape.id)}
                                          title={`${shape.name} · ${shape.subcategory || shape.category}`}
                                          className="flex flex-col items-center gap-1 rounded-lg border border-line/80 bg-card p-1.5 text-center transition-colors hover:border-blue/60 hover:bg-blue-wash/35"
                                        >
                                          <ShapeThumbnail
                                            shape={shape}
                                            className="size-8 text-ink"
                                          />
                                          <span className="line-clamp-2 w-full text-[9.5px] leading-tight text-ink">
                                            {shape.name}
                                          </span>
                                        </button>
                                      ))}
                                    </div>
                                    {sec.items.length > limit && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setPackLimitByCat((prev) => ({
                                            ...prev,
                                            [sec.packId]: limit + 90,
                                          }))
                                        }
                                        className="mt-2 w-full rounded-md border border-line bg-card py-1 text-[11px] font-semibold text-blue-ink hover:bg-blue-wash/40"
                                      >
                                        Show more ({visible.length} / {sec.items.length})
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Bottom "+ More Shape Packs" CTA */}
          <div className="border-t border-line/70 p-2.5">
            <button
              type="button"
              onClick={() => setPacksModalOpen(true)}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-blue/40 bg-blue-wash/60 px-3 py-2 text-[12px] font-semibold text-blue-ink transition-colors hover:bg-blue-wash"
            >
              <PackagePlus className="size-4 shrink-0" aria-hidden="true" />
              <span>+ More Shape Packs ({manifest.length || 8})</span>
            </button>
          </div>
        </aside>

        {/* Center Interactive Canvas + Top Tools Strip */}
        <div className="flex min-w-0 flex-1 flex-col bg-paper">
          {/* Compact Canvas Controls Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 bg-paper-alt/65 px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => applyLayout('TB')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors',
                  direction === 'TB'
                    ? 'border-blue bg-blue-wash/70 text-blue-ink'
                    : 'border-line bg-card text-muted hover:text-ink',
                )}
                title="Auto-arrange Top to Bottom"
              >
                <ArrowDownUp className="size-3" aria-hidden="true" />
                <span>Top-Down</span>
              </button>
              <button
                type="button"
                onClick={() => applyLayout('LR')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors',
                  direction === 'LR'
                    ? 'border-blue bg-blue-wash/70 text-blue-ink'
                    : 'border-line bg-card text-muted hover:text-ink',
                )}
                title="Auto-arrange Left to Right"
              >
                <ArrowLeftRight className="size-3" aria-hidden="true" />
                <span>Left-Right</span>
              </button>

              <div className="mx-1 h-4 w-px bg-line" aria-hidden="true" />

              <button
                type="button"
                disabled={historyCounts.undo === 0}
                onClick={handleUndo}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-card px-2 py-1 text-[11px] font-medium text-ink hover:border-blue/40 disabled:opacity-40"
              >
                <Undo2 className="size-3" aria-hidden="true" />
                <span>Undo</span>
              </button>
              <button
                type="button"
                disabled={historyCounts.redo === 0}
                onClick={handleRedo}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-card px-2 py-1 text-[11px] font-medium text-ink hover:border-blue/40 disabled:opacity-40"
              >
                <Redo2 className="size-3" aria-hidden="true" />
                <span>Redo</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void reactFlow.fitView({ padding: 0.2, duration: 250 })}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-card px-2 py-1 text-[11px] font-medium text-ink hover:border-blue/40"
              >
                <Maximize2 className="size-3" aria-hidden="true" />
                <span>Fit View</span>
              </button>
              <button
                type="button"
                onClick={() => setShowMiniMap((v) => !v)}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
                  showMiniMap
                    ? 'border-blue/40 bg-blue-wash/45 text-blue-ink'
                    : 'border-line bg-card text-muted hover:text-ink',
                )}
              >
                <MapIcon className="size-3" aria-hidden="true" />
                <span>MiniMap</span>
              </button>
              <button
                type="button"
                disabled={nodes.length === 0}
                onClick={handleClearCanvas}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-card px-2 py-1 text-[11px] font-medium text-coral hover:bg-coral-wash/35 disabled:opacity-40"
              >
                <Trash2 className="size-3" aria-hidden="true" />
                <span>Clear</span>
              </button>
            </div>
          </div>

          {/* Interactive Flow Surface */}
          <div
            ref={wrapperRef}
            onDragOver={handleCanvasDragOver}
            onDrop={handleCanvasDrop}
            className="relative min-h-0 flex-1"
          >
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={NODE_TYPES}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              forceColorMode={isDark ? 'dark' : 'light'}
              snapToGrid
              snapGrid={[16, 16]}
              deleteKeyCode={['Backspace', 'Delete']}
              fitView
              fitViewOptions={{ padding: 0.2 }}
            >
              <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
              <Controls showInteractive />
              {showMiniMap && (
                <MiniMap
                  pannable
                  zoomable
                  className="!rounded-lg !border !border-line !bg-card/90"
                />
              )}
            </ReactFlow>

            {nodes.length === 0 && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
                <div className="max-w-sm rounded-xl border border-dashed border-line bg-card/90 p-5 text-center shadow-xs backdrop-blur-xs">
                  <p className="text-body font-semibold text-ink">
                    Drag or click any shape to start
                  </p>
                  <p className="mt-1 text-caption text-muted">
                    Browse {CORE_SHAPES.length} core shapes &amp; 8 domain packs (11,000+ AWS, Azure, GCP, UML, ERD, Electronics &amp; UI symbols) on the left, or use{' '}
                    <span className="font-semibold text-ink">Generate with AI</span> above.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Contextual Properties Inspector */}
        {(selectedNode || selectedEdge) && (
          <aside className="w-64 shrink-0 overflow-y-auto border-l border-line bg-paper-alt/85 p-3.5 [scrollbar-width:thin]">
            {selectedNode && (
              <div className="space-y-3.5">
                <div className="flex items-center justify-between">
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                      Node Properties
                    </p>
                    {selectedShapeDef && (
                      <p className="truncate text-[10px] font-medium text-blue-ink">
                        {selectedShapeDef.name}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={duplicateSelectedNode}
                      title="Duplicate node"
                      className="rounded-md p-1 text-muted hover:bg-card hover:text-ink"
                    >
                      <CopyPlus className="size-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={deleteSelectedNode}
                      title="Delete node"
                      className="rounded-md p-1 text-coral hover:bg-coral-wash/40"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-ink">Label</span>
                  <input
                    type="text"
                    value={selectedNode.data.label}
                    onChange={(e) => updateSelectedNode({ label: e.target.value })}
                    className="w-full rounded-lg border border-line bg-card px-2.5 py-1.5 text-caption text-ink focus:border-blue focus:outline-none"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-ink">
                    {selectedShapeDef?.supportsCompartments
                      ? 'Members (separate with | )'
                      : 'Subtitle / Details'}
                  </span>
                  <textarea
                    rows={3}
                    value={selectedNode.data.subtitle}
                    onChange={(e) => updateSelectedNode({ subtitle: e.target.value })}
                    className="w-full resize-y rounded-lg border border-line bg-card px-2.5 py-1.5 text-caption text-ink focus:border-blue focus:outline-none"
                  />
                </label>

                <div className="space-y-1.5">
                  <span className="block text-[11px] font-semibold text-ink">Accent Color</span>
                  <div className="flex flex-wrap items-center gap-2">
                    {COLOR_OPTIONS.map((c) => {
                      const active = selectedNode.data.color === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => updateSelectedNode({ color: c.id })}
                          title={c.label}
                          aria-label={`Color ${c.label}`}
                          className={cn(
                            'size-6 rounded-full border-2 transition-transform',
                            c.swatch,
                            active
                              ? 'scale-110 border-ink ring-2 ring-blue/40'
                              : 'border-card hover:scale-105',
                          )}
                        />
                      );
                    })}
                  </div>
                </div>

                {sameCategoryAlternates.length > 1 && (
                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-semibold text-ink">
                      Variant in {selectedShapeDef?.category}
                    </span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {sameCategoryAlternates.slice(0, 12).map((alt) => {
                        const active = alt.id === selectedNode.data.shapeId;
                        return (
                          <button
                            key={alt.id}
                            type="button"
                            onClick={() => updateSelectedNode({ nextShapeDef: alt })}
                            title={alt.name}
                            className={cn(
                              'flex flex-col items-center gap-1 rounded-md border p-1.5 text-center transition-colors',
                              active
                                ? 'border-blue bg-blue-wash/70'
                                : 'border-line bg-card hover:border-blue/45',
                            )}
                          >
                            <ShapeThumbnail
                              shape={alt}
                              className="size-6 text-blue-ink"
                            />
                            <span className="line-clamp-1 w-full text-[9px] text-ink">
                              {alt.name.split(' ')[0]}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {selectedEdge && (
              <div className="space-y-3.5">
                <div className="flex items-center justify-between">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                    Connector Properties
                  </p>
                  <button
                    type="button"
                    onClick={deleteSelectedEdge}
                    title="Delete connector"
                    className="rounded-md p-1 text-coral hover:bg-coral-wash/40"
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                  </button>
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-ink">Edge Label</span>
                  <input
                    type="text"
                    value={typeof selectedEdge.label === 'string' ? selectedEdge.label : ''}
                    onChange={(e) => updateSelectedEdge({ label: e.target.value })}
                    placeholder="e.g. calls, implements, Yes"
                    className="w-full rounded-lg border border-line bg-card px-2.5 py-1.5 text-caption text-ink focus:border-blue focus:outline-none"
                  />
                </label>

                <div className="space-y-1.5">
                  <span className="block text-[11px] font-semibold text-ink">Routing</span>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { id: 'smoothstep', label: 'Step' },
                        { id: 'default', label: 'Curve' },
                        { id: 'straight', label: 'Line' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => updateSelectedEdge({ type: opt.id })}
                        className={cn(
                          'rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
                          (selectedEdge.type || 'smoothstep') === opt.id
                            ? 'border-blue bg-blue-wash/70 text-blue-ink'
                            : 'border-line bg-card text-muted hover:text-ink',
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11px] font-semibold text-ink">Dashed line</span>
                  <input
                    type="checkbox"
                    checked={Boolean(selectedEdge.style?.strokeDasharray)}
                    onChange={(e) =>
                      updateSelectedEdge({
                        styleKind: e.target.checked ? 'dashed' : 'solid',
                      })
                    }
                    className="size-4 accent-blue"
                  />
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-ink">
                    Animated flow
                  </span>
                  <input
                    type="checkbox"
                    checked={Boolean(selectedEdge.animated)}
                    onChange={(e) =>
                      updateSelectedEdge({ animated: e.target.checked })
                    }
                    className="size-4 accent-blue"
                  />
                </div>
              </div>
            )}
          </aside>
        )}

        {/* Offline Shape Packs Picker Modal */}
        {packsModalOpen && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-xs"
            onClick={() => setPacksModalOpen(false)}
            role="dialog"
            aria-modal="true"
            aria-label="Enable Offline Shape Packs"
          >
            <div
              className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-line bg-card shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-line bg-paper-alt px-5 py-3.5">
                <div className="flex items-center gap-2.5">
                  <span className="flex size-8 items-center justify-center rounded-lg bg-blue-wash text-blue-ink">
                    <Layers className="size-4" aria-hidden="true" />
                  </span>
                  <div>
                    <h3 className="text-body font-bold text-ink">
                      Offline Shape Libraries
                    </h3>
                    <p className="text-[11px] text-muted">
                      Toggle domain packs to show in your sidebar (all {totalCatalogCount.toLocaleString()} shapes are always searchable).
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPacksModalOpen(false)}
                  aria-label="Close Shape Packs modal"
                  className="rounded-lg p-1.5 text-muted hover:bg-card hover:text-ink"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              </div>

              <div className="grid gap-2.5 overflow-y-auto p-5 sm:grid-cols-2">
                {manifest.map((pack) => {
                  const enabled = enabledPackIds.includes(pack.id);
                  return (
                    <button
                      key={pack.id}
                      type="button"
                      onClick={() => togglePackEnabled(pack.id)}
                      className={cn(
                        'flex items-start justify-between gap-3 rounded-xl border p-3.5 text-left transition-colors',
                        enabled
                          ? 'border-blue bg-blue-wash/45'
                          : 'border-line bg-paper-alt/60 hover:border-blue/40',
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-caption font-bold text-ink">
                            {pack.label}
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[11px] text-muted">
                          {pack.description}
                        </p>
                        <p className="mt-1.5 text-[10px] font-semibold text-blue-ink">
                          {pack.count.toLocaleString()} vector shapes
                        </p>
                      </div>
                      <span
                        className={cn(
                          'flex size-6 shrink-0 items-center justify-center rounded-md border',
                          enabled
                            ? 'border-blue bg-blue text-white'
                            : 'border-line bg-card text-transparent',
                        )}
                      >
                        <Check className="size-3.5" aria-hidden="true" />
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  },
);

export const StructuredDiagramCanvas = forwardRef<
  StructuredDiagramHandle,
  StructuredDiagramCanvasProps
>(function StructuredDiagramCanvas(props, ref) {
  return (
    <ReactFlowProvider>
      <InnerCanvas {...props} ref={ref} />
    </ReactFlowProvider>
  );
});
