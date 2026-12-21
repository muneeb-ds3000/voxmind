'use client';

import '@xyflow/react/dist/style.css';

import {
  addEdge,
  type Connection,
  ConnectionMode,
  Controls,
  getNodesBounds,
  getViewportForBounds,
  MiniMap,
  type NodeTypes,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  reconnectEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useViewport,
} from '@xyflow/react';
import { toSvg } from 'html-to-image';
import {
  ArrowDownUp,
  ArrowLeftRight,
  BoxSelect,
  Check,
  ChevronDown,
  ChevronRight,
  Eraser,
  Hand,
  ImagePlus,
  Layers,
  Map as MapIcon,
  Maximize2,
  MousePointer,
  PackagePlus,
  Palette,
  PenTool,
  Redo2,
  Repeat,
  Search,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  type ChangeEvent,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';

import { CartesianGridBackground } from '@/components/files/diagram/CartesianGridBackground';
import {
  DiagramContextMenu,
  type DiagramContextMenuState,
} from '@/components/files/diagram/DiagramContextMenu';
import { DiagramEdge } from '@/components/files/diagram/DiagramEdge';
import { DiagramFormatPanel } from '@/components/files/diagram/DiagramFormatPanel';
import { DiagramNode } from '@/components/files/diagram/DiagramNode';
import {
  ERASER_CIRCLE_CURSOR,
  InkToShapeModal,
  type InkInsertCustomPayload,
  PEN_CIRCLE_CURSOR,
} from '@/components/files/diagram/InkToShapeModal';
import { ParametricShapeSvg } from '@/components/files/diagram/ParametricShapeSvg';
import { ShapeThumbnail } from '@/components/files/diagram/ShapeThumbnail';
import type {
  DiagramCanvasBackground,
  DiagramEdgeRouting,
  DiagramEdgeStyleProps,
  DiagramFlowState,
  DiagramLineBendMode,
  DiagramNodeColor,
  DiagramNodeSpec,
  DiagramNodeStyleProps,
} from '@/lib/api/endpoints';
import {
  MAX_CANVAS_ZOOM,
  MIN_CANVAS_ZOOM,
  ZOOM_PRESETS,
} from '@/lib/diagram/cartesianGrid';
import {
  CANVAS_BG_PRESETS,
  CANVAS_DARK_TOKEN_OVERRIDES,
  CANVAS_LIGHT_TOKEN_OVERRIDES,
  collectComputedThemeVars,
  DEFAULT_CANVAS_BACKGROUND,
  exportNodeFilter,
  extractSvgFromDataUrl,
  injectExportBackground,
  inlineElementSvgCssVars,
  resolveEffectiveCanvasSurface,
  resolveSvgCssVars,
  svgMarkupToDataUrl,
  svgMarkupToPngBlob,
  svgMarkupToPngDataUrl,
} from '@/lib/diagram/diagramExport';
import {
  CORE_CATEGORIES,
  CORE_SHAPES,
  legacyShapeToCoreId,
} from '@/lib/diagram/coreShapes';
import {
  customShapeToDefinition,
  deleteCustomShape,
  getCustomShape,
  saveCustomShape,
  useCustomShapes,
} from '@/lib/diagram/customShapesStore';
import {
  type InkPoint,
  pointsToSmoothSvgPath,
} from '@/lib/diagram/inkRecognizer';
import { syncBoundInteractiveLines } from '@/lib/diagram/lineBindings';
import {
  collapseWaypointsForMode,
  defaultLineGeometryForShape,
  insertWaypointOnNearestSegment,
  isInteractiveLineShape,
  normalizeLineBounds,
  normalizeMultiPointLineBounds,
  resolveLineGeometry,
} from '@/lib/diagram/lineGeometry';
import { strokeDashArrayFor } from '@/lib/diagram/strokePatterns';
import { sanitizeSvgMarkup } from '@/lib/diagram/svgSanitize';
import { defaultInitialLabelForShape } from '@/lib/diagram/shapeDefaults';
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
  assignOptimalEdgeHandles,
  fromReactFlowEdges,
  fromReactFlowNodes,
  layoutFlowGraph,
  sortNodesParentsFirst,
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

export type CanvasToolMode =
  | 'hand'
  | 'select'
  | 'place'
  | 'draw'
  | 'text'
  | 'frame'
  | 'eraser';

interface StructuredDiagramCanvasProps {
  fileId?: number | null;
  canGenerate: boolean;
  initialState: DiagramFlowState;
  isDark: boolean;
  onDirtyChange: () => void;
}

function getAbsoluteNodeRect(
  node: DiagramRFNode,
  allById: Map<string, DiagramRFNode>,
): { x: number; y: number; width: number; height: number } {
  let x = node.position.x;
  let y = node.position.y;
  let pid = node.parentId;
  let hops = 0;
  while (pid && hops < 6) {
    const parent = allById.get(pid);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    pid = parent.parentId;
    hops++;
  }
  const width = node.measured?.width ?? node.width ?? 140;
  const height = node.measured?.height ?? node.height ?? 80;
  return { x, y, width, height };
}

function detachDeletedParentFrames(
  remaining: DiagramRFNode[],
  removedIds: Set<string>,
  prevAllById: Map<string, DiagramRFNode>,
): DiagramRFNode[] {
  if (removedIds.size === 0) return remaining;
  return sortNodesParentsFirst(
    remaining.map((n) => {
      if (!n.parentId || !removedIds.has(n.parentId)) return n;
      const abs = getAbsoluteNodeRect(n, prevAllById);
      const next = { ...n, position: { x: Math.round(abs.x), y: Math.round(abs.y) } };
      delete next.parentId;
      return next;
    }),
  );
}

async function readImageFileAsDataUrl(
  file: File,
): Promise<{ dataUrl: string; width: number; height: number }> {
  if (file.type === 'image/svg+xml') {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read SVG file'));
      reader.readAsDataURL(file);
    });
    return { dataUrl, width: 240, height: 170 };
  }

  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not decode image'));
    el.src = rawUrl;
  });

  const maxSide = 1000;
  const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
  const w = Math.max(48, Math.round((img.width || 240) * scale));
  const h = Math.max(48, Math.round((img.height || 180) * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { dataUrl: rawUrl, width: w, height: h };
  ctx.drawImage(img, 0, 0, w, h);
  const mime = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  const outUrl = canvas.toDataURL(mime, 0.88);
  const dispScale = Math.min(1, 320 / Math.max(w, h));
  return {
    dataUrl: outUrl,
    width: Math.max(72, Math.round(w * dispScale)),
    height: Math.max(54, Math.round(h * dispScale)),
  };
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
  function InnerCanvas({ fileId, canGenerate, initialState, isDark, onDirtyChange }, ref) {
    const registryVersion = useShapeRegistryVersion();
    const customShapes = useCustomShapes();
    const reactFlow = useReactFlow<DiagramRFNode, DiagramRFEdge>();
    const { zoom: currentZoom } = useViewport();
    const wrapperRef = useRef<HTMLDivElement>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);

    const [direction, setDirection] = useState<'TB' | 'LR'>(
      initialState.direction ?? 'TB',
    );
    const [showMiniMap, setShowMiniMap] = useState(true);
    const [canvasBg, setCanvasBg] = useState<DiagramCanvasBackground>(
      () => initialState.background ?? DEFAULT_CANVAS_BACKGROUND,
    );
    const [bgMenuOpen, setBgMenuOpen] = useState(false);
    const bgMenuRef = useRef<HTMLDivElement>(null);

    const effectiveBg = useMemo(
      () => resolveEffectiveCanvasSurface(canvasBg, isDark),
      [canvasBg, isDark],
    );

    const updateCanvasBg = useCallback(
      (updater: DiagramCanvasBackground | ((prev: DiagramCanvasBackground) => DiagramCanvasBackground)) => {
        setCanvasBg((prev) => (typeof updater === 'function' ? updater(prev) : updater));
        onDirtyChange();
      },
      [onDirtyChange],
    );

    useEffect(() => {
      if (!bgMenuOpen) return;
      const onPointerDown = (ev: MouseEvent) => {
        if (!bgMenuRef.current?.contains(ev.target as Node)) {
          setBgMenuOpen(false);
        }
      };
      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') setBgMenuOpen(false);
      };
      window.addEventListener('mousedown', onPointerDown);
      window.addEventListener('keydown', onKeyDown);
      return () => {
        window.removeEventListener('mousedown', onPointerDown);
        window.removeEventListener('keydown', onKeyDown);
      };
    }, [bgMenuOpen]);

    // Excalidraw-inspired Canvas Tool Dock state (Select tool by default)
    const [activeTool, setActiveTool] = useState<CanvasToolMode>('select');
    const [tempHandActive, setTempHandActive] = useState(false);
    const [isTempPanning, setIsTempPanning] = useState(false);
    const [toolLocked, setToolLocked] = useState(false);
    const [armedShapeId, setArmedShapeId] = useState<string | null>(null);
    const [isConnecting, setIsConnecting] = useState(false);
    const [inkModalOpen, setInkModalOpen] = useState(false);
    const [drawStrokeColor, setDrawStrokeColor] = useState('#64748b');
    const [drawStrokeWidth, setDrawStrokeWidth] = useState(3);

    const effectiveTool: CanvasToolMode = tempHandActive ? 'hand' : activeTool;

    // Interactive Overlay Transient States (Draw / Place-Drag / Frame-Drag / Eraser-Sweep)
    const [dragBox, setDragBox] = useState<{
      startScreen: InkPoint;
      currScreen: InkPoint;
      startFlow: InkPoint;
      currFlow: InkPoint;
    } | null>(null);
    const [liveFreehand, setLiveFreehand] = useState<InkPoint[] | null>(null);
    const [eraserScreenTrail, setEraserScreenTrail] = useState<
      Array<{ x: number; y: number; t: number }>
    >([]);
    const eraserActiveRef = useRef(false);
    const [quickInsertMenu, setQuickInsertMenu] = useState<{
      screenX: number;
      screenY: number;
      flowPos: InkPoint;
    } | null>(null);
    const [contextMenu, setContextMenu] = useState<DiagramContextMenuState | null>(
      null,
    );
    const [formatTabRequest, setFormatTabRequest] = useState<{
      tab: 'style' | 'text' | 'arrange';
      nonce: number;
    } | null>(null);
    const eraserNodeIdsRef = useRef<Set<string>>(new Set());
    const eraserEdgeIdsRef = useRef<Set<string>>(new Set());
    const preEraseSnapshotRef = useRef<{
      nodes: DiagramRFNode[];
      edges: DiagramRFEdge[];
    } | null>(null);
    const dragStartSnapshotRef = useRef<{
      snapshot: DiagramFlowState;
      nodeId: string;
      x: number;
      y: number;
    } | null>(null);
    const copiedNodeRef = useRef<{
      spec: Omit<DiagramNodeSpec, 'id' | 'position'>;
    } | null>(null);

    // Decay Excalidraw-style canvas eraser tail smoothly over 220ms
    useEffect(() => {
      if (eraserScreenTrail.length === 0) return;
      const raf = window.requestAnimationFrame(() => {
        const now = performance.now();
        setEraserScreenTrail((prev) => prev.filter((pt) => now - pt.t < 220));
      });
      return () => window.cancelAnimationFrame(raf);
    }, [eraserScreenTrail]);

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
    const onUpdateStyleRef = useRef<
      (nodeId: string, patch: Partial<DiagramNodeStyleProps>) => void
    >(() => {});
    const onUpdateNodeGeometryRef = useRef<
      (
        nodeId: string,
        nextPosition: { x: number; y: number },
        nextSize: { width: number; height: number },
        stylePatch: Partial<DiagramNodeStyleProps>,
      ) => void
    >(() => {});
    const onRenameEdgeRef = useRef<(edgeId: string, nextLabel: string) => void>(
      () => {},
    );
    const onUpdateEdgeStyleRef = useRef<
      (edgeId: string, patch: Partial<DiagramEdgeStyleProps>) => void
    >(() => {});

    const attachNodeCallbacks = useCallback(
      (rfNodes: DiagramRFNode[]): DiagramRFNode[] =>
        rfNodes.map((n) => ({
          ...n,
          data: {
            ...n.data,
            onRename: (nodeId: string, label: string) =>
              onRenameNodeRef.current(nodeId, label),
            onUpdateStyle: (nodeId: string, patch: Partial<DiagramNodeStyleProps>) =>
              onUpdateStyleRef.current(nodeId, patch),
            onUpdateGeometry: (
              nodeId: string,
              nextPosition: { x: number; y: number },
              nextSize: { width: number; height: number },
              stylePatch: Partial<DiagramNodeStyleProps>,
            ) =>
              onUpdateNodeGeometryRef.current(
                nodeId,
                nextPosition,
                nextSize,
                stylePatch,
              ),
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
            onUpdateEdgeStyle: (
              edgeId: string,
              patch: Partial<DiagramEdgeStyleProps>,
            ) => onUpdateEdgeStyleRef.current(edgeId, patch),
          },
        })),
      [],
    );

    const [nodes, setNodes, onNodesChangeBase] = useNodesState<DiagramRFNode>(
      attachNodeCallbacks(toReactFlowNodes(initialState.nodes)),
    );
    const [edges, setEdges, onEdgesChangeBase] = useEdgesState<DiagramRFEdge>(
      attachEdgeCallbacks(
        toReactFlowEdges(
          assignOptimalEdgeHandles(initialState.nodes, initialState.edges, {
            forceReassign: false,
            direction: initialState.direction,
          }),
        ),
      ),
    );

    // Live refs so Undo / Redo & event handlers never read stale snapshots
    const nodesRef = useRef(nodes);
    nodesRef.current = nodes;
    const edgesRef = useRef(edges);
    edgesRef.current = edges;
    const directionRef = useRef(direction);
    directionRef.current = direction;
    const lastCoalescedUndoRef = useRef(0);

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
        if (pastRef.current.length > 45) pastRef.current.shift();
        futureRef.current = [];
        lastCoalescedUndoRef.current = 0;
        setHistoryCounts({
          undo: pastRef.current.length,
          redo: 0,
        });
      },
      [],
    );

    const pushCoalescedUndoSnapshot = useCallback(() => {
      const now = Date.now();
      if (now - lastCoalescedUndoRef.current > 450) {
        pastRef.current.push({
          nodes: fromReactFlowNodes(nodesRef.current),
          edges: fromReactFlowEdges(edgesRef.current),
          direction: directionRef.current,
        });
        if (pastRef.current.length > 45) pastRef.current.shift();
        futureRef.current = [];
        setHistoryCounts({
          undo: pastRef.current.length,
          redo: 0,
        });
      }
      lastCoalescedUndoRef.current = now;
    }, []);

    useEffect(() => {
      onRenameNodeRef.current = (nodeId: string, nextLabel: string) => {
        pushUndoSnapshot(nodesRef.current, edgesRef.current, directionRef.current);
        setNodes((prev) =>
          prev.map((n) =>
            n.id === nodeId ? { ...n, data: { ...n.data, label: nextLabel } } : n,
          ),
        );
        onDirtyChange();
      };
      onUpdateStyleRef.current = (
        nodeId: string,
        patch: Partial<DiagramNodeStyleProps>,
      ) => {
        pushCoalescedUndoSnapshot();
        const geometryDirty =
          'rotation' in patch || 'flipH' in patch || 'flipV' in patch;
        setNodes((prev) => {
          const next = prev.map((n) =>
            n.id === nodeId
              ? {
                  ...n,
                  data: {
                    ...n.data,
                    styleProps: { ...(n.data.styleProps ?? {}), ...patch },
                  },
                }
              : n,
          );
          return geometryDirty
            ? syncBoundInteractiveLines(next, new Set([nodeId]))
            : next;
        });
        onDirtyChange();
      };
      onUpdateNodeGeometryRef.current = (
        nodeId: string,
        nextPosition: { x: number; y: number },
        nextSize: { width: number; height: number },
        stylePatch: Partial<DiagramNodeStyleProps>,
      ) => {
        pushCoalescedUndoSnapshot();
        setNodes((prev) => {
          const next = prev.map((n) =>
            n.id === nodeId
              ? {
                  ...n,
                  position: nextPosition,
                  width: nextSize.width,
                  height: nextSize.height,
                  style: {
                    ...(n.style ?? {}),
                    width: nextSize.width,
                    height: nextSize.height,
                  },
                  data: {
                    ...n.data,
                    styleProps: { ...(n.data.styleProps ?? {}), ...stylePatch },
                  },
                }
              : n,
          );
          return isInteractiveLineShape(
            next.find((item) => item.id === nodeId)?.data.shapeId,
          )
            ? next
            : syncBoundInteractiveLines(next, new Set([nodeId]));
        });
        onDirtyChange();
      };
      onRenameEdgeRef.current = (edgeId: string, nextLabel: string) => {
        pushUndoSnapshot(nodesRef.current, edgesRef.current, directionRef.current);
        setEdges((prev) =>
          prev.map((e) =>
            e.id === edgeId ? { ...e, label: nextLabel || undefined } : e,
          ),
        );
        onDirtyChange();
      };
      onUpdateEdgeStyleRef.current = (
        edgeId: string,
        patch: Partial<DiagramEdgeStyleProps>,
      ) => {
        pushCoalescedUndoSnapshot();
        setEdges((prev) =>
          prev.map((e) => {
            if (e.id !== edgeId) return e;
            const prevData = (e.data ?? {}) as Record<string, unknown>;
            const nextSp: DiagramEdgeStyleProps = {
              ...((prevData.styleProps as DiagramEdgeStyleProps) ?? {}),
              ...patch,
            };
            return {
              ...e,
              data: {
                ...prevData,
                styleProps: nextSp,
              },
            };
          }),
        );
        onDirtyChange();
      };
    }, [onDirtyChange, pushCoalescedUndoSnapshot, pushUndoSnapshot, setEdges, setNodes]);

    const onNodesChange = useCallback(
      (changes: Parameters<typeof onNodesChangeBase>[0]) => {
        const currentNodes = nodesRef.current;
        const arrChanges = changes.toArray();
        const removedIds = new Set<string>();
        const changedIds = new Set<string>();
        const movedLineIds = new Set<string>();
        for (const c of arrChanges) {
          if (c.type === 'remove') {
            if (currentNodes.find((n) => n.id === c.id)?.data.locked) {
              changes.removeForNode(c.id);
            } else {
              removedIds.add(c.id);
            }
          } else if (c.type === 'position' || c.type === 'dimensions') {
            const targetNode = currentNodes.find((n) => n.id === c.id);
            if (targetNode) {
              if (c.type === 'position' && isInteractiveLineShape(targetNode.data.shapeId)) {
                movedLineIds.add(c.id);
              } else {
                changedIds.add(c.id);
              }
            }
          }
        }
        if (removedIds.size > 0) {
          pushUndoSnapshot(currentNodes, edgesRef.current, directionRef.current);
          const prevById = new Map(currentNodes.map((n) => [n.id, n]));
          onDirtyChange();
          onNodesChangeBase(changes);
          setNodes((curr) =>
            syncBoundInteractiveLines(
              detachDeletedParentFrames(curr, removedIds, prevById),
              new Set(),
              { removedNodeIds: removedIds },
            ),
          );
          return;
        }
        if (arrChanges.some((c) => c.type !== 'select')) {
          onDirtyChange();
        }
        onNodesChangeBase(changes);
        if (changedIds.size > 0 || movedLineIds.size > 0) {
          setNodes((curr) => {
            const byId = new Map(curr.map((n) => [n.id, n]));
            // Only detach a dragged line if NEITHER of its attached endpoint shapes moved in the same drag
            const detachedLineIds = new Set<string>();
            for (const lid of movedLineIds) {
              const ln = byId.get(lid);
              const sp = ln?.data.styleProps;
              const startBoundMoved = Boolean(
                sp?.lineStartAnchor && changedIds.has(sp.lineStartAnchor.nodeId),
              );
              const endBoundMoved = Boolean(
                sp?.lineEndAnchor && changedIds.has(sp.lineEndAnchor.nodeId),
              );
              if (!startBoundMoved && !endBoundMoved) {
                detachedLineIds.add(lid);
              }
            }
            return syncBoundInteractiveLines(curr, changedIds, { detachedLineIds });
          });
        }
      },
      [onDirtyChange, onNodesChangeBase, pushUndoSnapshot, setNodes],
    );

    const onEdgesChange = useCallback(
      (changes: Parameters<typeof onEdgesChangeBase>[0]) => {
        const currentEdges = edgesRef.current;
        let hasValidRemoval = false;
        for (const c of changes.toArray()) {
          if (c.type === 'remove') {
            const target = currentEdges.find((e) => e.id === c.id);
            if ((target?.data as { locked?: boolean } | undefined)?.locked) {
              changes.removeForEdge(c.id);
            } else {
              hasValidRemoval = true;
            }
          }
        }
        if (hasValidRemoval) {
          pushUndoSnapshot(nodesRef.current, currentEdges, directionRef.current);
        }
        if (changes.toArray().some((c) => c.type !== 'select')) {
          onDirtyChange();
        }
        onEdgesChangeBase(changes);
      },
      [onDirtyChange, onEdgesChangeBase, pushUndoSnapshot],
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
        const dashArray = strokeDashArrayFor(sp.strokePattern);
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
                  style: sp.strokePattern && sp.strokePattern !== 'solid' ? 'dashed' : 'solid',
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

    const onReconnect = useCallback(
      (oldEdge: DiagramRFEdge, newConnection: Connection) => {
        pushUndoSnapshot(nodesRef.current, edgesRef.current, directionRef.current);
        setEdges((els) =>
          attachEdgeCallbacks(reconnectEdge(oldEdge, newConnection, els)),
        );
        onDirtyChange();
      },
      [attachEdgeCallbacks, onDirtyChange, pushUndoSnapshot, setEdges],
    );

    const getViewportCenterFlow = useCallback((): InkPoint => {
      const wrap = wrapperRef.current;
      if (!wrap) return { x: 240, y: 180 };
      const rect = wrap.getBoundingClientRect();
      return reactFlow.screenToFlowPosition({
        x: rect.left + rect.width * 0.45,
        y: rect.top + rect.height * 0.42,
      });
    }, [reactFlow]);

    const insertNodeSpec = useCallback(
      (spec: DiagramNodeSpec, options?: { autoFocus?: boolean }) => {
        pushUndoSnapshot(nodes, edges, direction);
        const [newRf] = attachNodeCallbacks(toReactFlowNodes([spec]));
        const finalNode: DiagramRFNode = options?.autoFocus
          ? { ...newRf, selected: true, data: { ...newRf.data, autoFocus: true } }
          : { ...newRf, selected: true };
        setNodes((prev) =>
          sortNodesParentsFirst([
            ...prev.map((n) => ({ ...n, selected: false })),
            finalNode,
          ]),
        );
        onDirtyChange();
      },
      [attachNodeCallbacks, direction, edges, nodes, onDirtyChange, pushUndoSnapshot, setNodes],
    );

    const insertShapeAt = useCallback(
      async (
        shapeId: string,
        coords?: { x: number; y: number },
        options?: {
          size?: { width: number; height: number };
          labelOverride?: string;
          lineEndpoints?: { start: InkPoint; end: InkPoint };
        },
      ) => {
        const customItem = getCustomShape(shapeId);
        const def = customItem
          ? customShapeToDefinition(customItem)
          : getShapeDefinition(shapeId) ?? (await ensureShapeLoaded(shapeId));
        if (!def) {
          toast.error('Shape definition unavailable.');
          return;
        }
        const id = `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
        const count = nodes.length;
        const pos = coords ?? {
          x: 160 + (count % 4) * 55,
          y: 120 + (count % 4) * 45,
        };
        const defStyle = defaultNodeStyleRef.current;
        const defaultColor: DiagramNodeColor = defStyle?.color ?? 'slate';
        const initialLabel =
          options?.labelOverride !== undefined
            ? options.labelOverride
            : defaultInitialLabelForShape(def);

        let width = Math.round(options?.size?.width ?? def.defaultWidth);
        let height = Math.round(options?.size?.height ?? def.defaultHeight);
        let finalPos = { x: Math.round(pos.x), y: Math.round(pos.y) };
        const extraStyleProps: Partial<DiagramNodeStyleProps> = {};

        if (isInteractiveLineShape(def.id) && options?.lineEndpoints) {
          const base = defaultLineGeometryForShape(def.id, width, height);
          const norm = normalizeLineBounds(
            options.lineEndpoints.start,
            options.lineEndpoints.end,
            null,
          );
          finalPos = { x: norm.x, y: norm.y };
          width = norm.width;
          height = norm.height;
          extraStyleProps.lineStart = norm.localStart;
          extraStyleProps.lineEnd = norm.localEnd;
          extraStyleProps.lineControl = null;
          extraStyleProps.lineMarkerStart = base.markerStart;
          extraStyleProps.lineMarkerEnd = base.markerEnd;
          extraStyleProps.strokePattern = base.strokePattern;
        }

        const mergedStyleProps: DiagramNodeStyleProps = {
          ...(defStyle?.styleProps ?? {}),
          ...extraStyleProps,
        };

        const nextSpec: DiagramNodeSpec = {
          id,
          label: initialLabel,
          subtitle:
            def.defaultSubtitle ??
            (def.supportsCompartments ? '+field: Type | +method()' : ''),
          shape: def.legacyShape,
          shape_id: def.id,
          color: defaultColor,
          width,
          height,
          ...(customItem
            ? {
                custom_svg: customItem.svgBody,
                custom_viewbox: customItem.viewBox,
              }
            : {}),
          ...(def.isContainer
            ? { z_index: -5 }
            : isInteractiveLineShape(def.id)
              ? { z_index: 20 }
              : {}),
          ...(Object.keys(mergedStyleProps).length > 0
            ? { style_props: mergedStyleProps }
            : {}),
          position: finalPos,
        };
        insertNodeSpec(nextSpec);
      },
      [insertNodeSpec, nodes.length],
    );

    const armShapeForPlacement = useCallback((shapeId: string) => {
      setArmedShapeId((curr) => {
        if (curr === shapeId) {
          setActiveTool('select');
          return null;
        }
        setActiveTool('place');
        return shapeId;
      });
      void ensureShapeLoaded(shapeId);
    }, []);

    const handleInsertImageFile = useCallback(
      async (file: File, coords?: InkPoint) => {
        try {
          const { dataUrl, width, height } = await readImageFileAsDataUrl(file);
          const center = coords ?? getViewportCenterFlow();
          const id = `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
          insertNodeSpec({
            id,
            label: '',
            subtitle: '',
            shape: 'process',
            shape_id: 'core.image',
            color: 'slate',
            width,
            height,
            image_data: dataUrl,
            style_props: { aspectLocked: true },
            position: {
              x: Math.round(center.x - width / 2),
              y: Math.round(center.y - height / 2),
            },
          });
          if (!toolLocked) {
            setActiveTool('select');
          }
        } catch {
          toast.error('Could not read selected image file.');
        }
      },
      [getViewportCenterFlow, insertNodeSpec, toolLocked],
    );

    const handleImageInputChange = (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) {
        void handleInsertImageFile(file);
      }
    };

    const handleDragStartShape = (
      event: DragEvent<HTMLElement>,
      shapeId: string,
    ) => {
      event.dataTransfer.setData('application/voxmind-shape', shapeId);
      event.dataTransfer.effectAllowed = 'copy';
    };

    const handleCanvasDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
      if (
        event.dataTransfer.types.includes('application/voxmind-shape') ||
        event.dataTransfer.types.includes('Files')
      ) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }
    }, []);

    const handleCanvasDrop = useCallback(
      (event: DragEvent<HTMLDivElement>) => {
        const shapeId = event.dataTransfer.getData('application/voxmind-shape');
        const flowPos = reactFlow.screenToFlowPosition({
          x: event.clientX,
          y: event.clientY,
        });
        if (shapeId) {
          event.preventDefault();
          void insertShapeAt(shapeId, flowPos);
          if (toolLocked) {
            setArmedShapeId(shapeId);
            setActiveTool('place');
          } else {
            setArmedShapeId(null);
            setActiveTool('select');
          }
          return;
        }
        const droppedFile = event.dataTransfer.files?.[0];
        if (droppedFile && droppedFile.type.startsWith('image/')) {
          event.preventDefault();
          void handleInsertImageFile(droppedFile, flowPos);
        }
      },
      [handleInsertImageFile, insertShapeAt, reactFlow, toolLocked],
    );

    const applyLayout = useCallback(
      (dir: 'TB' | 'LR') => {
        pushUndoSnapshot(nodes, edges, direction);
        const specNodes = fromReactFlowNodes(nodes);
        const specEdges = fromReactFlowEdges(edges);
        const laidOut = layoutFlowGraph(specNodes, specEdges, dir);
        const routedEdges = assignOptimalEdgeHandles(laidOut, specEdges, {
          forceReassign: true,
          direction: dir,
        });
        setDirection(dir);
        setNodes(attachNodeCallbacks(toReactFlowNodes(laidOut)));
        setEdges(attachEdgeCallbacks(toReactFlowEdges(routedEdges)));
        onDirtyChange();
        window.requestAnimationFrame(() => {
          void reactFlow.fitView({ padding: 0.2, duration: 280 });
        });
      },
      [
        attachEdgeCallbacks,
        attachNodeCallbacks,
        direction,
        edges,
        nodes,
        onDirtyChange,
        pushUndoSnapshot,
        reactFlow,
        setEdges,
        setNodes,
      ],
    );

    const handleUndo = useCallback(() => {
      const prev = pastRef.current.pop();
      if (!prev) return;
      futureRef.current.push({
        nodes: fromReactFlowNodes(nodesRef.current),
        edges: fromReactFlowEdges(edgesRef.current),
        direction: directionRef.current,
      });
      setDirection(prev.direction);
      setNodes(attachNodeCallbacks(toReactFlowNodes(prev.nodes)));
      setEdges(attachEdgeCallbacks(toReactFlowEdges(prev.edges)));
      setHistoryCounts({
        undo: pastRef.current.length,
        redo: futureRef.current.length,
      });
      onDirtyChange();
    }, [attachEdgeCallbacks, attachNodeCallbacks, onDirtyChange, setEdges, setNodes]);

    const handleRedo = useCallback(() => {
      const next = futureRef.current.pop();
      if (!next) return;
      pastRef.current.push({
        nodes: fromReactFlowNodes(nodesRef.current),
        edges: fromReactFlowEdges(edgesRef.current),
        direction: directionRef.current,
      });
      setDirection(next.direction);
      setNodes(attachNodeCallbacks(toReactFlowNodes(next.nodes)));
      setEdges(attachEdgeCallbacks(toReactFlowEdges(next.edges)));
      setHistoryCounts({
        undo: pastRef.current.length,
        redo: futureRef.current.length,
      });
      onDirtyChange();
    }, [attachEdgeCallbacks, attachNodeCallbacks, onDirtyChange, setEdges, setNodes]);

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
        viewport: vp,
        style: {
          width: `${imageWidth}px`,
          height: `${imageHeight}px`,
          transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})`,
        },
      };
    }, [nodes]);

    const captureCanvasAsResolvedSvg = useCallback(async () => {
      const cfg = buildExportParams();
      const canvasRoot = wrapperRef.current;
      if (!cfg || !canvasRoot) return null;

      const fallbackVars = effectiveBg.isDarkCanvas
        ? CANVAS_DARK_TOKEN_OVERRIDES
        : CANVAS_LIGHT_TOKEN_OVERRIDES;
      const computedVars = {
        ...fallbackVars,
        ...collectComputedThemeVars(canvasRoot),
      };

      const restore = inlineElementSvgCssVars(cfg.viewportEl, fallbackVars);
      let rawSvgDataUrl: string;
      try {
        rawSvgDataUrl = await toSvg(cfg.viewportEl, {
          width: cfg.imageWidth,
          height: cfg.imageHeight,
          style: cfg.style,
          filter: exportNodeFilter,
        });
      } finally {
        restore();
      }

      const rawSvgMarkup = extractSvgFromDataUrl(rawSvgDataUrl);
      const varResolvedSvg = resolveSvgCssVars(rawSvgMarkup, computedVars, fallbackVars);
      const finalSvgMarkup = injectExportBackground(varResolvedSvg, {
        width: cfg.imageWidth,
        height: cfg.imageHeight,
        background: canvasBg,
        isDarkCanvas: effectiveBg.isDarkCanvas,
        surfaceColor: effectiveBg.surfaceColor,
        viewport: cfg.viewport,
      });
      return {
        ...cfg,
        svgMarkup: finalSvgMarkup,
        svgDataUrl: svgMarkupToDataUrl(finalSvgMarkup),
      };
    }, [buildExportParams, canvasBg, effectiveBg.isDarkCanvas, effectiveBg.surfaceColor]);

    useImperativeHandle(
      ref,
      () => ({
        getFlowState: () => ({
          nodes: fromReactFlowNodes(nodes),
          edges: fromReactFlowEdges(edges),
          direction,
          background: canvasBg,
        }),
        loadFlowState: (next: DiagramFlowState) => {
          pushUndoSnapshot(nodes, edges, direction);
          const dir = next.direction ?? 'TB';
          setDirection(dir);
          setCanvasBg(next.background ?? DEFAULT_CANVAS_BACKGROUND);
          const positioned =
            next.nodes.length > 0 && next.nodes.some((n) => !n.position)
              ? layoutFlowGraph(next.nodes, next.edges, dir)
              : next.nodes;
          const routedEdges = assignOptimalEdgeHandles(positioned, next.edges, {
            forceReassign: false,
            direction: dir,
          });
          setNodes(attachNodeCallbacks(toReactFlowNodes(positioned)));
          setEdges(attachEdgeCallbacks(toReactFlowEdges(routedEdges)));
          window.requestAnimationFrame(() => {
            void reactFlow.fitView({ padding: 0.2, duration: 280 });
          });
        },
        applyLayout,
        fitView: () => {
          void reactFlow.fitView({ padding: 0.2, duration: 250 });
        },
        exportPng: async (fileStem: string) => {
          const captured = await captureCanvasAsResolvedSvg();
          if (!captured) {
            toast.error('Add at least one node before exporting.');
            return;
          }
          const pngDataUrl = await svgMarkupToPngDataUrl(
            captured.svgMarkup,
            captured.imageWidth,
            captured.imageHeight,
            2,
          );
          triggerDownload(pngDataUrl, `${fileStem || 'diagram'}.png`);
        },
        exportSvg: async (fileStem: string) => {
          const captured = await captureCanvasAsResolvedSvg();
          if (!captured) {
            toast.error('Add at least one node before exporting.');
            return;
          }
          const svgBlob = new Blob([captured.svgMarkup], {
            type: 'image/svg+xml;charset=utf-8',
          });
          const svgUrl = URL.createObjectURL(svgBlob);
          triggerDownload(svgUrl, `${fileStem || 'diagram'}.svg`);
        },
        copyPng: async () => {
          const captured = await captureCanvasAsResolvedSvg();
          if (!captured) {
            toast.error('Add at least one node before copying.');
            return;
          }
          const blob = await svgMarkupToPngBlob(
            captured.svgMarkup,
            captured.imageWidth,
            captured.imageHeight,
            2,
          );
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
        canvasBg,
        captureCanvasAsResolvedSvg,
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
      const custom = getCustomShape(sid);
      return custom ? customShapeToDefinition(custom) : getShapeDefinition(sid);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedNode, registryVersion, customShapes]);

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
        pushCoalescedUndoSnapshot();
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
      [onDirtyChange, pushCoalescedUndoSnapshot, selectedNode, setNodes],
    );

    const updateSelectedNodeStyle = useCallback(
      (patch: Partial<DiagramNodeStyleProps>) => {
        if (!selectedNode) return;
        pushCoalescedUndoSnapshot();
        const geometryDirty =
          'rotation' in patch || 'flipH' in patch || 'flipV' in patch;
        setNodes((prev) => {
          const next = prev.map((n) =>
            n.id === selectedNode.id
              ? {
                  ...n,
                  data: {
                    ...n.data,
                    styleProps: { ...(n.data.styleProps ?? {}), ...patch },
                  },
                }
              : n,
          );
          return geometryDirty
            ? syncBoundInteractiveLines(next, new Set([selectedNode.id]))
            : next;
        });
        onDirtyChange();
      },
      [onDirtyChange, pushCoalescedUndoSnapshot, selectedNode, setNodes],
    );

    const updateSelectedNodeRect = useCallback(
      (patch: { x?: number; y?: number; width?: number; height?: number }) => {
        if (!selectedNode) return;
        pushCoalescedUndoSnapshot();
        setNodes((prev) => {
          const next = prev.map((n) => {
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
          });
          return isInteractiveLineShape(selectedNode.data.shapeId)
            ? next
            : syncBoundInteractiveLines(next, new Set([selectedNode.id]));
        });
        onDirtyChange();
      },
      [onDirtyChange, pushCoalescedUndoSnapshot, selectedNode, setNodes],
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
      const prevById = new Map(nodes.map((n) => [n.id, n]));
      const removedSet = new Set([targetId]);
      setNodes((prev) =>
        detachDeletedParentFrames(
          prev.filter((n) => n.id !== targetId),
          removedSet,
          prevById,
        ),
      );
      setEdges((prev) =>
        prev.filter((e) => e.source !== targetId && e.target !== targetId),
      );
      onDirtyChange();
    }, [direction, edges, nodes, onDirtyChange, pushUndoSnapshot, selectedNode, setEdges, setNodes]);

    const toggleSelectedNodeLock = useCallback(() => {
      if (!selectedNode) return;
      pushUndoSnapshot(nodesRef.current, edgesRef.current, directionRef.current);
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
    }, [onDirtyChange, pushUndoSnapshot, selectedNode, setNodes]);

    const snapSelectedNodeToGrid = useCallback(() => {
      if (!selectedNode) return;
      updateSelectedNodeRect({
        x: Math.round(selectedNode.position.x / 16) * 16,
        y: Math.round(selectedNode.position.y / 16) * 16,
      });
    }, [selectedNode, updateSelectedNodeRect]);

    const addTextBoxBelowSelectedNode = useCallback(() => {
      if (!selectedNode) return;
      const w = selectedNode.measured?.width ?? selectedNode.width ?? 160;
      const h = selectedNode.measured?.height ?? selectedNode.height ?? 84;
      const boxW = 180;
      const boxH = 38;
      const id = `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      insertNodeSpec(
        {
          id,
          label: '',
          subtitle: '',
          shape: 'note',
          shape_id: 'core.text',
          color: 'slate',
          width: boxW,
          height: boxH,
          ...(selectedNode.parentId ? { parent_id: selectedNode.parentId } : {}),
          position: {
            x: Math.round(selectedNode.position.x + w / 2 - boxW / 2),
            y: Math.round(selectedNode.position.y + h + 10),
          },
        },
        { autoFocus: true },
      );
    }, [insertNodeSpec, selectedNode]);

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
        pushCoalescedUndoSnapshot();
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
      [onDirtyChange, pushCoalescedUndoSnapshot, selectedEdge, setEdges],
    );

    const updateSelectedEdgeStyle = useCallback(
      (patch: Partial<DiagramEdgeStyleProps>) => {
        if (!selectedEdge) return;
        pushCoalescedUndoSnapshot();
        setEdges((prev) =>
          prev.map((e) => {
            if (e.id !== selectedEdge.id) return e;
            const prevData = (e.data ?? {}) as Record<string, unknown>;
            const nextSp: DiagramEdgeStyleProps = {
              ...((prevData.styleProps as DiagramEdgeStyleProps) ?? {}),
              ...patch,
            };
            const dash = strokeDashArrayFor(nextSp.strokePattern);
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
                style:
                  nextSp.strokePattern && nextSp.strokePattern !== 'solid'
                    ? 'dashed'
                    : 'solid',
                styleProps: nextSp,
              },
            };
          }),
        );
        onDirtyChange();
      },
      [onDirtyChange, pushCoalescedUndoSnapshot, selectedEdge, setEdges],
    );

    const reverseSelectedEdge = useCallback(() => {
      if (!selectedEdge) return;
      pushUndoSnapshot(nodesRef.current, edgesRef.current, directionRef.current);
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
    }, [onDirtyChange, pushUndoSnapshot, selectedEdge, setEdges]);

    const zOrderSelectedEdge = useCallback(
      (op: 'front' | 'back' | 'forward' | 'backward') => {
        if (!selectedEdge) return;
        pushUndoSnapshot(nodesRef.current, edgesRef.current, directionRef.current);
        const zs = edgesRef.current.map((e) => e.zIndex ?? 0);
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
      [onDirtyChange, pushUndoSnapshot, selectedEdge, setEdges],
    );

    const resetSelectedEdgeStyle = useCallback(() => {
      if (!selectedEdge) return;
      pushUndoSnapshot(nodesRef.current, edgesRef.current, directionRef.current);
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
    }, [onDirtyChange, pushUndoSnapshot, selectedEdge, setEdges]);

    const toggleSelectedEdgeLock = useCallback(() => {
      if (!selectedEdge) return;
      pushUndoSnapshot(nodesRef.current, edgesRef.current, directionRef.current);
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
    }, [onDirtyChange, pushUndoSnapshot, selectedEdge, setEdges]);

    const deleteSelectedEdge = useCallback(() => {
      if (!selectedEdge) return;
      const eData = (selectedEdge.data ?? {}) as { locked?: boolean };
      if (eData.locked) {
        toast.info('Unlock this connector in the Arrange tab before deleting.');
        return;
      }
      pushUndoSnapshot(nodesRef.current, edgesRef.current, directionRef.current);
      setEdges((prev) => prev.filter((e) => e.id !== selectedEdge.id));
      onDirtyChange();
    }, [onDirtyChange, pushUndoSnapshot, selectedEdge, setEdges]);

    const resolveAbsNodeOrigin = useCallback(
      (node: DiagramRFNode, allNodes: DiagramRFNode[]) => {
        const byId = new Map(allNodes.map((n) => [n.id, n]));
        let ox = node.position.x;
        let oy = node.position.y;
        let pid = node.parentId;
        let guard = 0;
        while (pid && guard < 6) {
          const parent = byId.get(pid);
          if (!parent) break;
          ox += parent.position.x;
          oy += parent.position.y;
          pid = parent.parentId;
          guard++;
        }
        return { x: ox, y: oy };
      },
      [],
    );

    const resolveParentOriginForNode = useCallback(
      (node: DiagramRFNode, allNodes: DiagramRFNode[]) => {
        if (!node.parentId) return { x: 0, y: 0 };
        const abs = resolveAbsNodeOrigin(node, allNodes);
        return { x: abs.x - node.position.x, y: abs.y - node.position.y };
      },
      [resolveAbsNodeOrigin],
    );

    const reverseSelectedLineNode = useCallback(() => {
      if (!selectedNode || !isInteractiveLineShape(selectedNode.data.shapeId)) return;
      const w = selectedNode.measured?.width ?? selectedNode.width ?? 140;
      const h = selectedNode.measured?.height ?? selectedNode.height ?? 60;
      const geom = resolveLineGeometry(
        selectedNode.data.shapeId,
        w,
        h,
        selectedNode.data.styleProps,
      );
      const spLine = selectedNode.data.styleProps ?? {};
      updateSelectedNodeStyle({
        lineStart: geom.end,
        lineEnd: geom.start,
        lineWaypoints: [...geom.waypoints].reverse(),
        lineControl: null,
        lineMarkerStart: geom.markerEnd,
        lineMarkerEnd: geom.markerStart,
        lineBendMode: geom.bendMode,
        lineStartAnchor: spLine.lineEndAnchor ?? null,
        lineEndAnchor: spLine.lineStartAnchor ?? null,
      });
    }, [selectedNode, updateSelectedNodeStyle]);

    const addWaypointAtFlowPos = useCallback(
      (flowPos: InkPoint) => {
        if (selectedEdge) {
          const eData = (selectedEdge.data ?? {}) as { styleProps?: DiagramEdgeStyleProps };
          const sp = eData.styleProps ?? {};
          const srcNode = nodes.find((n) => n.id === selectedEdge.source);
          const tgtNode = nodes.find((n) => n.id === selectedEdge.target);
          const srcAbs = srcNode
            ? (() => {
                const o = resolveAbsNodeOrigin(srcNode, nodes);
                return {
                  x: o.x + (srcNode.measured?.width ?? srcNode.width ?? 140) / 2,
                  y: o.y + (srcNode.measured?.height ?? srcNode.height ?? 80) / 2,
                };
              })()
            : flowPos;
          const tgtAbs = tgtNode
            ? (() => {
                const o = resolveAbsNodeOrigin(tgtNode, nodes);
                return {
                  x: o.x + (tgtNode.measured?.width ?? tgtNode.width ?? 140) / 2,
                  y: o.y + (tgtNode.measured?.height ?? tgtNode.height ?? 80) / 2,
                };
              })()
            : flowPos;
          const curWps =
            sp.waypoints && sp.waypoints.length > 0
              ? sp.waypoints
              : Math.abs(sp.curveOffsetX ?? 0) > 1 || Math.abs(sp.curveOffsetY ?? 0) > 1
                ? [
                    {
                      x: (srcAbs.x + tgtAbs.x) / 2 + (sp.curveOffsetX ?? 0),
                      y: (srcAbs.y + tgtAbs.y) / 2 + (sp.curveOffsetY ?? 0),
                    },
                  ]
                : [];
          const nextWps = insertWaypointOnNearestSegment(
            [srcAbs, ...curWps, tgtAbs],
            flowPos,
          );
          updateSelectedEdgeStyle({
            waypoints: nextWps,
            curveOffsetX: 0,
            curveOffsetY: 0,
          });
          return;
        }
        if (selectedNode && isInteractiveLineShape(selectedNode.data.shapeId)) {
          const w = selectedNode.measured?.width ?? selectedNode.width ?? 140;
          const h = selectedNode.measured?.height ?? selectedNode.height ?? 60;
          const geom = resolveLineGeometry(
            selectedNode.data.shapeId,
            w,
            h,
            selectedNode.data.styleProps,
          );
          const absOrigin = resolveAbsNodeOrigin(selectedNode, nodes);
          const parentOrigin = resolveParentOriginForNode(selectedNode, nodes);
          const absStart = { x: absOrigin.x + geom.start.x, y: absOrigin.y + geom.start.y };
          const absEnd = { x: absOrigin.x + geom.end.x, y: absOrigin.y + geom.end.y };
          const absWps = geom.waypoints.map((wp) => ({
            x: absOrigin.x + wp.x,
            y: absOrigin.y + wp.y,
          }));
          const nextAbsWps = insertWaypointOnNearestSegment(
            [absStart, ...absWps, absEnd],
            flowPos,
          );
          const norm = normalizeMultiPointLineBounds(
            absStart,
            absEnd,
            nextAbsWps,
            geom.bendMode,
          );
          onUpdateNodeGeometryRef.current(
            selectedNode.id,
            {
              x: Math.round(norm.x - parentOrigin.x),
              y: Math.round(norm.y - parentOrigin.y),
            },
            { width: norm.width, height: norm.height },
            {
              lineStart: norm.localStart,
              lineEnd: norm.localEnd,
              lineWaypoints: norm.localWaypoints,
              lineControl: null,
              lineBendMode: geom.bendMode,
            },
          );
        }
      },
      [
        nodes,
        resolveAbsNodeOrigin,
        resolveParentOriginForNode,
        selectedEdge,
        selectedNode,
        updateSelectedEdgeStyle,
      ],
    );

    const captureSelectedNodeSvg = useCallback(async () => {
      if (!selectedNode) return null;
      const safeId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(selectedNode.id)
          : selectedNode.id.replace(/["\\]/g, '\\$&');
      const nodeEl = document.querySelector(`.react-flow__node[data-id="${safeId}"]`) as HTMLElement | null;
      const canvasRoot = wrapperRef.current;
      if (!nodeEl || !canvasRoot) return null;

      const fallbackVars = effectiveBg.isDarkCanvas
        ? CANVAS_DARK_TOKEN_OVERRIDES
        : CANVAS_LIGHT_TOKEN_OVERRIDES;
      const computedVars = {
        ...fallbackVars,
        ...collectComputedThemeVars(canvasRoot),
      };

      const rect = nodeEl.getBoundingClientRect();
      const w = Math.max(40, Math.round(selectedNode.measured?.width ?? selectedNode.width ?? rect.width ?? 160));
      const h = Math.max(40, Math.round(selectedNode.measured?.height ?? selectedNode.height ?? rect.height ?? 100));

      const restore = inlineElementSvgCssVars(nodeEl, fallbackVars);
      let rawSvgDataUrl: string;
      try {
        rawSvgDataUrl = await toSvg(nodeEl, { filter: exportNodeFilter });
      } finally {
        restore();
      }
      const rawSvgMarkup = extractSvgFromDataUrl(rawSvgDataUrl);
      const svgMarkup = resolveSvgCssVars(rawSvgMarkup, computedVars, fallbackVars);
      return { svgMarkup, width: w, height: h };
    }, [effectiveBg.isDarkCanvas, selectedNode]);

    const copySelectedNodeAsImage = useCallback(async () => {
      try {
        const captured = await captureSelectedNodeSvg();
        if (!captured) return;
        const blob = await svgMarkupToPngBlob(
          captured.svgMarkup,
          captured.width,
          captured.height,
          2,
        );
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        toast.success('Copied shape image to clipboard.');
      } catch {
        toast.error('Could not copy shape as image.');
      }
    }, [captureSelectedNodeSvg]);

    const copySelectedNodeAsSvg = useCallback(async () => {
      try {
        const captured = await captureSelectedNodeSvg();
        if (!captured) return;
        await navigator.clipboard.writeText(captured.svgMarkup);
        toast.success('Copied SVG markup to clipboard.');
      } catch {
        toast.error('Could not copy SVG.');
      }
    }, [captureSelectedNodeSvg]);

    const addSelectedNodeToScratchpad = useCallback(() => {
      if (!selectedNode) return;
      const w = Math.round(selectedNode.measured?.width ?? selectedNode.width ?? 140);
      const h = Math.round(selectedNode.measured?.height ?? selectedNode.height ?? 90);
      const safeId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(selectedNode.id)
          : selectedNode.id.replace(/["\\]/g, '\\$&');
      const svgEl = document.querySelector(`.react-flow__node[data-id="${safeId}"] svg`) as SVGElement | null;
      const vb = svgEl?.getAttribute('viewBox') || `0 0 ${w} ${h}`;
      const body =
        svgEl?.innerHTML ||
        `<rect x="2" y="2" width="${Math.max(20, w - 4)}" height="${Math.max(20, h - 4)}" rx="8" fill="var(--vm-node-fill)" stroke="var(--vm-node-stroke)" stroke-width="2" />`;
      const saved = saveCustomShape({
        name: selectedNode.data.label?.trim() || 'Saved Shape',
        svgBody: body,
        viewBox: vb,
        defaultWidth: w,
        defaultHeight: h,
      });
      toast.success(`Added "${saved.name}" to My Custom Shapes.`);
    }, [selectedNode]);

    // -----------------------------------------------------------------------
    // Canvas Keyboard Shortcuts, Temp Ctrl/Space Pan, Copy/Paste & Clipboard Image
    // -----------------------------------------------------------------------
    const pasteCopiedOrCenter = useCallback(() => {
      const copied = copiedNodeRef.current;
      if (!copied) return false;
      const pos = getViewportCenterFlow();
      const id = `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const w = copied.spec.width ?? 150;
      const h = copied.spec.height ?? 110;
      insertNodeSpec({
        ...copied.spec,
        id,
        position: {
          x: Math.round(pos.x - w / 2 + (nodes.length % 4) * 18),
          y: Math.round(pos.y - h / 2 + (nodes.length % 4) * 18),
        },
      });
      return true;
    }, [getViewportCenterFlow, insertNodeSpec, nodes.length]);

    useEffect(() => {
      const onPaste = (e: ClipboardEvent) => {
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
        const items = Array.from(e.clipboardData?.items ?? []);
        const imageItem = items.find((it) => it.type.startsWith('image/'));
        if (imageItem) {
          const file = imageItem.getAsFile();
          if (file) {
            e.preventDefault();
            void handleInsertImageFile(file);
            return;
          }
        }
        if (pasteCopiedOrCenter()) {
          e.preventDefault();
        }
      };
      window.addEventListener('paste', onPaste);
      return () => window.removeEventListener('paste', onPaste);
    }, [handleInsertImageFile, pasteCopiedOrCenter]);

    useEffect(() => {
      const isTextInput = (el: HTMLElement | null) =>
        Boolean(
          el &&
            (el.tagName === 'INPUT' ||
              el.tagName === 'TEXTAREA' ||
              el.tagName === 'SELECT' ||
              el.isContentEditable),
        );

      const onKeyDown = (e: KeyboardEvent) => {
        const el = e.target as HTMLElement | null;
        if (e.key === 'Escape') {
          if (!isTextInput(el)) {
            setArmedShapeId(null);
            setActiveTool('select');
            setDragBox(null);
            setLiveFreehand(null);
            setQuickInsertMenu(null);
          }
          return;
        }
        if (isTextInput(el)) return;

        // Hold Ctrl (without other key) or Space for temporary Hand Pan
        if ((e.key === 'Control' || e.key === ' ') && !e.repeat) {
          if (e.key === ' ') e.preventDefault();
          setTempHandActive(true);
          if (e.key === ' ') return;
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
        if (
          mod &&
          (e.key.toLowerCase() === 'c' || e.key.toLowerCase() === 'x') &&
          selectedNode
        ) {
          const [spec] = fromReactFlowNodes([selectedNode]);
          if (spec) {
            const { id: _i, position: _p, ...rest } = spec;
            void _i;
            void _p;
            copiedNodeRef.current = { spec: { ...rest, locked: false } };
            if (e.key.toLowerCase() === 'x') {
              e.preventDefault();
              deleteSelectedNode();
            } else {
              toast.success('Copied shape — press Ctrl+V to paste.');
            }
          }
          return;
        }
        if (mod && e.key.toLowerCase() === 'a') {
          e.preventDefault();
          setNodes((prev) => prev.map((n) => ({ ...n, selected: true })));
          return;
        }
        if (mod && e.key.toLowerCase() === 'd' && selectedNode) {
          e.preventDefault();
          duplicateSelectedNode();
          return;
        }

        // Single-letter tool shortcuts (when no modifier key held)
        if (!mod && !e.altKey) {
          const k = e.key.toLowerCase();
          if (k === 'h') {
            setArmedShapeId(null);
            setActiveTool('hand');
            return;
          }
          if (k === 'v') {
            setArmedShapeId(null);
            setActiveTool('select');
            return;
          }
          if (k === 'p') {
            setArmedShapeId(null);
            setActiveTool('draw');
            return;
          }
          if (k === 't') {
            setArmedShapeId(null);
            setActiveTool('text');
            return;
          }
          if (k === 'f') {
            setArmedShapeId(null);
            setActiveTool('frame');
            return;
          }
          if (k === 'e') {
            setArmedShapeId(null);
            setActiveTool('eraser');
            return;
          }
          if (k === 'i') {
            imageInputRef.current?.click();
            return;
          }
          if (k === 'k') {
            setInkModalOpen(true);
            return;
          }
        }

        if (
          selectedNode &&
          !selectedNode.data.locked &&
          (e.key === 'Enter' || e.key === 'F2') &&
          !mod &&
          !e.altKey
        ) {
          e.preventDefault();
          window.dispatchEvent(
            new CustomEvent('voxmind:edit-diagram-node', {
              detail: { nodeId: selectedNode.id },
            }),
          );
          return;
        }
        if (
          selectedEdge &&
          !(selectedEdge.data as { locked?: boolean } | undefined)?.locked &&
          (e.key === 'Enter' || e.key === 'F2') &&
          !mod &&
          !e.altKey
        ) {
          e.preventDefault();
          window.dispatchEvent(
            new CustomEvent('voxmind:edit-diagram-edge', {
              detail: { edgeId: selectedEdge.id },
            }),
          );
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

      const onKeyUp = (e: KeyboardEvent) => {
        if (e.key === 'Control' || e.key === ' ' || !e.ctrlKey) {
          if (e.key === 'Control' || e.key === ' ') {
            setTempHandActive(false);
          }
        }
      };

      const onBlur = () => setTempHandActive(false);

      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      window.addEventListener('blur', onBlur);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
        window.removeEventListener('blur', onBlur);
      };
    }, [
      deleteSelectedNode,
      duplicateSelectedNode,
      handleRedo,
      handleUndo,
      selectedEdge,
      selectedNode,
      setNodes,
      updateSelectedNodeRect,
    ]);

    // -----------------------------------------------------------------------
    // Drag Undo Snapshot & Interactive Frame Grouping / Detachment
    // -----------------------------------------------------------------------
    const handleNodeDragStart = useCallback(
      (_event: unknown, dragged: DiagramRFNode) => {
        dragStartSnapshotRef.current = {
          snapshot: {
            nodes: fromReactFlowNodes(nodesRef.current),
            edges: fromReactFlowEdges(edgesRef.current),
            direction: directionRef.current,
          },
          nodeId: dragged.id,
          x: dragged.position.x,
          y: dragged.position.y,
        };
      },
      [],
    );

    const handleNodeDragStop = useCallback(
      (_event: unknown, dragged: DiagramRFNode) => {
        const startInfo = dragStartSnapshotRef.current;
        dragStartSnapshotRef.current = null;
        if (
          startInfo &&
          startInfo.nodeId === dragged.id &&
          (Math.abs(dragged.position.x - startInfo.x) > 1 ||
            Math.abs(dragged.position.y - startInfo.y) > 1)
        ) {
          pastRef.current.push(startInfo.snapshot);
          if (pastRef.current.length > 45) pastRef.current.shift();
          futureRef.current = [];
          setHistoryCounts({
            undo: pastRef.current.length,
            redo: 0,
          });
        }

        if (dragged.data.shapeId === 'core.frame') return;
        const frames = nodesRef.current.filter(
          (n) => n.data.shapeId === 'core.frame' && n.id !== dragged.id,
        );
        if (frames.length === 0 && !dragged.parentId) return;

        const byId = new Map(nodesRef.current.map((n) => [n.id, n]));
        const latestDragged = byId.get(dragged.id) ?? dragged;
        const dragAbs = getAbsoluteNodeRect(latestDragged, byId);
        const cx = dragAbs.x + dragAbs.width / 2;
        const cy = dragAbs.y + dragAbs.height / 2;

        // Check if center sits inside any Frame
        let targetFrame: DiagramRFNode | undefined;
        for (let i = frames.length - 1; i >= 0; i--) {
          const fr = frames[i];
          const frAbs = getAbsoluteNodeRect(fr, byId);
          if (
            cx >= frAbs.x &&
            cx <= frAbs.x + frAbs.width &&
            cy >= frAbs.y &&
            cy <= frAbs.y + frAbs.height
          ) {
            targetFrame = fr;
            break;
          }
        }

        if (targetFrame && latestDragged.parentId !== targetFrame.id) {
          const frAbs = getAbsoluteNodeRect(targetFrame, byId);
          setNodes((prev) =>
            sortNodesParentsFirst(
              prev.map((n) =>
                n.id === latestDragged.id
                  ? {
                      ...n,
                      parentId: targetFrame!.id,
                      position: {
                        x: Math.round(dragAbs.x - frAbs.x),
                        y: Math.round(dragAbs.y - frAbs.y),
                      },
                    }
                  : n,
              ),
            ),
          );
          onDirtyChange();
        } else if (!targetFrame && latestDragged.parentId) {
          setNodes((prev) =>
            sortNodesParentsFirst(
              prev.map((n) => {
                if (n.id !== latestDragged.id) return n;
                const detached = {
                  ...n,
                  position: { x: Math.round(dragAbs.x), y: Math.round(dragAbs.y) },
                };
                delete detached.parentId;
                return detached;
              }),
            ),
          );
          onDirtyChange();
        }
      },
      [onDirtyChange, setNodes],
    );

    // -----------------------------------------------------------------------
    // Overlay Pointer Interactions (Place-Drag, Freehand Draw, Text, Frame, Eraser Sweep)
    // -----------------------------------------------------------------------
    const toLocalScreenPoint = (clientX: number, clientY: number): InkPoint => {
      const rect = wrapperRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return { x: clientX - rect.left, y: clientY - rect.top };
    };

    const sweepEraseAt = useCallback(
      (clientX: number, clientY: number) => {
        const flowPt = reactFlow.screenToFlowPosition({ x: clientX, y: clientY });
        const byId = new Map(nodes.map((n) => [n.id, n]));
        let changedNodeMarks = false;
        for (const n of nodes) {
          if (n.data.locked || eraserNodeIdsRef.current.has(n.id)) continue;
          const r = getAbsoluteNodeRect(n, byId);
          // For Frames, match only the header bar or border strip so sweeping inside deletes children cleanly
          if (n.data.shapeId === 'core.frame') {
            const onBorder =
              flowPt.x >= r.x - 8 &&
              flowPt.x <= r.x + r.width + 8 &&
              flowPt.y >= r.y - 26 &&
              flowPt.y <= r.y + r.height + 8 &&
              (flowPt.y <= r.y + 12 ||
                flowPt.y >= r.y + r.height - 12 ||
                flowPt.x <= r.x + 12 ||
                flowPt.x >= r.x + r.width - 12);
            if (onBorder) {
              eraserNodeIdsRef.current.add(n.id);
              changedNodeMarks = true;
            }
            continue;
          }
          if (
            flowPt.x >= r.x - 6 &&
            flowPt.x <= r.x + r.width + 6 &&
            flowPt.y >= r.y - 6 &&
            flowPt.y <= r.y + r.height + 6
          ) {
            eraserNodeIdsRef.current.add(n.id);
            changedNodeMarks = true;
          }
        }
        if (changedNodeMarks) {
          const marked = eraserNodeIdsRef.current;
          setNodes((prev) =>
            prev.map((n) =>
              marked.has(n.id) && !n.data.eraserMarked
                ? { ...n, data: { ...n.data, eraserMarked: true } }
                : n,
            ),
          );
        }

        // Hit-test curved/step/straight SVG edges underneath the transparent overlay
        if (typeof document !== 'undefined') {
          const hitEls = document.elementsFromPoint(clientX, clientY);
          let changedEdgeMarks = false;
          for (const el of hitEls) {
            const edgeEl = (el as Element).closest?.('.react-flow__edge');
            const eid = edgeEl?.getAttribute('data-id');
            if (eid && !eraserEdgeIdsRef.current.has(eid)) {
              const targetEdge = edges.find((e) => e.id === eid);
              if (!(targetEdge?.data as { locked?: boolean } | undefined)?.locked) {
                eraserEdgeIdsRef.current.add(eid);
                changedEdgeMarks = true;
              }
            }
          }
          if (changedEdgeMarks) {
            const markedEdges = eraserEdgeIdsRef.current;
            setEdges((prev) =>
              prev.map((e) =>
                markedEdges.has(e.id)
                  ? {
                      ...e,
                      style: { ...(e.style ?? {}), stroke: '#94a3b8', strokeWidth: 3, opacity: 0.28 },
                    }
                  : e,
              ),
            );
          }
        }
      },
      [edges, nodes, reactFlow, setEdges, setNodes],
    );

    const handleOverlayPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      setQuickInsertMenu(null);
      const screenPt = toLocalScreenPoint(e.clientX, e.clientY);
      const flowPt = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY });

      if (effectiveTool === 'draw') {
        setLiveFreehand([screenPt]);
        return;
      }
      if (effectiveTool === 'eraser') {
        eraserActiveRef.current = true;
        eraserNodeIdsRef.current.clear();
        eraserEdgeIdsRef.current.clear();
        preEraseSnapshotRef.current = { nodes: nodesRef.current, edges: edgesRef.current };
        setEraserScreenTrail([{ x: screenPt.x, y: screenPt.y, t: performance.now() }]);
        sweepEraseAt(e.clientX, e.clientY);
        return;
      }
      if (effectiveTool === 'place' || effectiveTool === 'text' || effectiveTool === 'frame') {
        setDragBox({
          startScreen: screenPt,
          currScreen: screenPt,
          startFlow: flowPt,
          currFlow: flowPt,
        });
      }
    };

    const handleOverlayPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
      const screenPt = toLocalScreenPoint(e.clientX, e.clientY);
      if (effectiveTool === 'draw' && liveFreehand) {
        const last = liveFreehand[liveFreehand.length - 1];
        if (!last || Math.hypot(screenPt.x - last.x, screenPt.y - last.y) >= 1.5) {
          setLiveFreehand((curr) => (curr ? [...curr, screenPt] : [screenPt]));
        }
        return;
      }
      if (effectiveTool === 'eraser' && eraserActiveRef.current) {
        const now = performance.now();
        setEraserScreenTrail((curr) => [
          ...curr.filter((p) => now - p.t < 220).slice(-24),
          { x: screenPt.x, y: screenPt.y, t: now },
        ]);
        sweepEraseAt(e.clientX, e.clientY);
        return;
      }
      if (dragBox) {
        const rawFlow = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
        let nextFlow = rawFlow;
        let nextScreen = screenPt;
        if (e.shiftKey) {
          const dx = rawFlow.x - dragBox.startFlow.x;
          const dy = rawFlow.y - dragBox.startFlow.y;
          const side = Math.max(Math.abs(dx), Math.abs(dy));
          nextFlow = {
            x: dragBox.startFlow.x + (dx >= 0 ? side : -side),
            y: dragBox.startFlow.y + (dy >= 0 ? side : -side),
          };
          const sdx = screenPt.x - dragBox.startScreen.x;
          const sdy = screenPt.y - dragBox.startScreen.y;
          const sSide = Math.max(Math.abs(sdx), Math.abs(sdy));
          nextScreen = {
            x: dragBox.startScreen.x + (sdx >= 0 ? sSide : -sSide),
            y: dragBox.startScreen.y + (sdy >= 0 ? sSide : -sSide),
          };
        }
        setDragBox((prev) =>
          prev ? { ...prev, currScreen: nextScreen, currFlow: nextFlow } : null,
        );
      }
    };

    const finishOverlayPointer = (clientX: number, clientY: number) => {
      if (effectiveTool === 'draw' && liveFreehand) {
        const stroke = liveFreehand;
        setLiveFreehand(null);
        const wrapRect = wrapperRef.current?.getBoundingClientRect();
        const ox = wrapRect?.left ?? 0;
        const oy = wrapRect?.top ?? 0;
        const flowPts = stroke.map((sp) =>
          reactFlow.screenToFlowPosition(
            { x: ox + sp.x, y: oy + sp.y },
            { snapToGrid: false },
          ),
        );
        if (flowPts.length >= 2) {
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const p of flowPts) {
            if (p.x < minX) minX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.x > maxX) maxX = p.x;
            if (p.y > maxY) maxY = p.y;
          }
          const zoom = Math.max(0.05, reactFlow.getZoom());
          const strokeFlow = drawStrokeWidth / zoom;
          const pad = Math.max(strokeFlow * 1.5, 4 / zoom);
          const round3 = (v: number) => Math.round(v * 1000) / 1000;
          const w = Math.max(strokeFlow * 3, round3(maxX - minX + pad * 2));
          const h = Math.max(strokeFlow * 3, round3(maxY - minY + pad * 2));

          // Preserve exact coordinates inside a high-res viewBox so freehand strokes
          // never quantize or reshape at any zoom level (5% - 16,000%).
          const vbW = 1000;
          const vbH = Math.max(1, Math.round(1000 * (h / w)));
          const sx = vbW / w;
          const sy = vbH / h;
          const localPts = flowPts.map((p) => ({
            x: (p.x - minX + pad) * sx,
            y: (p.y - minY + pad) * sy,
          }));
          const vbStrokeW = Math.max(
            0.5,
            Math.round(strokeFlow * sx * 100) / 100,
          );
          const pathD = pointsToSmoothSvgPath(localPts);
          const svgBody = `<path d="${pathD}" fill="none" stroke="var(--vm-node-stroke, currentColor)" stroke-width="${vbStrokeW}" stroke-linecap="round" stroke-linejoin="round" />`;
          const id = `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
          insertNodeSpec({
            id,
            label: '',
            subtitle: '',
            shape: 'note',
            shape_id: 'core.freehand',
            color: 'slate',
            width: w,
            height: h,
            custom_svg: svgBody,
            custom_viewbox: `0 0 ${vbW} ${vbH}`,
            style_props: {
              strokeColor: drawStrokeColor,
              strokeWidth: drawStrokeWidth,
              fillEnabled: false,
            },
            position: { x: round3(minX - pad), y: round3(minY - pad) },
          });
        }
        return;
      }

      if (effectiveTool === 'eraser' && eraserActiveRef.current) {
        eraserActiveRef.current = false;
        const remNodes = new Set(eraserNodeIdsRef.current);
        const remEdges = new Set(eraserEdgeIdsRef.current);
        eraserNodeIdsRef.current.clear();
        eraserEdgeIdsRef.current.clear();
        const snap = preEraseSnapshotRef.current;
        preEraseSnapshotRef.current = null;
        if (remNodes.size > 0 || remEdges.size > 0) {
          const cleanPrevNodes = snap?.nodes ?? nodesRef.current;
          const cleanPrevEdges = snap?.edges ?? edgesRef.current;
          pushUndoSnapshot(cleanPrevNodes, cleanPrevEdges, directionRef.current);
          const prevById = new Map(cleanPrevNodes.map((n) => [n.id, n]));
          setNodes(
            detachDeletedParentFrames(
              cleanPrevNodes.filter((n) => !remNodes.has(n.id)),
              remNodes,
              prevById,
            ),
          );
          setEdges(
            cleanPrevEdges.filter(
              (ed) =>
                !remEdges.has(ed.id) &&
                !remNodes.has(ed.source) &&
                !remNodes.has(ed.target),
            ),
          );
          onDirtyChange();
        }
        return;
      }

      if (dragBox) {
        const box = dragBox;
        setDragBox(null);
        const screenDist = Math.hypot(
          box.currScreen.x - box.startScreen.x,
          box.currScreen.y - box.startScreen.y,
        );
        const minFx = Math.min(box.startFlow.x, box.currFlow.x);
        const minFy = Math.min(box.startFlow.y, box.currFlow.y);
        const dragW = Math.abs(box.currFlow.x - box.startFlow.x);
        const dragH = Math.abs(box.currFlow.y - box.startFlow.y);

        if (effectiveTool === 'place' && armedShapeId) {
          const customItem = getCustomShape(armedShapeId);
          const def = customItem
            ? customShapeToDefinition(customItem)
            : getShapeDefinition(armedShapeId);
          const defW = def?.defaultWidth ?? 160;
          const defH = def?.defaultHeight ?? 90;
          if (screenDist < 10) {
            void insertShapeAt(armedShapeId, {
              x: box.startFlow.x - defW / 2,
              y: box.startFlow.y - defH / 2,
            });
          } else if (isInteractiveLineShape(armedShapeId)) {
            void insertShapeAt(armedShapeId, undefined, {
              lineEndpoints: { start: box.startFlow, end: box.currFlow },
            });
          } else {
            void insertShapeAt(
              armedShapeId,
              { x: minFx, y: minFy },
              { size: { width: Math.max(40, dragW), height: Math.max(28, dragH) } },
            );
          }
          if (!toolLocked) {
            setArmedShapeId(null);
            setActiveTool('select');
          }
          return;
        }

        if (effectiveTool === 'text') {
          const w = screenDist < 10 ? 180 : Math.max(88, Math.round(dragW));
          const h = screenDist < 10 ? 44 : Math.max(32, Math.round(dragH));
          const pos =
            screenDist < 10
              ? { x: Math.round(box.startFlow.x - 32), y: Math.round(box.startFlow.y - 18) }
              : { x: Math.round(minFx), y: Math.round(minFy) };
          const id = `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
          insertNodeSpec(
            {
              id,
              label: '',
              subtitle: '',
              shape: 'note',
              shape_id: 'core.text',
              color: 'slate',
              width: w,
              height: h,
              position: pos,
            },
            { autoFocus: true },
          );
          if (!toolLocked) setActiveTool('select');
          return;
        }

        if (effectiveTool === 'frame') {
          const w = screenDist < 10 ? 380 : Math.max(160, Math.round(dragW));
          const h = screenDist < 10 ? 260 : Math.max(100, Math.round(dragH));
          const pos =
            screenDist < 10
              ? { x: Math.round(box.startFlow.x - w / 2), y: Math.round(box.startFlow.y - h / 2) }
              : { x: Math.round(minFx), y: Math.round(minFy) };
          const frameCount =
            nodes.filter((n) => n.data.shapeId === 'core.frame').length + 1;
          const frameId = `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;

          pushUndoSnapshot(nodes, edges, direction);
          const [frameRf] = attachNodeCallbacks(
            toReactFlowNodes([
              {
                id: frameId,
                label: `Frame ${frameCount}`,
                subtitle: '',
                shape: 'process',
                shape_id: 'core.frame',
                color: 'slate',
                width: w,
                height: h,
                z_index: -10,
                position: pos,
              },
            ]),
          );
          const byId = new Map(nodes.map((n) => [n.id, n]));
          setNodes((prev) =>
            sortNodesParentsFirst([
              frameRf,
              ...prev.map((n) => {
                if (n.id === frameId || n.data.shapeId === 'core.frame' || n.parentId) {
                  return { ...n, selected: false };
                }
                const abs = getAbsoluteNodeRect(n, byId);
                const cx = abs.x + abs.width / 2;
                const cy = abs.y + abs.height / 2;
                if (
                  cx >= pos.x &&
                  cx <= pos.x + w &&
                  cy >= pos.y &&
                  cy <= pos.y + h
                ) {
                  return {
                    ...n,
                    selected: false,
                    parentId: frameId,
                    position: {
                      x: Math.round(abs.x - pos.x),
                      y: Math.round(abs.y - pos.y),
                    },
                  };
                }
                return { ...n, selected: false };
              }),
            ]),
          );
          onDirtyChange();
          if (!toolLocked) setActiveTool('select');
        }
      }
      void clientX;
      void clientY;
    };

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

    // Extended shape pack lookup keyed by CORE_CATEGORIES title
    const shapePackByCategory = useMemo(() => {
      const m = new Map<string, DiagramPackMeta>();
      for (const row of manifest) {
        if (row.kind === 'shape' && row.targetCategory) {
          m.set(row.targetCategory, row);
        }
      }
      return m;
    }, [manifest]);

    const totalExtendedShapesCount = useMemo(
      () =>
        manifest
          .filter((row) => row.kind === 'shape')
          .reduce((acc, row) => acc + (row.count || 0), 0),
      [manifest],
    );

    const iconManifest = useMemo(
      () => manifest.filter((row) => row.kind !== 'shape'),
      [manifest],
    );

    // 13 Authoritative Shape Categories (Core + Extended Pack items merged on expand)
    const coreByCategory = useMemo(() => {
      const map = new Map<
        string,
        {
          coreItems: DiagramShapeDefinition[];
          items: DiagramShapeDefinition[];
          extCount: number;
          extPackId?: string;
          extLoaded: boolean;
          subcats: Array<[string, number]>;
        }
      >();
      for (const c of CORE_CATEGORIES) {
        const extMeta = shapePackByCategory.get(c);
        map.set(c, {
          coreItems: [],
          items: [],
          extCount: extMeta?.count ?? 0,
          extPackId: extMeta?.id,
          extLoaded: extMeta ? isPackLoaded(extMeta.id) : true,
          subcats: [],
        });
      }
      for (const s of CORE_SHAPES) {
        map.get(s.category)?.coreItems.push(s);
      }
      for (const entry of map.values()) {
        const extItems = entry.extPackId ? getPackShapeList(entry.extPackId) : [];
        entry.items = [...entry.coreItems, ...extItems];
        const subMap = new Map<string, number>();
        for (const s of entry.items) {
          const sub = s.subcategory || s.category;
          subMap.set(sub, (subMap.get(sub) ?? 0) + 1);
        }
        entry.subcats = [...subMap.entries()];
      }
      return map;
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [shapePackByCategory, registryVersion]);

    // 6 Pure Vendor & App Icon Libraries (`Icons` tab only)
    const enabledPackSections = useMemo(() => {
      const iconMetaById = new Map(iconManifest.map((m) => [m.id, m]));
      return enabledPackIds
        .map((packId) => {
          const meta = iconMetaById.get(packId);
          if (!meta) return null;
          const items = getPackShapeList(packId);
          const subcatMap = new Map<string, number>();
          for (const s of items) {
            const sub = s.subcategory || s.category;
            subcatMap.set(sub, (subcatMap.get(sub) ?? 0) + 1);
          }
          const subcats = [...subcatMap.entries()].sort((a, b) => b[1] - a[1]);
          return {
            packId,
            label: meta.label,
            count: meta.count ?? items.length,
            items,
            subcats,
          };
        })
        .filter((sec): sec is NonNullable<typeof sec> => Boolean(sec && (sec.count > 0 || sec.items.length > 0)));
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabledPackIds, iconManifest, registryVersion]);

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
      () => iconManifest.reduce((acc, row) => acc + (row.count || 0), 0),
      [iconManifest],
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
                Icons ({iconManifest.length || 6})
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
                    ? `Search ${(CORE_SHAPES.length + totalExtendedShapesCount).toLocaleString()} diagram shapes…`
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
                      const armed = armedShapeId === hit.id;
                      return (
                        <button
                          key={hit.id}
                          type="button"
                          draggable
                          onDragStart={(e) => handleDragStartShape(e, hit.id)}
                          onClick={() => armShapeForPlacement(hit.id)}
                          title={`Click to draw/place or drag onto canvas: ${hit.name} (${hit.category})`}
                          className={cn(
                            'group flex flex-col items-center gap-1 rounded-lg border p-1.5 text-center transition-colors',
                            armed
                              ? 'border-blue bg-blue-wash/65 ring-1 ring-blue/45'
                              : 'border-line bg-card hover:border-blue/60 hover:bg-blue-wash/35',
                          )}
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
                {/* Quick Ink Sketch CTA & Saved Custom Shapes */}
                <div className="overflow-hidden rounded-lg border border-blue/30 bg-blue-wash/25">
                  <div className="flex items-center justify-between gap-1.5 px-2.5 py-2">
                    <button
                      type="button"
                      onClick={() => toggleCategory('My Custom Shapes')}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11px] font-semibold text-ink"
                    >
                      <span className="truncate">My Custom Shapes</span>
                      <span className="text-[10px] text-muted">({customShapes.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setInkModalOpen(true)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-blue/40 bg-card px-2 py-0.5 text-[10px] font-semibold text-blue-ink hover:bg-blue-wash"
                    >
                      <PenTool className="size-2.5" aria-hidden="true" />
                      <span>Sketch</span>
                    </button>
                  </div>
                  {(expandedCats['My Custom Shapes'] || customShapes.length > 0) && customShapes.length > 0 && (
                    <div className="border-t border-line/50 bg-paper/45 p-2">
                      <div className="grid grid-cols-3 gap-1.5">
                        {customShapes.map((cs) => {
                          const def = customShapeToDefinition(cs);
                          const armed = armedShapeId === cs.id;
                          return (
                            <div
                              key={cs.id}
                              className={cn(
                                'group relative flex flex-col items-center rounded-lg border transition-colors',
                                armed
                                  ? 'border-blue bg-blue-wash/65 ring-1 ring-blue/45'
                                  : 'border-line/80 bg-card hover:border-blue/60 hover:bg-blue-wash/35',
                              )}
                            >
                              <button
                                type="button"
                                draggable
                                onDragStart={(e) => handleDragStartShape(e, cs.id)}
                                onClick={() => armShapeForPlacement(cs.id)}
                                title={`Click to draw/place or drag: ${cs.name}`}
                                className="flex w-full flex-col items-center gap-1 p-1.5 text-center"
                              >
                                <ShapeThumbnail
                                  shape={def}
                                  className="size-8 text-slate-500 dark:text-slate-300"
                                />
                                <span className="line-clamp-2 w-full text-[9.5px] leading-tight text-ink">
                                  {cs.name}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  deleteCustomShape(cs.id);
                                }}
                                aria-label={`Delete ${cs.name}`}
                                className="absolute right-0.5 top-0.5 hidden rounded p-0.5 text-muted hover:bg-coral-wash/60 hover:text-coral group-hover:block"
                              >
                                <X className="size-2.5" aria-hidden="true" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {CORE_CATEGORIES.map((category) => {
                  const group = coreByCategory.get(category);
                  const allInCat = group?.items ?? [];
                  const totalCatCount =
                    (group?.coreItems.length ?? 0) + (group?.extCount ?? 0);
                  const subcats = group?.subcats ?? [];
                  const expanded = Boolean(expandedCats[category]);
                  const q = groupFilterByKey[category] ?? '';
                  const activeSub = groupSubcatByKey[category] ?? 'ALL';
                  const filtered = filterShapesLocally(allInCat, q, activeSub);
                  const catLimit = packLimitByCat[category] ?? 60;
                  const visibleShapes = filtered.slice(0, catLimit);
                  return (
                    <div
                      key={category}
                      className="overflow-hidden rounded-lg border border-line/70 bg-card/70"
                    >
                      <button
                        type="button"
                        onClick={() => toggleCategory(category, group?.extPackId)}
                        className="flex w-full items-center justify-between gap-1.5 px-2.5 py-2 text-left text-[11px] font-semibold text-ink hover:bg-paper-alt/70"
                      >
                        <span className="truncate">{category}</span>
                        <span className="flex shrink-0 items-center gap-1 text-[10px] text-muted">
                          <span>{totalCatCount}</span>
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

                          {!group?.extLoaded && allInCat.length === 0 ? (
                            <p className="py-3 text-center text-[11px] text-muted">
                              Loading extended shapes…
                            </p>
                          ) : filtered.length === 0 ? (
                            <p className="py-3 text-center text-[10.5px] text-muted">
                              No matches in {category}.
                            </p>
                          ) : (
                            <>
                              <div className="grid grid-cols-3 gap-1.5">
                                {visibleShapes.map((shape) => {
                                  const armed = armedShapeId === shape.id;
                                  return (
                                    <button
                                      key={shape.id}
                                      type="button"
                                      draggable
                                      onDragStart={(e) => handleDragStartShape(e, shape.id)}
                                      onClick={() => armShapeForPlacement(shape.id)}
                                      title={`Click to drag-draw on canvas (or drag onto page): ${shape.name}`}
                                      className={cn(
                                        'flex flex-col items-center gap-1 rounded-lg border p-1.5 text-center transition-colors',
                                        armed
                                          ? 'border-blue bg-blue-wash/65 ring-1 ring-blue/45'
                                          : 'border-line/80 bg-card hover:border-blue/60 hover:bg-blue-wash/35',
                                      )}
                                    >
                                      <ShapeThumbnail
                                        shape={shape}
                                        className="size-8 text-slate-500 dark:text-slate-300"
                                      />
                                      <span className="line-clamp-2 w-full text-[9.5px] leading-tight text-ink">
                                        {shape.name.replace(/\s*\([^)]*\)$/, '')}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                              {filtered.length > catLimit && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPackLimitByCat((prev) => ({
                                      ...prev,
                                      [category]: catLimit + 90,
                                    }))
                                  }
                                  className="mt-2 w-full rounded-md border border-line bg-card py-1 text-[11px] font-semibold text-blue-ink hover:bg-blue-wash/40"
                                >
                                  Show more ({visibleShapes.length} / {filtered.length})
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
                                    {visible.map((shape) => {
                                      const armed = armedShapeId === shape.id;
                                      return (
                                        <button
                                          key={shape.id}
                                          type="button"
                                          draggable
                                          onDragStart={(e) =>
                                            handleDragStartShape(e, shape.id)
                                          }
                                          onClick={() => armShapeForPlacement(shape.id)}
                                          title={`Click to draw/place or drag: ${shape.name} · ${shape.subcategory || shape.category}`}
                                          className={cn(
                                            'flex flex-col items-center gap-1 rounded-lg border p-1.5 text-center transition-colors',
                                            armed
                                              ? 'border-blue bg-blue-wash/65 ring-1 ring-blue/45'
                                              : 'border-line/80 bg-card hover:border-blue/60 hover:bg-blue-wash/35',
                                          )}
                                        >
                                          <ShapeThumbnail
                                            shape={shape}
                                            className="size-8 text-ink"
                                          />
                                          <span className="line-clamp-2 w-full text-[9.5px] leading-tight text-ink">
                                            {shape.name}
                                          </span>
                                        </button>
                                      );
                                    })}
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
                <span>Manage Icon Packs ({enabledPackIds.filter((id) => iconManifest.some((m) => m.id === id)).length}/{iconManifest.length || 6})</span>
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
              <div
                aria-label="Canvas zoom controls"
                className="flex items-center overflow-hidden rounded-md border border-line bg-card"
              >
                <button
                  type="button"
                  onClick={() =>
                    void reactFlow.zoomTo(Math.max(0.05, currentZoom / 1.5), { duration: 140 })
                  }
                  title="Zoom Out (down to 5%)"
                  aria-label="Zoom out"
                  className="px-1.5 py-1 text-ink hover:bg-paper-alt"
                >
                  <ZoomOut className="size-3" aria-hidden="true" />
                </button>
                <select
                  aria-label="Zoom percentage"
                  value={
                    ZOOM_PRESETS.some((z) => Math.abs(z - currentZoom) < 0.005)
                      ? String(ZOOM_PRESETS.find((z) => Math.abs(z - currentZoom) < 0.005))
                      : '__custom__'
                  }
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (Number.isFinite(val) && val > 0) {
                      void reactFlow.zoomTo(val, { duration: 160 });
                    }
                  }}
                  className="bg-transparent px-1.5 py-1 text-[11px] font-semibold tabular-nums text-ink focus:outline-none"
                >
                  {!ZOOM_PRESETS.some((z) => Math.abs(z - currentZoom) < 0.005) && (
                    <option value="__custom__">{Math.round(currentZoom * 100)}%</option>
                  )}
                  {ZOOM_PRESETS.map((z) => (
                    <option key={z} value={String(z)} className="bg-card text-ink">
                      {Math.round(z * 100)}%
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() =>
                    void reactFlow.zoomTo(Math.min(MAX_CANVAS_ZOOM, currentZoom * 1.5), { duration: 140 })
                  }
                  title="Zoom In (up to 1,000%)"
                  aria-label="Zoom in"
                  className="px-1.5 py-1 text-ink hover:bg-paper-alt"
                >
                  <ZoomIn className="size-3" aria-hidden="true" />
                </button>
              </div>
              <button
                type="button"
                onClick={() => void reactFlow.fitView({ padding: 0.2, duration: 250 })}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-card px-2 py-1 text-[11px] font-medium text-ink hover:border-blue/40"
              >
                <Maximize2 className="size-3" aria-hidden="true" />
                <span>Fit View</span>
              </button>

              {/* Background Settings Popover */}
              <div ref={bgMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setBgMenuOpen((v) => !v)}
                  aria-expanded={bgMenuOpen}
                  title="Canvas & Export Background Settings"
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
                    bgMenuOpen
                      ? 'border-blue bg-blue-wash/55 text-blue-ink'
                      : 'border-line bg-card text-ink hover:border-blue/40',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'size-3 rounded-[3px] border border-line',
                      !canvasBg.enabled &&
                        'bg-[linear-gradient(45deg,#cbd5e1_25%,transparent_25%,transparent_75%,#cbd5e1_75%),linear-gradient(45deg,#cbd5e1_25%,transparent_25%,transparent_75%,#cbd5e1_75%)] bg-[length:6px_6px] bg-[position:0_0,3px_3px]',
                    )}
                    style={
                      canvasBg.enabled
                        ? { backgroundColor: effectiveBg.surfaceColor }
                        : undefined
                    }
                  />
                  <Palette className="size-3 text-muted" aria-hidden="true" />
                  <span>
                    {!canvasBg.enabled
                      ? 'BG: Clear'
                      : canvasBg.mode === 'solid'
                        ? 'BG: Solid'
                        : 'BG: Grid'}
                  </span>
                </button>

                {bgMenuOpen && (
                  <div className="vm-floating-ui absolute right-0 top-full z-50 mt-1.5 w-64 rounded-xl border border-line bg-card p-3 shadow-xl">
                    <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-line/70">
                      <div>
                        <p className="text-[11.5px] font-bold text-ink">
                          Canvas Background
                        </p>
                        <p className="text-[10px] text-muted">
                          Applied on canvas, PNG, SVG &amp; .voxdiagram
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={canvasBg.enabled}
                        onClick={() =>
                          updateCanvasBg((prev) => ({
                            ...prev,
                            enabled: !prev.enabled,
                          }))
                        }
                        className={cn(
                          'relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors',
                          canvasBg.enabled
                            ? 'border-blue bg-blue'
                            : 'border-line bg-paper-alt',
                        )}
                      >
                        <span
                          className={cn(
                            'inline-block size-3.5 rounded-full bg-white shadow transition-transform',
                            canvasBg.enabled ? 'translate-x-4' : 'translate-x-0.5',
                          )}
                        />
                      </button>
                    </div>

                    {!canvasBg.enabled ? (
                      <div className="mt-2.5 rounded-lg border border-dashed border-line bg-paper-alt/60 p-2 text-[10.5px] leading-snug text-muted">
                        Background is <strong className="text-ink">Clear / Transparent</strong>. Downloaded PNG, SVG, and copied images will have no background fill or grid.
                      </div>
                    ) : (
                      <div className="mt-2.5 space-y-2.5">
                        <div>
                          <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-muted">
                            Style
                          </span>
                          <div className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-paper-alt p-0.5">
                            <button
                              type="button"
                              onClick={() =>
                                updateCanvasBg((prev) => ({ ...prev, mode: 'grid' }))
                              }
                              className={cn(
                                'rounded-md px-2 py-1 text-[11px] font-semibold transition-colors',
                                canvasBg.mode === 'grid'
                                  ? 'bg-card text-blue-ink shadow-xs'
                                  : 'text-muted hover:text-ink',
                              )}
                            >
                              4×4 Grid
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateCanvasBg((prev) => ({ ...prev, mode: 'solid' }))
                              }
                              className={cn(
                                'rounded-md px-2 py-1 text-[11px] font-semibold transition-colors',
                                canvasBg.mode === 'solid'
                                  ? 'bg-card text-blue-ink shadow-xs'
                                  : 'text-muted hover:text-ink',
                              )}
                            >
                              Solid Color
                            </button>
                          </div>
                        </div>

                        <div>
                          <div className="mb-1 flex items-center justify-between">
                            <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">
                              Background Color
                            </span>
                            <span className="font-mono text-[10px] text-muted">
                              {canvasBg.color ? canvasBg.color.toUpperCase() : 'Auto'}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {CANVAS_BG_PRESETS.map((preset) => {
                              const active =
                                (preset.color ?? undefined) ===
                                (canvasBg.color?.trim() || undefined);
                              return (
                                <button
                                  key={preset.id}
                                  type="button"
                                  title={preset.label}
                                  onClick={() =>
                                    updateCanvasBg((prev) => ({
                                      ...prev,
                                      color: preset.color,
                                    }))
                                  }
                                  className={cn(
                                    'relative flex size-6 items-center justify-center rounded-md border text-[9px] font-bold transition-transform hover:scale-105',
                                    active
                                      ? 'border-blue ring-2 ring-blue/40'
                                      : 'border-line',
                                  )}
                                  style={{
                                    backgroundColor:
                                      preset.swatch === 'auto'
                                        ? isDark
                                          ? '#0f141b'
                                          : '#fffdf7'
                                        : preset.swatch,
                                    color:
                                      preset.id === 'slate-dark' ||
                                      preset.id === 'midnight' ||
                                      (preset.swatch === 'auto' && isDark)
                                        ? '#e8edf4'
                                        : '#2a2a32',
                                  }}
                                >
                                  {preset.swatch === 'auto' ? 'A' : active ? <Check className="size-3" /> : null}
                                </button>
                              );
                            })}
                            <label
                              title="Pick custom background color"
                              className="relative flex size-6 cursor-pointer items-center justify-center overflow-hidden rounded-md border border-dashed border-blue/60 bg-paper-alt hover:scale-105"
                            >
                              <input
                                type="color"
                                aria-label="Custom background color"
                                value={canvasBg.color || effectiveBg.surfaceColor}
                                onChange={(e) =>
                                  updateCanvasBg((prev) => ({
                                    ...prev,
                                    color: e.target.value,
                                  }))
                                }
                                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                              />
                              <span
                                className="size-3.5 rounded-sm border border-line/70"
                                style={{
                                  background:
                                    'conic-gradient(red, yellow, lime, aqua, blue, magenta, red)',
                                }}
                              />
                            </label>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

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

          {/* Interactive Flow Surface + Floating Canvas Tool Dock */}
          <div
            ref={wrapperRef}
            onDragOver={handleCanvasDragOver}
            onDrop={handleCanvasDrop}
            onDragStart={(e) => {
              const target = e.target as HTMLElement | null;
              if (!target?.closest('[draggable="true"]')) {
                e.preventDefault();
              }
            }}
            onMouseDownCapture={(e) => {
              if (
                e.button === 0 &&
                effectiveTool === 'select' &&
                !tempHandActive &&
                !e.ctrlKey &&
                !e.altKey
              ) {
                const target = e.target as HTMLElement | null;
                if (target?.classList?.contains('react-flow__pane')) {
                  window.getSelection()?.removeAllRanges();
                  e.preventDefault();
                }
              }
            }}
            onPointerDownCapture={(e) => {
              if (e.button === 0 && !e.altKey && (tempHandActive || e.ctrlKey)) {
                const target = e.target as HTMLElement | null;
                if (
                  target?.closest(
                    'button, input, textarea, select, [role="menu"], .react-flow__controls, .react-flow__minimap, .vm-floating-ui',
                  )
                ) {
                  return;
                }
                e.preventDefault();
                e.stopPropagation();
                const startVp = reactFlow.getViewport();
                const startX = e.clientX;
                const startY = e.clientY;
                setIsTempPanning(true);

                const onPanMove = (ev: PointerEvent) => {
                  void reactFlow.setViewport({
                    x: startVp.x + (ev.clientX - startX),
                    y: startVp.y + (ev.clientY - startY),
                    zoom: startVp.zoom,
                  });
                };
                const onPanEnd = () => {
                  setIsTempPanning(false);
                  window.removeEventListener('pointermove', onPanMove);
                  window.removeEventListener('pointerup', onPanEnd);
                  window.removeEventListener('pointercancel', onPanEnd);
                };
                window.addEventListener('pointermove', onPanMove);
                window.addEventListener('pointerup', onPanEnd);
                window.addEventListener('pointercancel', onPanEnd);
              }
            }}
            onPointerDown={(e) => {
              if (!(e.target as HTMLElement).closest('[data-quick-insert]')) {
                setQuickInsertMenu(null);
              }
            }}
            onDoubleClick={(e) => {
              if (effectiveTool === 'draw' || effectiveTool === 'eraser') return;
              const target = e.target as HTMLElement;
              if (
                target.closest(
                  '.react-flow__node, .react-flow__edge, .react-flow__controls, .react-flow__minimap, [data-quick-insert], [role="toolbar"]',
                )
              ) {
                return;
              }
              const rect = wrapperRef.current?.getBoundingClientRect();
              if (!rect) return;
              const flowPos = reactFlow.screenToFlowPosition({
                x: e.clientX,
                y: e.clientY,
              });
              setQuickInsertMenu({
                screenX: Math.max(12, Math.min(rect.width - 245, e.clientX - rect.left)),
                screenY: Math.max(56, Math.min(rect.height - 230, e.clientY - rect.top)),
                flowPos,
              });
            }}
            style={{
              ...(canvasBg.enabled && canvasBg.color
                ? (effectiveBg.isDarkCanvas
                    ? CANVAS_DARK_TOKEN_OVERRIDES
                    : CANVAS_LIGHT_TOKEN_OVERRIDES)
                : {}),
              ...(canvasBg.enabled
                ? { backgroundColor: effectiveBg.surfaceColor }
                : {}),
            }}
            className={cn(
              'vm-canvas-root relative min-h-0 flex-1 select-none',
              !canvasBg.enabled && 'vm-canvas-transparent',
              (effectiveTool === 'hand' || tempHandActive) &&
                !isTempPanning &&
                'vm-canvas-hand cursor-grab',
              isTempPanning && 'vm-canvas-hand cursor-grabbing',
              effectiveTool === 'select' && !tempHandActive && 'vm-canvas-select',
              isConnecting && 'vm-canvas-connecting',
              Boolean(selectedEdge) && 'vm-edge-selected',
            )}
          >
            {/* Hidden image file picker for Image (I) tool */}
            <input
              ref={imageInputRef}
              type="file"
              accept="image/*"
              onChange={handleImageInputChange}
              className="hidden"
            />

            {/* Floating Top-Center Canvas Tool Dock (Excalidraw-inspired tools natively on Structured Canvas) */}
            <div className="vm-floating-ui pointer-events-none absolute left-1/2 top-2.5 z-30 flex -translate-x-1/2 flex-col items-center gap-1.5">
              <div
                role="toolbar"
                aria-label="Canvas drawing and editing tools"
                className="pointer-events-auto flex flex-wrap items-center gap-1 rounded-2xl border border-line bg-card/95 px-2 py-1.5 shadow-lg backdrop-blur-sm"
              >
                <button
                  type="button"
                  onClick={() => {
                    setArmedShapeId(null);
                    setActiveTool('hand');
                  }}
                  title="Hand Tool (H) — Drag to pan canvas (or hold Ctrl / Space anytime)"
                  className={cn(
                    'inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
                    effectiveTool === 'hand'
                      ? 'bg-blue-wash text-blue-ink ring-1 ring-blue/40'
                      : 'text-muted hover:bg-paper-alt hover:text-ink',
                  )}
                >
                  <Hand className="size-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Hand</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setArmedShapeId(null);
                    setActiveTool('select');
                  }}
                  title="Select Tool (V) — Default marquee box & pointer selection tool"
                  className={cn(
                    'inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
                    effectiveTool === 'select'
                      ? 'bg-blue-wash text-blue-ink ring-1 ring-blue/40'
                      : 'text-muted hover:bg-paper-alt hover:text-ink',
                  )}
                >
                  <MousePointer className="size-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Select</span>
                </button>

                <div className="mx-0.5 h-5 w-px bg-line" aria-hidden="true" />

                <button
                  type="button"
                  onClick={() => {
                    setArmedShapeId(null);
                    setActiveTool('draw');
                  }}
                  title="Draw Tool (P) — Freehand pen stroke directly on canvas"
                  className={cn(
                    'inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
                    effectiveTool === 'draw'
                      ? 'bg-blue-wash text-blue-ink ring-1 ring-blue/40'
                      : 'text-muted hover:bg-paper-alt hover:text-ink',
                  )}
                >
                  <PenTool className="size-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Draw</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setArmedShapeId(null);
                    setActiveTool('text');
                  }}
                  title="Text Tool (T) — Click or drag to type standalone labels"
                  className={cn(
                    'inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
                    effectiveTool === 'text'
                      ? 'bg-blue-wash text-blue-ink ring-1 ring-blue/40'
                      : 'text-muted hover:bg-paper-alt hover:text-ink',
                  )}
                >
                  <Type className="size-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Text</span>
                </button>

                <button
                  type="button"
                  onClick={() => imageInputRef.current?.click()}
                  title="Insert Image (I) — Upload PNG/JPG/SVG or paste with Ctrl+V"
                  className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-semibold text-muted transition-colors hover:bg-paper-alt hover:text-ink"
                >
                  <ImagePlus className="size-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Image</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setArmedShapeId(null);
                    setActiveTool('frame');
                  }}
                  title="Frame Tool (F) — Drag a container frame that groups shapes inside it"
                  className={cn(
                    'inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
                    effectiveTool === 'frame'
                      ? 'bg-blue-wash text-blue-ink ring-1 ring-blue/40'
                      : 'text-muted hover:bg-paper-alt hover:text-ink',
                  )}
                >
                  <BoxSelect className="size-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Frame</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setArmedShapeId(null);
                    setActiveTool('eraser');
                  }}
                  title="Eraser Tool (E) — Click or sweep across shapes, strokes, and lines to erase"
                  className={cn(
                    'inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
                    effectiveTool === 'eraser'
                      ? 'bg-coral-wash text-coral-ink ring-1 ring-coral/50'
                      : 'text-muted hover:bg-paper-alt hover:text-ink',
                  )}
                >
                  <Eraser className="size-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Eraser</span>
                </button>

                <div className="mx-0.5 h-5 w-px bg-line" aria-hidden="true" />

                <button
                  type="button"
                  onClick={() => setInkModalOpen(true)}
                  title="Ink to Shape Pad (K) — Sketch a rough symbol and convert it into a crisp diagram shape"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-blue/35 bg-blue-wash/75 px-2.5 py-1.5 text-[11px] font-bold text-blue-ink transition-colors hover:bg-blue-wash"
                >
                  <Sparkles className="size-3.5" aria-hidden="true" />
                  <span>Ink to Shape</span>
                </button>

                <button
                  type="button"
                  onClick={() => setToolLocked((v) => !v)}
                  aria-pressed={toolLocked}
                  title={
                    toolLocked
                      ? 'Keep Tool Active (ON) — stays in Shape / Text / Frame mode for multiple placements. Click to auto-return to Select after each placement.'
                      : 'Keep Tool Active (OFF) — automatically returns to Select after placing a shape, text, or frame. Click to keep placing multiple items.'
                  }
                  className={cn(
                    'inline-flex items-center gap-1 rounded-xl px-2 py-1.5 text-[11px] font-semibold transition-colors',
                    toolLocked
                      ? 'bg-blue-wash text-blue-ink ring-1 ring-blue/45'
                      : 'text-muted hover:bg-paper-alt hover:text-ink',
                  )}
                >
                  <Repeat className="size-3.5" aria-hidden="true" />
                  <span className="hidden md:inline">Keep Tool</span>
                </button>
              </div>

              {/* Contextual Sub-Bar (Armed Shape / Pen Options / Temp Pan) */}
              {tempHandActive && activeTool !== 'hand' ? (
                <div className="pointer-events-auto rounded-full border border-blue/40 bg-card/95 px-3 py-1 text-[10.5px] font-semibold text-blue-ink shadow-sm">
                  Temporary Hand Pan — release Ctrl / Space to resume
                </div>
              ) : effectiveTool === 'place' && armedShapeId ? (
                <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-blue/45 bg-card/95 px-3 py-1 text-[10.5px] shadow-sm">
                  <span className="font-semibold text-blue-ink">
                    Placing:{' '}
                    {(
                      getCustomShape(armedShapeId)?.name ??
                      getShapeDefinition(armedShapeId)?.name ??
                      armedShapeId
                    ).replace(/\s*\([^)]*\)$/, '')}
                  </span>
                  <span className="text-muted">
                    Left-drag on canvas to size (or click to drop) · Esc to cancel
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setArmedShapeId(null);
                      setActiveTool('select');
                    }}
                    className="rounded p-0.5 text-muted hover:text-ink"
                    aria-label="Cancel shape placement"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </div>
              ) : effectiveTool === 'draw' ? (
                <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-line bg-card/95 px-3 py-1 text-[10.5px] shadow-sm">
                  <span className="font-semibold text-ink">Freehand Pen:</span>
                  <input
                    type="color"
                    aria-label="Pen stroke color"
                    value={drawStrokeColor}
                    onChange={(e) => setDrawStrokeColor(e.target.value)}
                    className="h-4 w-6 cursor-pointer rounded border border-line bg-transparent p-0"
                  />
                  {[2, 3, 5].map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setDrawStrokeWidth(w)}
                      className={cn(
                        'rounded px-1.5 py-0.5 text-[10px] font-semibold',
                        drawStrokeWidth === w
                          ? 'bg-blue-wash text-blue-ink'
                          : 'text-muted hover:text-ink',
                      )}
                    >
                      {w === 2 ? 'Thin' : w === 3 ? 'Med' : 'Bold'}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setInkModalOpen(true)}
                    className="rounded border border-blue/35 bg-blue-wash/50 px-2 py-0.5 text-[10px] font-semibold text-blue-ink hover:bg-blue-wash"
                  >
                    Sketch Sharp Shape
                  </button>
                </div>
              ) : null}
            </div>

            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={NODE_TYPES}
              edgeTypes={EDGE_TYPES}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onNodeDragStart={handleNodeDragStart}
              onNodeDragStop={handleNodeDragStop}
              onConnect={onConnect}
              onReconnect={onReconnect}
              edgesReconnectable
              elevateEdgesOnSelect
              reconnectRadius={14}
              onReconnectStart={() => setIsConnecting(true)}
              onReconnectEnd={() => setIsConnecting(false)}
              onConnectStart={() => setIsConnecting(true)}
              onConnectEnd={() => setIsConnecting(false)}
              onEdgeDoubleClick={(e, edge) => {
                if ((edge.data as { locked?: boolean } | undefined)?.locked) return;
                const flowPos = reactFlow.screenToFlowPosition({
                  x: e.clientX,
                  y: e.clientY,
                });
                window.dispatchEvent(
                  new CustomEvent('voxmind:edit-diagram-edge', {
                    detail: { edgeId: edge.id, flowPos },
                  }),
                );
              }}
              onNodeContextMenu={(e, node) => {
                e.preventDefault();
                setQuickInsertMenu(null);
                setNodes((prev) =>
                  prev.map((n) => ({ ...n, selected: n.id === node.id })),
                );
                setEdges((prev) =>
                  prev.some((ed) => ed.selected)
                    ? prev.map((ed) => ({ ...ed, selected: false }))
                    : prev,
                );
                const flowPos = reactFlow.screenToFlowPosition({
                  x: e.clientX,
                  y: e.clientY,
                });
                setContextMenu({
                  kind: isInteractiveLineShape(node.data.shapeId) ? 'line-node' : 'node',
                  screenX: e.clientX,
                  screenY: e.clientY,
                  flowPos,
                  targetId: node.id,
                });
              }}
              onEdgeContextMenu={(e, edge) => {
                e.preventDefault();
                setQuickInsertMenu(null);
                setNodes((prev) =>
                  prev.some((n) => n.selected)
                    ? prev.map((n) => ({ ...n, selected: false }))
                    : prev,
                );
                setEdges((prev) =>
                  prev.map((ed) => ({ ...ed, selected: ed.id === edge.id })),
                );
                const flowPos = reactFlow.screenToFlowPosition({
                  x: e.clientX,
                  y: e.clientY,
                });
                setContextMenu({
                  kind: 'edge',
                  screenX: e.clientX,
                  screenY: e.clientY,
                  flowPos,
                  targetId: edge.id,
                });
              }}
              onPaneContextMenu={(e) => {
                e.preventDefault();
                setQuickInsertMenu(null);
                const flowPos = reactFlow.screenToFlowPosition({
                  x: e.clientX,
                  y: e.clientY,
                });
                setContextMenu({
                  kind: 'pane',
                  screenX: e.clientX,
                  screenY: e.clientY,
                  flowPos,
                });
              }}
              onPaneClick={() => setContextMenu(null)}
              connectionMode={ConnectionMode.Loose}
              panOnDrag={effectiveTool === 'hand' ? true : [1, 2]}
              selectionOnDrag={effectiveTool === 'select'}
              selectionMode={SelectionMode.Partial}
              zoomOnDoubleClick={false}
              forceColorMode={effectiveBg.isDarkCanvas ? 'dark' : 'light'}
              minZoom={MIN_CANVAS_ZOOM}
              maxZoom={MAX_CANVAS_ZOOM}
              deleteKeyCode={['Backspace', 'Delete']}
              fitView
              fitViewOptions={{ padding: 0.25, maxZoom: 1.15 }}
            >
              {canvasBg.enabled && canvasBg.mode === 'grid' && (
                <CartesianGridBackground isDark={effectiveBg.isDarkCanvas} />
              )}
              <Controls showFitView={false} showInteractive />
              {showMiniMap && (
                <MiniMap
                  pannable
                  zoomable
                  className="!rounded-lg !border !border-line !bg-card/90"
                />
              )}
            </ReactFlow>

            {/* Transparent Interactive Overlay for Drag-to-Create, Draw, Text, Frame & Eraser */}
            {(effectiveTool === 'place' ||
              effectiveTool === 'draw' ||
              effectiveTool === 'text' ||
              effectiveTool === 'frame' ||
              effectiveTool === 'eraser') && (
              <div
                onPointerDown={handleOverlayPointerDown}
                onPointerMove={handleOverlayPointerMove}
                onPointerUp={(e) => finishOverlayPointer(e.clientX, e.clientY)}
                onPointerCancel={(e) => finishOverlayPointer(e.clientX, e.clientY)}
                style={{
                  cursor:
                    effectiveTool === 'eraser'
                      ? ERASER_CIRCLE_CURSOR
                      : effectiveTool === 'draw'
                        ? PEN_CIRCLE_CURSOR
                        : effectiveTool === 'text'
                          ? 'text'
                          : 'crosshair',
                }}
                className="absolute inset-0 z-20 touch-none select-none"
              >
                {/* Live Drag-to-Size Shape / Text / Frame Preview Ghost */}
                {dragBox && (() => {
                  const left = Math.min(dragBox.startScreen.x, dragBox.currScreen.x);
                  const top = Math.min(dragBox.startScreen.y, dragBox.currScreen.y);
                  const width = Math.max(4, Math.abs(dragBox.currScreen.x - dragBox.startScreen.x));
                  const height = Math.max(4, Math.abs(dragBox.currScreen.y - dragBox.startScreen.y));
                  const flowW = Math.round(Math.abs(dragBox.currFlow.x - dragBox.startFlow.x));
                  const flowH = Math.round(Math.abs(dragBox.currFlow.y - dragBox.startFlow.y));

                  const armedCustom = armedShapeId ? getCustomShape(armedShapeId) : undefined;
                  const armedDef =
                    effectiveTool === 'place' && armedShapeId
                      ? armedCustom
                        ? customShapeToDefinition(armedCustom)
                        : getShapeDefinition(armedShapeId)
                      : undefined;

                  if (
                    effectiveTool === 'place' &&
                    armedShapeId &&
                    isInteractiveLineShape(armedShapeId)
                  ) {
                    const sx = dragBox.startScreen.x;
                    const sy = dragBox.startScreen.y;
                    const ex = dragBox.currScreen.x;
                    const ey = dragBox.currScreen.y;
                    const len = Math.round(Math.hypot(flowW, flowH));
                    return (
                      <div className="pointer-events-none absolute inset-0">
                        <svg className="h-full w-full overflow-visible">
                          <defs>
                            <marker
                              id="vm-drag-arrow"
                              viewBox="0 0 12 12"
                              refX="10"
                              refY="6"
                              markerWidth="8"
                              markerHeight="8"
                              orient="auto-start-reverse"
                            >
                              <path d="M 1 2 L 10 6 L 1 10 z" fill="#3b82f6" />
                            </marker>
                          </defs>
                          <line
                            x1={sx}
                            y1={sy}
                            x2={ex}
                            y2={ey}
                            stroke="#3b82f6"
                            strokeWidth={2.5}
                            strokeDasharray="6 4"
                            strokeLinecap="round"
                            markerEnd={
                              armedShapeId !== 'arrow.line'
                                ? 'url(#vm-drag-arrow)'
                                : undefined
                            }
                          />
                          <circle cx={sx} cy={sy} r={4} fill="#29b6f6" stroke="#ffffff" strokeWidth={1.5} />
                          <circle cx={ex} cy={ey} r={4} fill="#29b6f6" stroke="#ffffff" strokeWidth={1.5} />
                        </svg>
                        <span
                          style={{ left: ex + 10, top: ey + 10 }}
                          className="absolute rounded bg-card/90 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-blue-ink shadow-xs"
                        >
                          {len} px
                        </span>
                      </div>
                    );
                  }

                  return (
                    <div
                      style={{ left, top, width, height }}
                      className={cn(
                        'pointer-events-none absolute flex items-center justify-center rounded-lg border border-dashed',
                        effectiveTool === 'frame'
                          ? 'border-blue bg-blue-wash/15'
                          : 'border-blue/70 bg-blue-wash/10',
                      )}
                    >
                      {armedDef && width >= 14 && height >= 14 && (
                        <div
                          className="h-full w-full p-0.5 opacity-85"
                          style={{
                            ['--vm-node-fill' as string]: 'var(--card)',
                            ['--vm-node-stroke' as string]: 'var(--blue)',
                          }}
                        >
                          {armedDef.renderKind === 'parametric' && armedDef.cardKind === 'custom-svg' && armedDef.svgBody ? (
                            <svg
                              viewBox={armedDef.viewBox || '0 0 120 100'}
                              preserveAspectRatio="none"
                              className="h-full w-full overflow-visible"
                              aria-hidden="true"
                              dangerouslySetInnerHTML={{
                                __html: sanitizeSvgMarkup(armedDef.svgBody),
                              }}
                            />
                          ) : armedDef.renderKind === 'parametric' ? (
                            <ParametricShapeSvg
                              shapeId={armedDef.id}
                              fill="var(--card)"
                              stroke="var(--blue)"
                              headerFill="var(--blue-wash)"
                              preserveAspectRatio="none"
                            />
                          ) : armedDef.svgBody ? (
                            <svg
                              viewBox={armedDef.viewBox || '0 0 100 100'}
                              preserveAspectRatio="none"
                              className="h-full w-full overflow-visible"
                              aria-hidden="true"
                              dangerouslySetInnerHTML={{
                                __html: sanitizeSvgMarkup(armedDef.svgBody),
                              }}
                            />
                          ) : null}
                        </div>
                      )}
                      {effectiveTool === 'text' && width >= 30 && (
                        <span className="text-[12px] font-medium text-blue-ink/70">
                          Text box…
                        </span>
                      )}
                      <span className="absolute -bottom-5 right-0 rounded bg-card/90 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-blue-ink shadow-xs">
                        {flowW} × {flowH}
                      </span>
                    </div>
                  );
                })()}

                {/* Live Freehand Stroke Preview & Excalidraw-Style Fading Tapered Eraser Tail */}
                {(liveFreehand || eraserScreenTrail.length > 1) && (
                  <svg className="pointer-events-none h-full w-full overflow-visible">
                    {liveFreehand && (
                      <path
                        d={pointsToSmoothSvgPath(liveFreehand)}
                        fill="none"
                        stroke={drawStrokeColor}
                        strokeWidth={drawStrokeWidth}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    )}
                    {eraserScreenTrail.length > 1 &&
                      eraserScreenTrail.slice(1).map((pt, idx) => {
                        const prev = eraserScreenTrail[idx];
                        const ratio = (idx + 1) / eraserScreenTrail.length;
                        return (
                          <line
                            key={`ctail-${idx}`}
                            x1={prev.x}
                            y1={prev.y}
                            x2={pt.x}
                            y2={pt.y}
                            stroke="#94a3b8"
                            strokeOpacity={0.12 + ratio * 0.48}
                            strokeWidth={2 + ratio * 10}
                            strokeLinecap="round"
                          />
                        );
                      })}
                  </svg>
                )}
              </div>
            )}

            {/* Double-Click Empty Canvas Quick-Insert Popover */}
            {quickInsertMenu && (
              <div
                data-quick-insert="true"
                style={{
                  left: quickInsertMenu.screenX,
                  top: quickInsertMenu.screenY,
                }}
                className="absolute z-40 w-[232px] rounded-xl border border-line bg-card/95 p-2 shadow-2xl backdrop-blur-sm"
              >
                <div className="mb-1.5 flex items-center justify-between px-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-muted">
                    Quick Insert Here
                  </span>
                  <button
                    type="button"
                    onClick={() => setQuickInsertMenu(null)}
                    aria-label="Close quick insert"
                    className="rounded p-0.5 text-muted hover:text-ink"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      const pos = quickInsertMenu.flowPos;
                      setQuickInsertMenu(null);
                      const id = `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
                      insertNodeSpec(
                        {
                          id,
                          label: '',
                          subtitle: '',
                          shape: 'note',
                          shape_id: 'core.text',
                          color: 'slate',
                          width: 180,
                          height: 44,
                          position: { x: Math.round(pos.x - 40), y: Math.round(pos.y - 18) },
                        },
                        { autoFocus: true },
                      );
                    }}
                    className="flex flex-col items-center gap-1 rounded-lg border border-line/70 bg-paper-alt/60 p-1.5 text-[10px] font-semibold text-ink hover:border-blue/60 hover:bg-blue-wash/40"
                  >
                    <Type className="size-3.5 text-blue-ink" aria-hidden="true" />
                    <span>Text</span>
                  </button>
                  {[
                    { id: 'flowchart.process', label: 'Process' },
                    { id: 'flowchart.decision', label: 'Decision' },
                    { id: 'flowchart.terminator', label: 'Oval' },
                    { id: 'arrow.filled_right', label: 'Arrow' },
                    { id: 'db.cylinder', label: 'Database' },
                    { id: 'uml.class', label: 'Class' },
                    { id: 'erd.table', label: 'ER Table' },
                  ].map((item) => {
                    const def = getShapeDefinition(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          const pos = quickInsertMenu.flowPos;
                          setQuickInsertMenu(null);
                          const w = def?.defaultWidth ?? 160;
                          const h = def?.defaultHeight ?? 90;
                          void insertShapeAt(item.id, {
                            x: pos.x - w / 2,
                            y: pos.y - h / 2,
                          });
                        }}
                        className="flex flex-col items-center gap-1 rounded-lg border border-line/70 bg-paper-alt/60 p-1.5 text-[10px] font-semibold text-ink hover:border-blue/60 hover:bg-blue-wash/40"
                      >
                        {def ? (
                          <ShapeThumbnail shape={def} className="size-4 text-ink" />
                        ) : (
                          <Layers className="size-3.5" />
                        )}
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => {
                      const pos = quickInsertMenu.flowPos;
                      setQuickInsertMenu(null);
                      const id = `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
                      const frameNum =
                        nodesRef.current.filter((n) => n.data.shapeId === 'core.frame').length + 1;
                      insertNodeSpec({
                        id,
                        label: `Frame ${frameNum}`,
                        subtitle: '',
                        shape: 'process',
                        shape_id: 'core.frame',
                        color: 'slate',
                        width: 340,
                        height: 220,
                        z_index: -10,
                        position: { x: Math.round(pos.x - 170), y: Math.round(pos.y - 110) },
                      });
                    }}
                    className="flex flex-col items-center gap-1 rounded-lg border border-line/70 bg-paper-alt/60 p-1.5 text-[10px] font-semibold text-ink hover:border-blue/60 hover:bg-blue-wash/40"
                  >
                    <BoxSelect className="size-3.5 text-ink" aria-hidden="true" />
                    <span>Frame</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickInsertMenu(null);
                      setInkModalOpen(true);
                    }}
                    className="flex flex-col items-center gap-1 rounded-lg border border-blue/40 bg-blue-wash/50 p-1.5 text-[10px] font-semibold text-blue-ink hover:bg-blue-wash"
                  >
                    <Sparkles className="size-3.5" aria-hidden="true" />
                    <span>Ink Pad</span>
                  </button>
                </div>
              </div>
            )}

            {nodes.length === 0 && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
                <div className="max-w-sm rounded-xl border border-dashed border-line bg-card/90 p-5 text-center shadow-xs backdrop-blur-xs">
                  <p className="text-body font-semibold text-ink">
                    Select any shape &amp; drag on canvas to draw it
                  </p>
                  <p className="mt-1 text-caption text-muted">
                    Use <span className="font-semibold text-ink">Hand (H)</span> to pan (or hold{' '}
                    <span className="font-semibold text-ink">Ctrl</span>), sketch custom symbols with{' '}
                    <span className="font-semibold text-ink">Ink to Shape (K)</span>, or use{' '}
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
          requestedTab={formatTabRequest}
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
          onAddTextBoxBelow={addTextBoxBelowSelectedNode}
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

        {/* Right-Click Draw.io Context Menu */}
        {(() => {
          const edgeData = (selectedEdge?.data ?? {}) as {
            routing?: DiagramEdgeRouting;
            styleProps?: DiagramEdgeStyleProps;
            locked?: boolean;
          };
          const spEdge = edgeData.styleProps ?? {};
          const spNode = selectedNode?.data.styleProps ?? {};
          const activeBendMode: DiagramLineBendMode = selectedEdge
            ? (spEdge.bendMode ??
              (Math.abs(spEdge.curveOffsetX ?? 0) > 1 ||
              Math.abs(spEdge.curveOffsetY ?? 0) > 1
                ? 'arc'
                : 'polyline'))
            : (spNode.lineBendMode ??
              (spNode.lineWaypoints === undefined && spNode.lineControl
                ? 'arc'
                : 'polyline'));
          const activeRoundedCorners = selectedEdge
            ? (spEdge.roundedCorners ?? (edgeData.routing ?? 'smoothstep') === 'smoothstep')
            : Boolean(spNode.lineRounded);
          const activeHasWaypoints = selectedEdge
            ? Boolean(spEdge.waypoints && spEdge.waypoints.length > 0) ||
              Math.abs(spEdge.curveOffsetX ?? 0) > 1 ||
              Math.abs(spEdge.curveOffsetY ?? 0) > 1
            : Boolean(spNode.lineWaypoints && spNode.lineWaypoints.length > 0) ||
              Boolean(spNode.lineControl);

          return (
            <DiagramContextMenu
              menu={contextMenu}
              locked={
                selectedEdge
                  ? Boolean(edgeData.locked)
                  : Boolean(selectedNode?.data.locked)
              }
              hasCopiedNode={Boolean(copiedNodeRef.current)}
              bendMode={activeBendMode}
              roundedCorners={activeRoundedCorners}
              edgeRouting={edgeData.routing ?? 'smoothstep'}
              hasWaypoints={activeHasWaypoints}
              onClose={() => setContextMenu(null)}
              onDelete={() =>
                selectedEdge ? deleteSelectedEdge() : deleteSelectedNode()
              }
              onCut={() => {
                if (!selectedNode) return;
                const [spec] = fromReactFlowNodes([selectedNode]);
                if (spec) {
                  const { id: _i, position: _p, ...rest } = spec;
                  void _i;
                  void _p;
                  copiedNodeRef.current = { spec: { ...rest, locked: false } };
                  deleteSelectedNode();
                }
              }}
              onCopy={() => {
                if (!selectedNode) return;
                const [spec] = fromReactFlowNodes([selectedNode]);
                if (spec) {
                  const { id: _i, position: _p, ...rest } = spec;
                  void _i;
                  void _p;
                  copiedNodeRef.current = { spec: { ...rest, locked: false } };
                  toast.success('Copied shape.');
                }
              }}
              onPasteAtCursor={() => {
                const copied = copiedNodeRef.current;
                if (!copied || !contextMenu) return;
                const w = copied.spec.width ?? 150;
                const h = copied.spec.height ?? 100;
                insertNodeSpec({
                  ...copied.spec,
                  id: `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
                  position: {
                    x: Math.round(contextMenu.flowPos.x - w / 2),
                    y: Math.round(contextMenu.flowPos.y - h / 2),
                  },
                });
              }}
              onDuplicate={duplicateSelectedNode}
              onCopyAsImage={() => void copySelectedNodeAsImage()}
              onCopyAsSvg={() => void copySelectedNodeAsSvg()}
              onToggleLock={() =>
                selectedEdge ? toggleSelectedEdgeLock() : toggleSelectedNodeLock()
              }
              onSetDefaultStyle={() => {
                if (selectedEdge) {
                  defaultEdgeStyleRef.current = {
                    routing: edgeData.routing ?? 'smoothstep',
                    animated: Boolean(selectedEdge.animated),
                    styleProps: { ...spEdge },
                  };
                  toast.success('Set as default for new connectors.');
                } else if (selectedNode) {
                  defaultNodeStyleRef.current = {
                    color: selectedNode.data.color,
                    styleProps: { ...spNode },
                  };
                  toast.success('Set as default style for new shapes.');
                }
              }}
              onZOrder={(op) =>
                selectedEdge ? zOrderSelectedEdge(op) : zOrderSelectedNode(op)
              }
              onReverse={() =>
                selectedEdge ? reverseSelectedEdge() : reverseSelectedLineNode()
              }
              onAddWaypoint={() => {
                if (contextMenu) addWaypointAtFlowPos(contextMenu.flowPos);
              }}
              onClearWaypoints={() => {
                if (selectedEdge) {
                  updateSelectedEdgeStyle({
                    waypoints: [],
                    curveOffsetX: 0,
                    curveOffsetY: 0,
                  });
                } else if (selectedNode) {
                  updateSelectedNodeStyle({
                    lineWaypoints: [],
                    lineControl: null,
                  });
                }
              }}
              onChangeBendMode={(mode) => {
                if (selectedEdge) {
                  const nextWps = spEdge.waypoints
                    ? collapseWaypointsForMode(spEdge.waypoints, mode)
                    : undefined;
                  updateSelectedEdgeStyle({
                    bendMode: mode,
                    ...(nextWps ? { waypoints: nextWps } : {}),
                  });
                } else if (selectedNode) {
                  const existing =
                    spNode.lineWaypoints ??
                    (spNode.lineControl ? [spNode.lineControl] : []);
                  const nextWps = collapseWaypointsForMode(existing, mode);
                  updateSelectedNodeStyle({
                    lineBendMode: mode,
                    lineWaypoints: nextWps,
                    lineControl: null,
                  });
                }
              }}
              onToggleRoundedCorners={() => {
                if (selectedEdge) {
                  const cur =
                    spEdge.roundedCorners ??
                    (edgeData.routing ?? 'smoothstep') === 'smoothstep';
                  const nextRounded = !cur;
                  updateSelectedEdgeStyle({
                    roundedCorners: nextRounded,
                    cornerRadius: spEdge.cornerRadius ?? 12,
                    ...(nextRounded && activeBendMode !== 'polyline'
                      ? { bendMode: 'polyline' }
                      : {}),
                  });
                } else if (selectedNode) {
                  const nextRounded = !spNode.lineRounded;
                  updateSelectedNodeStyle({
                    lineRounded: nextRounded,
                    lineCornerRadius: spNode.lineCornerRadius ?? 14,
                    ...(nextRounded && activeBendMode !== 'polyline'
                      ? { lineBendMode: 'polyline' }
                      : {}),
                  });
                }
              }}
              onChangeEdgeRouting={
                selectedEdge
                  ? (routing) => updateSelectedEdge({ routing })
                  : undefined
              }
              onEditStyle={() =>
                setFormatTabRequest((prev) => ({
                  tab: 'style',
                  nonce: (prev?.nonce ?? 0) + 1,
                }))
              }
              onEditText={() => {
                if (selectedEdge) {
                  window.dispatchEvent(
                    new CustomEvent('voxmind:edit-diagram-edge', {
                      detail: {
                        edgeId: selectedEdge.id,
                        flowPos: contextMenu?.flowPos,
                      },
                    }),
                  );
                } else if (selectedNode) {
                  window.dispatchEvent(
                    new CustomEvent('voxmind:edit-diagram-node', {
                      detail: { nodeId: selectedNode.id },
                    }),
                  );
                }
              }}
              onAddToScratchpad={addSelectedNodeToScratchpad}
              onSelectAll={() =>
                setNodes((prev) => prev.map((n) => ({ ...n, selected: true })))
              }
              onFitView={() =>
                void reactFlow.fitView({ padding: 0.2, duration: 250 })
              }
            />
          );
        })()}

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
                {iconManifest.map((pack) => {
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

        {/* Word Ink Equation-inspired Sketch -> Crisp Shape Pad */}
        <InkToShapeModal
          isOpen={inkModalOpen}
          onClose={() => setInkModalOpen(false)}
          fileId={fileId}
          canGenerate={canGenerate}
          isDark={isDark}
          onInsertMatchedShape={(shapeId, customLabel) => {
            const center = getViewportCenterFlow();
            const def = getShapeDefinition(shapeId);
            const w = def?.defaultWidth ?? 160;
            const h = def?.defaultHeight ?? 96;
            void insertShapeAt(
              shapeId,
              { x: center.x - w / 2, y: center.y - h / 2 },
              { labelOverride: customLabel },
            );
          }}
          onInsertCustomSvg={(payload: InkInsertCustomPayload) => {
            const center = getViewportCenterFlow();
            const id = `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
            insertNodeSpec({
              id,
              label: payload.name,
              subtitle: '',
              shape: 'process',
              shape_id: 'core.custom_svg',
              color: 'slate',
              width: payload.width,
              height: payload.height,
              custom_svg: payload.svgBody,
              custom_viewbox: payload.viewBox,
              position: {
                x: Math.round(center.x - payload.width / 2),
                y: Math.round(center.y - payload.height / 2),
              },
            });
          }}
          onCopyPayload={(payload) => {
            if (payload.mode === 'library' && payload.shapeId) {
              const def = getShapeDefinition(payload.shapeId);
              copiedNodeRef.current = {
                spec: {
                  label: payload.label,
                  subtitle: def?.defaultSubtitle ?? '',
                  shape: def?.legacyShape ?? 'process',
                  shape_id: payload.shapeId,
                  color: 'slate',
                  width: def?.defaultWidth ?? 160,
                  height: def?.defaultHeight ?? 96,
                },
              };
            } else {
              copiedNodeRef.current = {
                spec: {
                  label: payload.label,
                  subtitle: '',
                  shape: 'process',
                  shape_id: 'core.custom_svg',
                  color: 'slate',
                  width: payload.width ?? 140,
                  height: payload.height ?? 110,
                  custom_svg: payload.svgBody,
                  custom_viewbox: payload.viewBox,
                },
              };
            }
          }}
        />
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
