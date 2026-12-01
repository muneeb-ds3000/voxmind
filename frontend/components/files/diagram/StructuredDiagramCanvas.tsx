'use client';

import '@xyflow/react/dist/style.css';

import {
  addEdge,
  Background,
  BackgroundVariant,
  type Connection,
  Controls,
  getNodesBounds,
  getViewportForBounds,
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

import { DiagramEdge } from '@/components/files/diagram/DiagramEdge';
import { DiagramFormatPanel } from '@/components/files/diagram/DiagramFormatPanel';
import { DiagramNode } from '@/components/files/diagram/DiagramNode';
import { ShapeThumbnail } from '@/components/files/diagram/ShapeThumbnail';
import type {
  DiagramEdgeRouting,
  DiagramEdgeStyleProps,
  DiagramFlowState,
  DiagramNodeColor,
  DiagramNodeSpec,
  DiagramNodeStyleProps,
} from '@/lib/api/endpoints';
import {
  CORE_CATEGORIES,
  CORE_SHAPES,
  legacyShapeToCoreId,
} from '@/lib/diagram/coreShapes';
import {
  ensureShapeLoaded,
  filterShapesLocally,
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

const EDGE_TYPES = {
  diagram: DiagramEdge,
};

const TEXT_PROP_KEYS = [
  'fontFamily',
  'fontSize',
  'fontBold',
  'fontItalic',
  'fontUnderline',
  'textAlign',
  'verticalAlign',
  'labelPosition',
  'fontColor',
  'labelBgEnabled',
  'labelBgColor',
  'labelBorderColor',
  'textOpacity',
] as const;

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

    // Searchable Palette State: Strict `Shapes` (10 categories) vs `Icons` (8 libraries)
    const [paletteTab, setPaletteTab] = useState<'shapes' | 'icons'>('shapes');
    const [searchQuery, setSearchQuery] = useState('');
    const [manifest, setManifest] = useState<DiagramPackMeta[]>([]);
    const [enabledPackIds, setEnabledPackIds] = useState<string[]>(() =>
      readEnabledPackIds(),
    );
    const [packsModalOpen, setPacksModalOpen] = useState(false);
    const [expandedCats, setExpandedCats] = useState<Record<string, boolean>>({
      'Flowchart (ISO 5807)': true,
    });
    const [groupFilterByKey, setGroupFilterByKey] = useState<Record<string, string>>({});
    const [groupSubcatByKey, setGroupSubcatByKey] = useState<Record<string, string>>({});
    const [packLimitByCat, setPackLimitByCat] = useState<Record<string, number>>({});

    // Style/Text/Size Clipboards & Defaults (Draw.io style)
    const [copiedNodeStyle, setCopiedNodeStyle] = useState<{
      color: DiagramNodeColor;
      styleProps: DiagramNodeStyleProps;
    } | null>(null);
    const [copiedNodeTextStyle, setCopiedNodeTextStyle] =
      useState<Partial<DiagramNodeStyleProps> | null>(null);
    const [copiedNodeSize, setCopiedNodeSize] = useState<{
      width: number;
      height: number;
    } | null>(null);
    const defaultNodeStyleRef = useRef<{
      color: DiagramNodeColor;
      styleProps: DiagramNodeStyleProps;
    } | null>(null);

    const [copiedEdgeStyle, setCopiedEdgeStyle] = useState<{
      routing: DiagramEdgeRouting;
      animated: boolean;
      styleProps: DiagramEdgeStyleProps;
    } | null>(null);
    const [copiedEdgeTextStyle, setCopiedEdgeTextStyle] =
      useState<Partial<DiagramEdgeStyleProps> | null>(null);
    const defaultEdgeStyleRef = useRef<{
      routing: DiagramEdgeRouting;
      animated: boolean;
      styleProps: DiagramEdgeStyleProps;
    } | null>(null);

    // Undo / Redo snapshot stacks
    const pastRef = useRef<DiagramFlowState[]>([]);
    const futureRef = useRef<DiagramFlowState[]>([]);
    const [historyCounts, setHistoryCounts] = useState({ undo: 0, redo: 0 });

    const onRenameNodeRef = useRef<(nodeId: string, nextLabel: string) => void>(
      () => {},
    );
    const onRenameEdgeRef = useRef<(edgeId: string, nextLabel: string) => void>(
      () => {},
    );

    const attachNodeCallbacks = useCallback(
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

    const attachEdgeCallbacks = useCallback(
      (rfEdges: DiagramRFEdge[]): DiagramRFEdge[] =>
        rfEdges.map((e) => ({
          ...e,
          data: {
            ...(e.data ?? {}),
            onRenameEdge: (edgeId: string, label: string) =>
              onRenameEdgeRef.current(edgeId, label),
          },
        })),
      [],
    );

    const [nodes, setNodes, onNodesChangeBase] = useNodesState<DiagramRFNode>(
      attachNodeCallbacks(toReactFlowNodes(initialState.nodes)),
    );
    const [edges, setEdges, onEdgesChangeBase] = useEdgesState<DiagramRFEdge>(
      attachEdgeCallbacks(toReactFlowEdges(initialState.edges)),
    );

    // Hydrate manifest + compact search index (packs themselves lazy-load ONLY when expanded)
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
      onRenameEdgeRef.current = (edgeId: string, nextLabel: string) => {
        pushUndoSnapshot(nodes, edges, direction);
        setEdges((prev) =>
          prev.map((e) =>
            e.id === edgeId ? { ...e, label: nextLabel || undefined } : e,
          ),
        );
        onDirtyChange();
      };
    }, [direction, edges, nodes, onDirtyChange, pushUndoSnapshot, setEdges, setNodes]);

    const onNodesChange = useCallback(
      (changes: Parameters<typeof onNodesChangeBase>[0]) => {
        for (const c of changes.toArray()) {
          if (c.type === 'remove' && nodes.find((n) => n.id === c.id)?.data.locked) {
            changes.removeForNode(c.id);
          }
        }
        if (changes.toArray().some((c) => c.type !== 'select')) {
          onDirtyChange();
        }
        onNodesChangeBase(changes);
      },
      [nodes, onDirtyChange, onNodesChangeBase],
    );

    const onEdgesChange = useCallback(
      (changes: Parameters<typeof onEdgesChangeBase>[0]) => {
        for (const c of changes.toArray()) {
          if (c.type === 'remove') {
            const target = edges.find((e) => e.id === c.id);
            if ((target?.data as { locked?: boolean } | undefined)?.locked) {
              changes.removeForEdge(c.id);
            }
          }
        }
        if (changes.toArray().some((c) => c.type !== 'select')) {
          onDirtyChange();
        }
        onEdgesChangeBase(changes);
      },
      [edges, onDirtyChange, onEdgesChangeBase],
    );

    const onConnect = useCallback(
      (connection: Connection) => {
        if (!connection.source || !connection.target) return;
        pushUndoSnapshot(nodes, edges, direction);
        const def = defaultEdgeStyleRef.current;
        const sp: DiagramEdgeStyleProps = def?.styleProps
          ? { ...def.styleProps }
          : { markerEnd: 'arrowclosed' };
        const routing: DiagramEdgeRouting = def?.routing ?? 'smoothstep';
        const dashArray =
          sp.strokePattern === 'dotted'
            ? '2 4'
            : sp.strokePattern === 'dashed'
              ? '7 5'
              : undefined;
        setEdges((eds) =>
          attachEdgeCallbacks(
            addEdge(
              {
                ...connection,
                id: `e-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 4)}`,
                type: 'diagram',
                selectable: true,
                animated: Boolean(def?.animated),
                style: {
                  strokeWidth: sp.strokeWidth ?? 2,
                  strokeDasharray: dashArray,
                  ...(sp.strokeColor ? { stroke: sp.strokeColor } : {}),
                },
                data: {
                  routing,
                  edge_type: routing,
                  style: sp.strokePattern === 'dashed' ? 'dashed' : 'solid',
                  styleProps: sp,
                },
              },
              eds,
            ),
          ),
        );
        onDirtyChange();
      },
      [attachEdgeCallbacks, direction, edges, nodes, onDirtyChange, pushUndoSnapshot, setEdges],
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
        const defStyle = defaultNodeStyleRef.current;
        const defaultColor: DiagramNodeColor = defStyle?.color ?? 'slate';

        const nextSpec: DiagramNodeSpec = {
          id,
          label: def.name.replace(/\s*\([^)]*\)$/, ''),
          subtitle:
            def.defaultSubtitle ??
            (def.supportsCompartments ? '+field: Type | +method()' : ''),
          shape: def.legacyShape,
          shape_id: def.id,
          color: defaultColor,
          width: def.defaultWidth,
          height: def.defaultHeight,
          ...(def.isContainer ? { z_index: -5 } : {}),
          ...(defStyle?.styleProps ? { style_props: { ...defStyle.styleProps } } : {}),
          position: {
            x: Math.round(pos.x),
            y: Math.round(pos.y),
          },
        };
        const [newRf] = attachNodeCallbacks(toReactFlowNodes([nextSpec]));
        setNodes((prev) => [
          ...prev.map((n) => ({ ...n, selected: false })),
          { ...newRf, selected: true },
        ]);
        onDirtyChange();
      },
      [attachNodeCallbacks, direction, edges, nodes, onDirtyChange, pushUndoSnapshot, setNodes],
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
        setNodes(attachNodeCallbacks(toReactFlowNodes(laidOut)));
        onDirtyChange();
        window.requestAnimationFrame(() => {
          void reactFlow.fitView({ padding: 0.2, duration: 280 });
        });
      },
      [
        attachNodeCallbacks,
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
      setNodes(attachNodeCallbacks(toReactFlowNodes(prev.nodes)));
      setEdges(attachEdgeCallbacks(toReactFlowEdges(prev.edges)));
      setHistoryCounts({
        undo: pastRef.current.length,
        redo: futureRef.current.length,
      });
      onDirtyChange();
    }, [attachEdgeCallbacks, attachNodeCallbacks, direction, edges, nodes, onDirtyChange, setEdges, setNodes]);

    const handleRedo = useCallback(() => {
      const next = futureRef.current.pop();
      if (!next) return;
      pastRef.current.push({
        nodes: fromReactFlowNodes(nodes),
        edges: fromReactFlowEdges(edges),
        direction,
      });
      setDirection(next.direction);
      setNodes(attachNodeCallbacks(toReactFlowNodes(next.nodes)));
      setEdges(attachEdgeCallbacks(toReactFlowEdges(next.edges)));
      setHistoryCounts({
        undo: pastRef.current.length,
        redo: futureRef.current.length,
      });
      onDirtyChange();
    }, [attachEdgeCallbacks, attachNodeCallbacks, direction, edges, nodes, onDirtyChange, setEdges, setNodes]);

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
          setNodes(attachNodeCallbacks(toReactFlowNodes(positioned)));
          setEdges(attachEdgeCallbacks(toReactFlowEdges(next.edges)));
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
        attachEdgeCallbacks,
        attachNodeCallbacks,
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

    // -----------------------------------------------------------------------
    // Node Mutation Callbacks for Format Panel
    // -----------------------------------------------------------------------
    const updateSelectedNode = useCallback(
      (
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
      },
      [onDirtyChange, selectedNode, setNodes],
    );

    const updateSelectedNodeStyle = useCallback(
      (patch: Partial<DiagramNodeStyleProps>) => {
        if (!selectedNode) return;
        setNodes((prev) =>
          prev.map((n) =>
            n.id === selectedNode.id
              ? {
                  ...n,
                  data: {
                    ...n.data,
                    styleProps: { ...(n.data.styleProps ?? {}), ...patch },
                  },
                }
              : n,
          ),
        );
        onDirtyChange();
      },
      [onDirtyChange, selectedNode, setNodes],
    );

    const updateSelectedNodeRect = useCallback(
      (patch: { x?: number; y?: number; width?: number; height?: number }) => {
        if (!selectedNode) return;
        setNodes((prev) =>
          prev.map((n) => {
            if (n.id !== selectedNode.id) return n;
            const nextW = patch.width ?? n.measured?.width ?? n.width;
            const nextH = patch.height ?? n.measured?.height ?? n.height;
            return {
              ...n,
              ...(patch.width !== undefined || patch.height !== undefined
                ? {
                    width: nextW,
                    height: nextH,
                    style: { ...(n.style ?? {}), width: nextW, height: nextH },
                  }
                : {}),
              position: {
                x: patch.x ?? n.position.x,
                y: patch.y ?? n.position.y,
              },
            };
          }),
        );
        onDirtyChange();
      },
      [onDirtyChange, selectedNode, setNodes],
    );

    const zOrderSelectedNode = useCallback(
      (op: 'front' | 'back' | 'forward' | 'backward') => {
        if (!selectedNode) return;
        pushUndoSnapshot(nodes, edges, direction);
        const zs = nodes.map((n) => n.zIndex ?? 0);
        const maxZ = zs.length > 0 ? Math.max(...zs) : 0;
        const minZ = zs.length > 0 ? Math.min(...zs) : 0;
        const curZ = selectedNode.zIndex ?? 0;
        const nextZ =
          op === 'front'
            ? maxZ + 1
            : op === 'back'
              ? minZ - 1
              : op === 'forward'
                ? curZ + 1
                : curZ - 1;
        setNodes((prev) =>
          prev.map((n) => (n.id === selectedNode.id ? { ...n, zIndex: nextZ } : n)),
        );
        onDirtyChange();
      },
      [direction, edges, nodes, onDirtyChange, pushUndoSnapshot, selectedNode, setNodes],
    );

    const duplicateSelectedNode = useCallback(() => {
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
        draggable: true,
        data: { ...selectedNode.data, locked: false },
      };
      setNodes((prev) => [
        ...prev.map((n) => ({ ...n, selected: false })),
        ...attachNodeCallbacks([cloned]),
      ]);
      onDirtyChange();
    }, [attachNodeCallbacks, direction, edges, nodes, onDirtyChange, pushUndoSnapshot, selectedNode, setNodes]);

    const deleteSelectedNode = useCallback(() => {
      if (!selectedNode) return;
      if (selectedNode.data.locked) {
        toast.info('Unlock this shape in the Arrange tab before deleting.');
        return;
      }
      pushUndoSnapshot(nodes, edges, direction);
      const targetId = selectedNode.id;
      setNodes((prev) => prev.filter((n) => n.id !== targetId));
      setEdges((prev) =>
        prev.filter((e) => e.source !== targetId && e.target !== targetId),
      );
      onDirtyChange();
    }, [direction, edges, nodes, onDirtyChange, pushUndoSnapshot, selectedNode, setEdges, setNodes]);

    const toggleSelectedNodeLock = useCallback(() => {
      if (!selectedNode) return;
      const nextLocked = !selectedNode.data.locked;
      setNodes((prev) =>
        prev.map((n) =>
          n.id === selectedNode.id
            ? {
                ...n,
                draggable: !nextLocked,
                data: { ...n.data, locked: nextLocked },
              }
            : n,
        ),
      );
      onDirtyChange();
    }, [onDirtyChange, selectedNode, setNodes]);

    const snapSelectedNodeToGrid = useCallback(() => {
      if (!selectedNode) return;
      updateSelectedNodeRect({
        x: Math.round(selectedNode.position.x / 16) * 16,
        y: Math.round(selectedNode.position.y / 16) * 16,
      });
    }, [selectedNode, updateSelectedNodeRect]);

    // -----------------------------------------------------------------------
    // Edge Mutation Callbacks for Format Panel
    // -----------------------------------------------------------------------
    const updateSelectedEdge = useCallback(
      (patch: {
        label?: string;
        animated?: boolean;
        routing?: DiagramEdgeRouting;
      }) => {
        if (!selectedEdge) return;
        setEdges((prev) =>
          prev.map((e) => {
            if (e.id !== selectedEdge.id) return e;
            const prevData = (e.data ?? {}) as Record<string, unknown>;
            const nextRouting =
              patch.routing ?? (prevData.routing as DiagramEdgeRouting) ?? 'smoothstep';
            return {
              ...e,
              ...(patch.label !== undefined ? { label: patch.label || undefined } : {}),
              ...(patch.animated !== undefined ? { animated: patch.animated } : {}),
              type: 'diagram',
              data: {
                ...prevData,
                routing: nextRouting,
                edge_type: nextRouting,
              },
            };
          }),
        );
        onDirtyChange();
      },
      [onDirtyChange, selectedEdge, setEdges],
    );

    const updateSelectedEdgeStyle = useCallback(
      (patch: Partial<DiagramEdgeStyleProps>) => {
        if (!selectedEdge) return;
        setEdges((prev) =>
          prev.map((e) => {
            if (e.id !== selectedEdge.id) return e;
            const prevData = (e.data ?? {}) as Record<string, unknown>;
            const nextSp: DiagramEdgeStyleProps = {
              ...((prevData.styleProps as DiagramEdgeStyleProps) ?? {}),
              ...patch,
            };
            const dash =
              nextSp.strokePattern === 'dotted'
                ? '2 4'
                : nextSp.strokePattern === 'dashed'
                  ? '7 5'
                  : undefined;
            return {
              ...e,
              style: {
                ...(e.style ?? {}),
                strokeWidth: nextSp.strokeWidth ?? 2,
                strokeDasharray: dash,
                ...(nextSp.strokeColor ? { stroke: nextSp.strokeColor } : {}),
              },
              data: {
                ...prevData,
                style: nextSp.strokePattern === 'dashed' ? 'dashed' : 'solid',
                styleProps: nextSp,
              },
            };
          }),
        );
        onDirtyChange();
      },
      [onDirtyChange, selectedEdge, setEdges],
    );

    const reverseSelectedEdge = useCallback(() => {
      if (!selectedEdge) return;
      pushUndoSnapshot(nodes, edges, direction);
      setEdges((prev) =>
        prev.map((e) =>
          e.id === selectedEdge.id
            ? {
                ...e,
                source: e.target,
                target: e.source,
                sourceHandle: e.targetHandle ?? null,
                targetHandle: e.sourceHandle ?? null,
              }
            : e,
        ),
      );
      onDirtyChange();
    }, [direction, edges, nodes, onDirtyChange, pushUndoSnapshot, selectedEdge, setEdges]);

    const zOrderSelectedEdge = useCallback(
      (op: 'front' | 'back' | 'forward' | 'backward') => {
        if (!selectedEdge) return;
        const zs = edges.map((e) => e.zIndex ?? 0);
        const maxZ = zs.length > 0 ? Math.max(...zs) : 0;
        const minZ = zs.length > 0 ? Math.min(...zs) : 0;
        const curZ = selectedEdge.zIndex ?? 0;
        const nextZ =
          op === 'front'
            ? maxZ + 1
            : op === 'back'
              ? minZ - 1
              : op === 'forward'
                ? curZ + 1
                : curZ - 1;
        setEdges((prev) =>
          prev.map((e) => (e.id === selectedEdge.id ? { ...e, zIndex: nextZ } : e)),
        );
        onDirtyChange();
      },
      [edges, onDirtyChange, selectedEdge, setEdges],
    );

    const resetSelectedEdgeStyle = useCallback(() => {
      if (!selectedEdge) return;
      setEdges((prev) =>
        prev.map((e) =>
          e.id === selectedEdge.id
            ? {
                ...e,
                animated: false,
                style: { strokeWidth: 2 },
                data: {
                  ...(e.data ?? {}),
                  routing: 'smoothstep',
                  edge_type: 'smoothstep',
                  style: 'solid',
                  styleProps: { markerEnd: 'arrowclosed' },
                },
              }
            : e,
        ),
      );
      onDirtyChange();
    }, [onDirtyChange, selectedEdge, setEdges]);

    const toggleSelectedEdgeLock = useCallback(() => {
      if (!selectedEdge) return;
      setEdges((prev) =>
        prev.map((e) => {
          if (e.id !== selectedEdge.id) return e;
          const prevData = (e.data ?? {}) as Record<string, unknown>;
          return {
            ...e,
            data: { ...prevData, locked: !prevData.locked },
          };
        }),
      );
      onDirtyChange();
    }, [onDirtyChange, selectedEdge, setEdges]);

    const deleteSelectedEdge = useCallback(() => {
      if (!selectedEdge) return;
      const eData = (selectedEdge.data ?? {}) as { locked?: boolean };
      if (eData.locked) {
        toast.info('Unlock this connector in the Arrange tab before deleting.');
        return;
      }
      pushUndoSnapshot(nodes, edges, direction);
      setEdges((prev) => prev.filter((e) => e.id !== selectedEdge.id));
      onDirtyChange();
    }, [direction, edges, nodes, onDirtyChange, pushUndoSnapshot, selectedEdge, setEdges]);

    // -----------------------------------------------------------------------
    // Canvas Keyboard Shortcuts (Undo, Redo, Duplicate, Arrow Nudge)
    // -----------------------------------------------------------------------
    useEffect(() => {
      const onKeyDown = (e: KeyboardEvent) => {
        const el = e.target as HTMLElement | null;
        if (
          el &&
          (el.tagName === 'INPUT' ||
            el.tagName === 'TEXTAREA' ||
            el.tagName === 'SELECT' ||
            el.isContentEditable)
        ) {
          return;
        }
        const mod = e.ctrlKey || e.metaKey;
        if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
          e.preventDefault();
          handleUndo();
          return;
        }
        if (
          (mod && e.key.toLowerCase() === 'y') ||
          (mod && e.shiftKey && e.key.toLowerCase() === 'z')
        ) {
          e.preventDefault();
          handleRedo();
          return;
        }
        if (mod && e.key.toLowerCase() === 'd' && selectedNode) {
          e.preventDefault();
          duplicateSelectedNode();
          return;
        }
        if (
          selectedNode &&
          !selectedNode.data.locked &&
          ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)
        ) {
          e.preventDefault();
          const step = e.shiftKey ? 2 : 16;
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
          updateSelectedNodeRect({
            x: selectedNode.position.x + dx,
            y: selectedNode.position.y + dy,
          });
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [duplicateSelectedNode, handleRedo, handleUndo, selectedNode, updateSelectedNodeRect]);

    const handleClearCanvas = () => {
      if (nodes.length === 0) return;
      pushUndoSnapshot(nodes, edges, direction);
      setNodes([]);
      setEdges([]);
      onDirtyChange();
    };

    const toggleCategory = (key: string, packId?: string) => {
      const nextExpanded = !expandedCats[key];
      setExpandedCats((prev) => ({ ...prev, [key]: nextExpanded }));
      if (nextExpanded && packId && !isPackLoaded(packId)) {
        void loadShapePack(packId);
      }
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

    // 10 Authoritative Shape Categories with subcategory lists
    const coreByCategory = useMemo(() => {
      const map = new Map<
        string,
        { items: DiagramShapeDefinition[]; subcats: Array<[string, number]> }
      >();
      for (const c of CORE_CATEGORIES) {
        map.set(c, { items: [], subcats: [] });
      }
      for (const s of CORE_SHAPES) {
        map.get(s.category)?.items.push(s);
      }
      for (const entry of map.values()) {
        const subMap = new Map<string, number>();
        for (const s of entry.items) {
          const sub = s.subcategory || s.category;
          subMap.set(sub, (subMap.get(sub) ?? 0) + 1);
        }
        entry.subcats = [...subMap.entries()];
      }
      return map;
    }, []);

    // All 8 Official Icon & Stencil Libraries
    const enabledPackSections = useMemo(() => {
      return enabledPackIds
        .map((packId) => {
          const meta = manifest.find((m) => m.id === packId);
          const items = getPackShapeList(packId);
          const subcatMap = new Map<string, number>();
          for (const s of items) {
            const sub = s.subcategory || s.category;
            subcatMap.set(sub, (subcatMap.get(sub) ?? 0) + 1);
          }
          const subcats = [...subcatMap.entries()].sort((a, b) => b[1] - a[1]);
          return {
            packId,
            label: meta?.label ?? packId,
            count: meta?.count ?? items.length,
            items,
            subcats,
          };
        })
        .filter((sec) => sec.count > 0 || sec.items.length > 0);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabledPackIds, manifest, registryVersion]);

    // Tab-scoped Search Hits (`Shapes` vs `Icons`)
    const searchHits = useMemo(() => {
      if (!searchQuery.trim()) return [];
      return searchAllShapes(searchQuery, {
        limit: 72,
        kind: paletteTab === 'shapes' ? 'shape' : 'icon',
        includeUnloadedPacks: true,
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [paletteTab, searchQuery, registryVersion]);

    const otherTabHitCount = useMemo(() => {
      if (!searchQuery.trim()) return 0;
      return searchAllShapes(searchQuery, {
        limit: 20,
        kind: paletteTab === 'shapes' ? 'icon' : 'shape',
        includeUnloadedPacks: true,
      }).length;
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [paletteTab, searchQuery, registryVersion]);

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

    const totalIconsCount = useMemo(
      () => manifest.reduce((acc, row) => acc + (row.count || 0), 0),
      [manifest],
    );

    const renderGroupFilterInput = (groupKey: string, label: string) => {
      const val = groupFilterByKey[groupKey] ?? '';
      return (
        <div className="relative mb-2">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            type="text"
            value={val}
            onChange={(e) =>
              setGroupFilterByKey((prev) => ({ ...prev, [groupKey]: e.target.value }))
            }
            placeholder={`Filter in ${label}…`}
            className="w-full rounded-md border border-line bg-card py-1 pl-6 pr-6 text-[10.5px] text-ink placeholder:text-muted focus:border-blue focus:outline-none"
          />
          {val && (
            <button
              type="button"
              onClick={() =>
                setGroupFilterByKey((prev) => ({ ...prev, [groupKey]: '' }))
              }
              aria-label={`Clear filter for ${label}`}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted hover:text-ink"
            >
              <X className="size-2.5" aria-hidden="true" />
            </button>
          )}
        </div>
      );
    };

    return (
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Palette: Strict Separation of Diagram `Shapes` (10 Categories) vs `Icons` (8 Libraries) */}
        <aside className="flex w-72 shrink-0 flex-col border-r border-line bg-paper-alt/85">
          {/* Shapes / Icons Segmented Switcher */}
          <div className="border-b border-line/70 p-2.5 pb-2">
            <div
              role="tablist"
              aria-label="Palette mode"
              className="mb-2 grid grid-cols-2 gap-1 rounded-lg border border-line bg-paper p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={paletteTab === 'shapes'}
                onClick={() => setPaletteTab('shapes')}
                className={cn(
                  'rounded-md px-2 py-1 text-[11px] font-semibold transition-colors',
                  paletteTab === 'shapes'
                    ? 'bg-card text-blue-ink shadow-xs'
                    : 'text-muted hover:text-ink',
                )}
              >
                Shapes ({CORE_CATEGORIES.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={paletteTab === 'icons'}
                onClick={() => setPaletteTab('icons')}
                className={cn(
                  'rounded-md px-2 py-1 text-[11px] font-semibold transition-colors',
                  paletteTab === 'icons'
                    ? 'bg-card text-blue-ink shadow-xs'
                    : 'text-muted hover:text-ink',
                )}
              >
                Icons ({manifest.length || 8})
              </button>
            </div>

            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  paletteTab === 'shapes'
                    ? `Search ${CORE_SHAPES.length} diagram shapes…`
                    : `Search ${totalIconsCount.toLocaleString()} icons…`
                }
                className="w-full rounded-lg border border-line bg-card py-1.5 pl-8 pr-7 text-[12px] text-ink placeholder:text-muted focus:border-blue focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted hover:text-ink"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {/* Scrollable Catalog Tree or Tab-Scoped Search Results */}
          <div className="min-h-0 flex-1 overflow-y-auto p-2.5 [scrollbar-width:thin]">
            {searchQuery.trim() ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 px-1">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-muted">
                    {paletteTab === 'shapes' ? 'Shape' : 'Icon'} Matches ({searchHits.length})
                  </p>
                  {otherTabHitCount > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setPaletteTab(paletteTab === 'shapes' ? 'icons' : 'shapes')
                      }
                      className="text-[10px] font-semibold text-blue-ink hover:underline"
                    >
                      {otherTabHitCount}+ in {paletteTab === 'shapes' ? 'Icons' : 'Shapes'} →
                    </button>
                  )}
                </div>
                {searchHits.length === 0 ? (
                  <p className="px-2 py-6 text-center text-[11px] text-muted">
                    No matching {paletteTab === 'shapes' ? 'diagram shapes' : 'icons'} found.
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
            ) : paletteTab === 'shapes' ? (
              <div className="space-y-1.5">
                {CORE_CATEGORIES.map((category) => {
                  const group = coreByCategory.get(category);
                  const allInCat = group?.items ?? [];
                  const subcats = group?.subcats ?? [];
                  const expanded = Boolean(expandedCats[category]);
                  const q = groupFilterByKey[category] ?? '';
                  const activeSub = groupSubcatByKey[category] ?? 'ALL';
                  const filtered = filterShapesLocally(allInCat, q, activeSub);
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
                          <span>{allInCat.length}</span>
                          {expanded ? (
                            <ChevronDown className="size-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="size-3.5" aria-hidden="true" />
                          )}
                        </span>
                      </button>

                      {expanded && (
                        <div className="border-t border-line/60 bg-paper/45 p-2">
                          {renderGroupFilterInput(category, category)}

                          {subcats.length > 1 && (
                            <div className="mb-2 flex gap-1 overflow-x-auto pb-1 [scrollbar-width:thin]">
                              <button
                                type="button"
                                onClick={() =>
                                  setGroupSubcatByKey((prev) => ({
                                    ...prev,
                                    [category]: 'ALL',
                                  }))
                                }
                                className={cn(
                                  'shrink-0 rounded-full border px-2 py-0.5 text-[9.5px] font-medium',
                                  activeSub === 'ALL'
                                    ? 'border-blue bg-blue-wash/70 text-blue-ink'
                                    : 'border-line bg-card text-muted hover:text-ink',
                                )}
                              >
                                All ({allInCat.length})
                              </button>
                              {subcats.map(([sub, cnt]) => (
                                <button
                                  key={sub}
                                  type="button"
                                  onClick={() =>
                                    setGroupSubcatByKey((prev) => ({
                                      ...prev,
                                      [category]: sub,
                                    }))
                                  }
                                  className={cn(
                                    'shrink-0 rounded-full border px-2 py-0.5 text-[9.5px] font-medium',
                                    activeSub === sub
                                      ? 'border-blue bg-blue-wash/70 text-blue-ink'
                                      : 'border-line bg-card text-muted hover:text-ink',
                                  )}
                                >
                                  {sub} ({cnt})
                                </button>
                              ))}
                            </div>
                          )}

                          {filtered.length === 0 ? (
                            <p className="py-3 text-center text-[10.5px] text-muted">
                              No matches in {category}.
                            </p>
                          ) : (
                            <div className="grid grid-cols-3 gap-1.5">
                              {filtered.map((shape) => (
                                <button
                                  key={shape.id}
                                  type="button"
                                  draggable
                                  onDragStart={(e) => handleDragStartShape(e, shape.id)}
                                  onClick={() => void insertShapeAt(shape.id)}
                                  title={`Click or drag: ${shape.name} (${shape.subcategory})`}
                                  className="flex flex-col items-center gap-1 rounded-lg border border-line/80 bg-card p-1.5 text-center transition-colors hover:border-blue/60 hover:bg-blue-wash/35"
                                >
                                  <ShapeThumbnail
                                    shape={shape}
                                    className="size-8 text-slate-500 dark:text-slate-300"
                                  />
                                  <span className="line-clamp-2 w-full text-[9.5px] leading-tight text-ink">
                                    {shape.name.replace(/\s*\([^)]*\)$/, '')}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-1.5">
                {enabledPackSections.map((sec) => {
                  const groupKey = `pack:${sec.packId}`;
                  const expanded = Boolean(expandedCats[groupKey]);
                  const q = groupFilterByKey[groupKey] ?? '';
                  const activeSub = groupSubcatByKey[groupKey] ?? 'ALL';
                  const filtered = filterShapesLocally(sec.items, q, activeSub);
                  const limit = packLimitByCat[sec.packId] ?? 60;
                  const visible = filtered.slice(0, limit);

                  return (
                    <div
                      key={sec.packId}
                      className="overflow-hidden rounded-lg border border-line/70 bg-card/70"
                    >
                      <button
                        type="button"
                        onClick={() => toggleCategory(groupKey, sec.packId)}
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
                              Loading icon library…
                            </p>
                          ) : (
                            <>
                              {renderGroupFilterInput(groupKey, sec.label)}

                              {sec.subcats.length > 1 && (
                                <div className="mb-2 flex gap-1 overflow-x-auto pb-1 [scrollbar-width:thin]">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setGroupSubcatByKey((prev) => ({
                                        ...prev,
                                        [groupKey]: 'ALL',
                                      }))
                                    }
                                    className={cn(
                                      'shrink-0 rounded-full border px-2 py-0.5 text-[9.5px] font-medium',
                                      activeSub === 'ALL'
                                        ? 'border-blue bg-blue-wash/70 text-blue-ink'
                                        : 'border-line bg-card text-muted hover:text-ink',
                                    )}
                                  >
                                    All ({sec.items.length})
                                  </button>
                                  {sec.subcats.slice(0, 18).map(([sub, cnt]) => (
                                    <button
                                      key={sub}
                                      type="button"
                                      onClick={() =>
                                        setGroupSubcatByKey((prev) => ({
                                          ...prev,
                                          [groupKey]: sub,
                                        }))
                                      }
                                      className={cn(
                                        'shrink-0 rounded-full border px-2 py-0.5 text-[9.5px] font-medium',
                                        activeSub === sub
                                          ? 'border-blue bg-blue-wash/70 text-blue-ink'
                                          : 'border-line bg-card text-muted hover:text-ink',
                                      )}
                                    >
                                      {sub} ({cnt})
                                    </button>
                                  ))}
                                </div>
                              )}

                              {filtered.length === 0 ? (
                                <p className="py-3 text-center text-[10.5px] text-muted">
                                  No matching icons in this library.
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
                                  {filtered.length > limit && (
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
                                      Show more ({visible.length} / {filtered.length})
                                    </button>
                                  )}
                                </>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Bottom Manage Icon Libraries CTA (only shown in Icons mode or cleanly accessible) */}
          <div className="border-t border-line/70 p-2.5">
            {paletteTab === 'icons' ? (
              <button
                type="button"
                onClick={() => setPacksModalOpen(true)}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-blue/40 bg-blue-wash/60 px-3 py-2 text-[12px] font-semibold text-blue-ink transition-colors hover:bg-blue-wash"
              >
                <PackagePlus className="size-4 shrink-0" aria-hidden="true" />
                <span>Manage Icon Packs ({enabledPackIds.length}/{manifest.length || 8})</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setPaletteTab('icons')}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-line bg-card px-3 py-2 text-[11.5px] font-semibold text-ink transition-colors hover:border-blue/50 hover:text-blue-ink"
              >
                <Layers className="size-3.5 shrink-0 text-blue-ink" aria-hidden="true" />
                <span>Browse {totalIconsCount.toLocaleString()} Vendor Icons →</span>
              </button>
            )}
          </div>
        </aside>

        {/* Center Interactive Canvas + Top Tools Strip */}
        <div className="flex min-w-0 flex-1 flex-col bg-paper">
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
                title="Undo (Ctrl+Z)"
                className="inline-flex items-center gap-1 rounded-md border border-line bg-card px-2 py-1 text-[11px] font-medium text-ink hover:border-blue/40 disabled:opacity-40"
              >
                <Undo2 className="size-3" aria-hidden="true" />
                <span>Undo</span>
              </button>
              <button
                type="button"
                disabled={historyCounts.redo === 0}
                onClick={handleRedo}
                title="Redo (Ctrl+Y)"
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
              edgeTypes={EDGE_TYPES}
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
                    Browse 10 authoritative diagram Shape groups (Flowchart, ERD, BPMN, C4, DFD, UML 2.5, Network, Wireframes, ArchiMate/SysML/EIP) or switch to the{' '}
                    <span className="font-semibold text-ink">Icons</span> tab, or use{' '}
                    <span className="font-semibold text-ink">Generate with AI</span> above.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right 3-Tab Draw.io Format Panel (Style / Text / Arrange) */}
        <DiagramFormatPanel
          selectedNode={selectedNode}
          selectedEdge={selectedEdge}
          selectedShapeDef={selectedShapeDef}
          sameCategoryAlternates={sameCategoryAlternates}
          hasCopiedNodeStyle={Boolean(copiedNodeStyle)}
          hasCopiedNodeText={Boolean(copiedNodeTextStyle)}
          hasCopiedNodeSize={Boolean(copiedNodeSize)}
          hasCopiedEdgeStyle={Boolean(copiedEdgeStyle)}
          hasCopiedEdgeText={Boolean(copiedEdgeTextStyle)}
          onUpdateNode={updateSelectedNode}
          onUpdateNodeStyle={updateSelectedNodeStyle}
          onUpdateNodeRect={updateSelectedNodeRect}
          onZOrderNode={zOrderSelectedNode}
          onDuplicateNode={duplicateSelectedNode}
          onDeleteNode={deleteSelectedNode}
          onToggleNodeLock={toggleSelectedNodeLock}
          onSnapNodeToGrid={snapSelectedNodeToGrid}
          onCopyNodeStyle={() => {
            if (!selectedNode) return;
            setCopiedNodeStyle({
              color: selectedNode.data.color,
              styleProps: { ...(selectedNode.data.styleProps ?? {}) },
            });
            toast.success('Copied shape style.');
          }}
          onPasteNodeStyle={() => {
            if (!selectedNode || !copiedNodeStyle) return;
            updateSelectedNode({ color: copiedNodeStyle.color });
            updateSelectedNodeStyle(copiedNodeStyle.styleProps);
          }}
          onSetDefaultNodeStyle={() => {
            if (!selectedNode) return;
            defaultNodeStyleRef.current = {
              color: selectedNode.data.color,
              styleProps: { ...(selectedNode.data.styleProps ?? {}) },
            };
            toast.success('Set as default style for new shapes.');
          }}
          onCopyNodeTextStyle={() => {
            if (!selectedNode) return;
            const sp = selectedNode.data.styleProps ?? {};
            const subset: Partial<DiagramNodeStyleProps> = {};
            for (const key of TEXT_PROP_KEYS) {
              if (key in sp) {
                (subset as Record<string, unknown>)[key] = (sp as Record<string, unknown>)[key];
              }
            }
            setCopiedNodeTextStyle(subset);
            toast.success('Copied text formatting.');
          }}
          onPasteNodeTextStyle={() => {
            if (!selectedNode || !copiedNodeTextStyle) return;
            updateSelectedNodeStyle(copiedNodeTextStyle);
          }}
          onClearNodeTextFormatting={() => {
            if (!selectedNode) return;
            updateSelectedNodeStyle({
              fontFamily: 'sans',
              fontSize: undefined,
              fontBold: undefined,
              fontItalic: undefined,
              fontUnderline: undefined,
              textAlign: 'center',
              verticalAlign: 'middle',
              labelPosition: 'auto',
              fontColor: undefined,
              labelBgEnabled: false,
              textOpacity: 100,
            });
          }}
          onCopyNodeSize={() => {
            if (!selectedNode) return;
            setCopiedNodeSize({
              width: Math.round(selectedNode.measured?.width ?? selectedNode.width ?? 160),
              height: Math.round(selectedNode.measured?.height ?? selectedNode.height ?? 80),
            });
            toast.success('Copied shape size.');
          }}
          onPasteNodeSize={() => {
            if (!selectedNode || !copiedNodeSize) return;
            updateSelectedNodeRect(copiedNodeSize);
          }}
          onUpdateEdge={updateSelectedEdge}
          onUpdateEdgeStyle={updateSelectedEdgeStyle}
          onReverseEdge={reverseSelectedEdge}
          onZOrderEdge={zOrderSelectedEdge}
          onResetEdgeStyle={resetSelectedEdgeStyle}
          onToggleEdgeLock={toggleSelectedEdgeLock}
          onDeleteEdge={deleteSelectedEdge}
          onCopyEdgeStyle={() => {
            if (!selectedEdge) return;
            const eData = (selectedEdge.data ?? {}) as {
              routing?: DiagramEdgeRouting;
              styleProps?: DiagramEdgeStyleProps;
            };
            setCopiedEdgeStyle({
              routing: eData.routing ?? 'smoothstep',
              animated: Boolean(selectedEdge.animated),
              styleProps: { ...(eData.styleProps ?? {}) },
            });
            toast.success('Copied connector style.');
          }}
          onPasteEdgeStyle={() => {
            if (!selectedEdge || !copiedEdgeStyle) return;
            updateSelectedEdge({
              routing: copiedEdgeStyle.routing,
              animated: copiedEdgeStyle.animated,
            });
            updateSelectedEdgeStyle(copiedEdgeStyle.styleProps);
          }}
          onSetDefaultEdgeStyle={() => {
            if (!selectedEdge) return;
            const eData = (selectedEdge.data ?? {}) as {
              routing?: DiagramEdgeRouting;
              styleProps?: DiagramEdgeStyleProps;
            };
            defaultEdgeStyleRef.current = {
              routing: eData.routing ?? 'smoothstep',
              animated: Boolean(selectedEdge.animated),
              styleProps: { ...(eData.styleProps ?? {}) },
            };
            toast.success('Set as default for new connectors.');
          }}
          onCopyEdgeTextStyle={() => {
            if (!selectedEdge) return;
            const eData = (selectedEdge.data ?? {}) as {
              styleProps?: DiagramEdgeStyleProps;
            };
            const sp = eData.styleProps ?? {};
            const subset: Partial<DiagramEdgeStyleProps> = {};
            for (const key of TEXT_PROP_KEYS) {
              if (key in sp) {
                (subset as Record<string, unknown>)[key] = (sp as Record<string, unknown>)[key];
              }
            }
            setCopiedEdgeTextStyle(subset);
            toast.success('Copied edge text formatting.');
          }}
          onPasteEdgeTextStyle={() => {
            if (!selectedEdge || !copiedEdgeTextStyle) return;
            updateSelectedEdgeStyle(copiedEdgeTextStyle);
          }}
          onClearEdgeTextFormatting={() => {
            if (!selectedEdge) return;
            updateSelectedEdgeStyle({
              fontFamily: 'sans',
              fontSize: undefined,
              fontBold: undefined,
              fontItalic: undefined,
              fontUnderline: undefined,
              fontColor: undefined,
              labelBgEnabled: true,
              labelBgColor: undefined,
              labelBorderColor: undefined,
              textOpacity: 100,
            });
          }}
        />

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
                      Offline Icon Libraries
                    </h3>
                    <p className="text-[11px] text-muted">
                      Toggle which icon &amp; stencil libraries appear in your Icons tab (all {totalIconsCount.toLocaleString()} icons stay searchable and load on expand).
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
