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
  Box,
  Circle,
  CopyPlus,
  Database,
  Diamond,
  FileCode2,
  Map as MapIcon,
  Redo2,
  StickyNote,
  Trash2,
  Undo2,
} from 'lucide-react';
import {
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
import type {
  DiagramFlowState,
  DiagramNodeColor,
  DiagramNodeShape,
  DiagramNodeSpec,
} from '@/lib/api/endpoints';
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

const PALETTE_SHAPES: Array<{
  shape: DiagramNodeShape;
  label: string;
  icon: typeof Box;
}> = [
  { shape: 'process', label: 'Process / Box', icon: Box },
  { shape: 'decision', label: 'Decision', icon: Diamond },
  { shape: 'database', label: 'Database', icon: Database },
  { shape: 'terminal', label: 'Start / End', icon: Circle },
  { shape: 'class', label: 'UML Class', icon: FileCode2 },
  { shape: 'note', label: 'Note', icon: StickyNote },
];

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
    const reactFlow = useReactFlow<DiagramRFNode, DiagramRFEdge>();
    const wrapperRef = useRef<HTMLDivElement>(null);

    const [direction, setDirection] = useState<'TB' | 'LR'>(
      initialState.direction ?? 'TB',
    );
    const [showMiniMap, setShowMiniMap] = useState(true);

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

    const handleAddShape = useCallback(
      (shape: DiagramNodeShape) => {
        pushUndoSnapshot(nodes, edges, direction);
        const id = `n-${Date.now().toString(36)}`;
        const count = nodes.length;
        const nextSpec: DiagramNodeSpec = {
          id,
          label:
            shape === 'decision'
              ? 'Condition?'
              : shape === 'database'
                ? 'Data Store'
                : shape === 'terminal'
                  ? 'Start / End'
                  : shape === 'class'
                    ? 'ClassName'
                    : shape === 'note'
                      ? 'Key Note'
                      : `Step ${count + 1}`,
          subtitle: shape === 'class' ? '+field: Type | +method()' : '',
          shape,
          color:
            shape === 'decision'
              ? 'amber'
              : shape === 'database'
                ? 'mint'
                : shape === 'class'
                  ? 'purple'
                  : shape === 'note'
                    ? 'slate'
                    : 'blue',
          position: {
            x: 160 + (count % 4) * 55,
            y: 120 + (count % 4) * 45,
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

    const updateSelectedNode = (patch: Partial<DiagramRFNode['data']>) => {
      if (!selectedNode) return;
      setNodes((prev) =>
        prev.map((n) =>
          n.id === selectedNode.id ? { ...n, data: { ...n.data, ...patch } } : n,
        ),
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

    return (
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Palette Rail */}
        <aside className="flex w-44 shrink-0 flex-col justify-between border-r border-line bg-paper-alt/80 p-3">
          <div className="space-y-3">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-muted">
                Add Shape
              </p>
              <div className="mt-1.5 space-y-1">
                {PALETTE_SHAPES.map(({ shape, label, icon: Icon }) => (
                  <button
                    key={shape}
                    type="button"
                    onClick={() => handleAddShape(shape)}
                    className="flex w-full items-center gap-2 rounded-lg border border-line bg-card px-2.5 py-1.5 text-left text-[12px] font-medium text-ink transition-colors hover:border-blue/50 hover:bg-blue-wash/40"
                  >
                    <Icon className="size-3.5 shrink-0 text-blue-ink" aria-hidden="true" />
                    <span className="truncate">{label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="border-t border-line/70 pt-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-muted">
                Auto-Layout
              </p>
              <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => applyLayout('TB')}
                  className={cn(
                    'flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors',
                    direction === 'TB'
                      ? 'border-blue bg-blue-wash/70 text-blue-ink'
                      : 'border-line bg-card text-muted hover:text-ink',
                  )}
                  title="Arrange Top to Bottom"
                >
                  <ArrowDownUp className="size-3" aria-hidden="true" />
                  <span>TB</span>
                </button>
                <button
                  type="button"
                  onClick={() => applyLayout('LR')}
                  className={cn(
                    'flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors',
                    direction === 'LR'
                      ? 'border-blue bg-blue-wash/70 text-blue-ink'
                      : 'border-line bg-card text-muted hover:text-ink',
                  )}
                  title="Arrange Left to Right"
                >
                  <ArrowLeftRight className="size-3" aria-hidden="true" />
                  <span>LR</span>
                </button>
              </div>
            </div>

            <div className="border-t border-line/70 pt-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-muted">
                Canvas Tools
              </p>
              <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={historyCounts.undo === 0}
                  onClick={handleUndo}
                  className="flex items-center justify-center gap-1 rounded-lg border border-line bg-card px-2 py-1.5 text-[11px] font-medium text-ink transition-colors hover:border-blue/40 disabled:opacity-40"
                >
                  <Undo2 className="size-3" aria-hidden="true" />
                  <span>Undo</span>
                </button>
                <button
                  type="button"
                  disabled={historyCounts.redo === 0}
                  onClick={handleRedo}
                  className="flex items-center justify-center gap-1 rounded-lg border border-line bg-card px-2 py-1.5 text-[11px] font-medium text-ink transition-colors hover:border-blue/40 disabled:opacity-40"
                >
                  <Redo2 className="size-3" aria-hidden="true" />
                  <span>Redo</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => setShowMiniMap((v) => !v)}
                className={cn(
                  'mt-1.5 flex w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors',
                  showMiniMap
                    ? 'border-blue/40 bg-blue-wash/40 text-blue-ink'
                    : 'border-line bg-card text-muted hover:text-ink',
                )}
              >
                <MapIcon className="size-3.5" aria-hidden="true" />
                <span>{showMiniMap ? 'Hide MiniMap' : 'Show MiniMap'}</span>
              </button>
              <button
                type="button"
                disabled={nodes.length === 0}
                onClick={handleClearCanvas}
                className="mt-1.5 flex w-full items-center gap-2 rounded-lg border border-line bg-card px-2.5 py-1.5 text-[11px] font-medium text-coral transition-colors hover:bg-coral-wash/35 disabled:opacity-40"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                <span>Clear Canvas</span>
              </button>
            </div>
          </div>

          <p className="text-[10px] leading-relaxed text-muted">
            Tip: Drag from any edge dot to connect nodes. Double-click a shape to rename.
          </p>
        </aside>

        {/* Interactive Flow Canvas */}
        <div ref={wrapperRef} className="relative min-w-0 flex-1 bg-paper">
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
                  Start building your structured diagram
                </p>
                <p className="mt-1 text-caption text-muted">
                  Pick a shape on the left to draw manually, or click{' '}
                  <span className="font-semibold text-ink">Generate with AI</span> above
                  to map this document automatically.
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Contextual Properties Inspector */}
        {(selectedNode || selectedEdge) && (
          <aside className="w-64 shrink-0 overflow-y-auto border-l border-line bg-paper-alt/80 p-3.5">
            {selectedNode && (
              <div className="space-y-3.5">
                <div className="flex items-center justify-between">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                    Node Properties
                  </p>
                  <div className="flex items-center gap-1">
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
                    {selectedNode.data.shape === 'class'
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
                  <span className="block text-[11px] font-semibold text-ink">Shape</span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {PALETTE_SHAPES.map(({ shape, label }) => {
                      const active = selectedNode.data.shape === shape;
                      return (
                        <button
                          key={shape}
                          type="button"
                          onClick={() => updateSelectedNode({ shape })}
                          className={cn(
                            'rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
                            active
                              ? 'border-blue bg-blue-wash/70 text-blue-ink'
                              : 'border-line bg-card text-muted hover:text-ink',
                          )}
                        >
                          {label.split(' ')[0]}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="block text-[11px] font-semibold text-ink">Color</span>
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
