'use client';

import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpDown,
  ArrowUpToLine,
  Bold,
  CopyPlus,
  FlipHorizontal2,
  FlipVertical2,
  Italic,
  Lock,
  Redo,
  RotateCcw,
  RotateCw,
  Trash2,
  Type,
  Underline,
  Unlock,
} from 'lucide-react';
import { useState } from 'react';

import { MarkerPickerPopover } from '@/components/files/diagram/MarkerPickerPopover';
import { StrokePatternPicker } from '@/components/files/diagram/StrokePatternPicker';
import type {
  DiagramEdgeMarkerKind,
  DiagramEdgeRouting,
  DiagramEdgeStyleProps,
  DiagramFontFamily,
  DiagramLabelPosition,
  DiagramLineBendMode,
  DiagramNodeColor,
  DiagramNodeStyleProps,
  DiagramStrokePattern,
} from '@/lib/api/endpoints';
import {
  collapseWaypointsForMode,
  defaultLineGeometryForShape,
  isInteractiveLineShape,
} from '@/lib/diagram/lineGeometry';
import type { DiagramShapeDefinition } from '@/lib/diagram/types';
import { cn } from '@/lib/utils/cn';
import type { DiagramRFEdge, DiagramRFNode } from '@/lib/utils/diagramLayout';

type FormatTab = 'style' | 'text' | 'arrange';

function mixHexTo6(foregroundHex: string, backgroundHex: string, weight: number): string {
  const cleanFg = foregroundHex.replace('#', '');
  const cleanBg = backgroundHex.replace('#', '');
  if (cleanFg.length !== 6 || cleanBg.length !== 6) return foregroundHex;
  const fR = parseInt(cleanFg.slice(0, 2), 16);
  const fG = parseInt(cleanFg.slice(2, 4), 16);
  const fB = parseInt(cleanFg.slice(4, 6), 16);
  const bR = parseInt(cleanBg.slice(0, 2), 16);
  const bG = parseInt(cleanBg.slice(2, 4), 16);
  const bB = parseInt(cleanBg.slice(4, 6), 16);
  const toHex = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(fR * weight + bR * (1 - weight))}${toHex(fG * weight + bG * (1 - weight))}${toHex(fB * weight + bB * (1 - weight))}`;
}

const NODE_STYLE_PRESETS: Array<{
  label: string;
  color: DiagramNodeColor;
  swatch: string;
  patch: Partial<DiagramNodeStyleProps>;
}> = [
  { label: 'Slate', color: 'slate', swatch: 'bg-slate-500', patch: { fillColor: undefined, strokeColor: undefined, gradientEnabled: false } },
  { label: 'Blue', color: 'blue', swatch: 'bg-blue', patch: { fillColor: undefined, strokeColor: undefined, gradientEnabled: false } },
  { label: 'Mint', color: 'mint', swatch: 'bg-mint', patch: { fillColor: undefined, strokeColor: undefined, gradientEnabled: false } },
  { label: 'Amber', color: 'amber', swatch: 'bg-amber-500', patch: { fillColor: undefined, strokeColor: undefined, gradientEnabled: false } },
  { label: 'Coral', color: 'coral', swatch: 'bg-coral', patch: { fillColor: undefined, strokeColor: undefined, gradientEnabled: false } },
  { label: 'Purple', color: 'purple', swatch: 'bg-indigo-500', patch: { fillColor: undefined, strokeColor: undefined, gradientEnabled: false } },
  { label: 'Solid Ink', color: 'slate', swatch: 'bg-slate-700', patch: { fillEnabled: true, fillColor: '#334155', strokeColor: '#94a3b8', fontColor: '#ffffff' } },
  { label: 'Outline', color: 'slate', swatch: 'bg-transparent border-2 border-dashed border-ink', patch: { fillEnabled: false, strokeEnabled: true, strokeColor: '#94a3b8' } },
];

const EDGE_STYLE_PRESETS: Array<{
  label: string;
  color: string;
  routing?: DiagramEdgeRouting;
  pattern?: DiagramStrokePattern;
  animated?: boolean;
}> = [
  { label: 'Default', color: '#64748b', pattern: 'solid', animated: false },
  { label: 'Primary', color: '#3b82f6', pattern: 'solid', animated: false },
  { label: 'Success', color: '#10b981', pattern: 'solid', animated: false },
  { label: 'Warning', color: '#f59e0b', pattern: 'dashed', animated: false },
  { label: 'Alert', color: '#ef4444', pattern: 'solid', animated: false },
  { label: 'Live Flow', color: '#6366f1', pattern: 'dashed', animated: true },
];

const NOTATION_EDGE_PRESETS: Array<{
  label: string;
  pattern: DiagramStrokePattern;
  markerStart: DiagramEdgeMarkerKind;
  markerEnd: DiagramEdgeMarkerKind;
}> = [
  { label: 'Inheritance', pattern: 'solid', markerStart: 'none', markerEnd: 'triangle' },
  { label: 'Realization', pattern: 'dashed', markerStart: 'none', markerEnd: 'triangle' },
  { label: 'Composition', pattern: 'solid', markerStart: 'diamondfilled', markerEnd: 'none' },
  { label: 'Aggregation', pattern: 'solid', markerStart: 'diamond', markerEnd: 'none' },
  { label: 'ERD 1 : N', pattern: 'solid', markerStart: 'crow_one', markerEnd: 'crow_one_many' },
  { label: 'ERD 0..N', pattern: 'solid', markerStart: 'crow_one', markerEnd: 'crow_zero_many' },
];

interface DiagramFormatPanelProps {
  selectedNode: DiagramRFNode | null;
  selectedEdge: DiagramRFEdge | null;
  selectedShapeDef?: DiagramShapeDefinition;
  requestedTab?: { tab: FormatTab; nonce: number } | null;
  hasCopiedNodeStyle: boolean;
  hasCopiedNodeText: boolean;
  hasCopiedNodeSize: boolean;
  hasCopiedEdgeStyle: boolean;
  hasCopiedEdgeText: boolean;
  onUpdateNode: (
    patch: Partial<DiagramRFNode['data']> & { nextShapeDef?: DiagramShapeDefinition },
  ) => void;
  onUpdateNodeStyle: (patch: Partial<DiagramNodeStyleProps>) => void;
  onUpdateNodeRect: (patch: { x?: number; y?: number; width?: number; height?: number }) => void;
  onZOrderNode: (op: 'front' | 'back' | 'forward' | 'backward') => void;
  onDuplicateNode: () => void;
  onDeleteNode: () => void;
  onToggleNodeLock: () => void;
  onSnapNodeToGrid: () => void;
  onAddTextBoxBelow?: () => void;
  onCopyNodeStyle: () => void;
  onPasteNodeStyle: () => void;
  onSetDefaultNodeStyle: () => void;
  onCopyNodeTextStyle: () => void;
  onPasteNodeTextStyle: () => void;
  onClearNodeTextFormatting: () => void;
  onCopyNodeSize: () => void;
  onPasteNodeSize: () => void;
  onUpdateEdge: (patch: {
    label?: string;
    animated?: boolean;
    routing?: DiagramEdgeRouting;
  }) => void;
  onUpdateEdgeStyle: (patch: Partial<DiagramEdgeStyleProps>) => void;
  onReverseEdge: () => void;
  onZOrderEdge: (op: 'front' | 'back' | 'forward' | 'backward') => void;
  onResetEdgeStyle: () => void;
  onToggleEdgeLock: () => void;
  onDeleteEdge: () => void;
  onCopyEdgeStyle: () => void;
  onPasteEdgeStyle: () => void;
  onSetDefaultEdgeStyle: () => void;
  onCopyEdgeTextStyle: () => void;
  onPasteEdgeTextStyle: () => void;
  onClearEdgeTextFormatting: () => void;
}

export function DiagramFormatPanel({
  selectedNode,
  selectedEdge,
  selectedShapeDef,
  requestedTab,
  hasCopiedNodeStyle,
  hasCopiedNodeText,
  hasCopiedNodeSize,
  hasCopiedEdgeStyle,
  hasCopiedEdgeText,
  onUpdateNode,
  onUpdateNodeStyle,
  onUpdateNodeRect,
  onZOrderNode,
  onDuplicateNode,
  onDeleteNode,
  onToggleNodeLock,
  onSnapNodeToGrid,
  onAddTextBoxBelow,
  onCopyNodeStyle,
  onPasteNodeStyle,
  onSetDefaultNodeStyle,
  onCopyNodeTextStyle,
  onPasteNodeTextStyle,
  onClearNodeTextFormatting,
  onCopyNodeSize,
  onPasteNodeSize,
  onUpdateEdge,
  onUpdateEdgeStyle,
  onReverseEdge,
  onZOrderEdge,
  onResetEdgeStyle,
  onToggleEdgeLock,
  onDeleteEdge,
  onCopyEdgeStyle,
  onPasteEdgeStyle,
  onSetDefaultEdgeStyle,
  onCopyEdgeTextStyle,
  onPasteEdgeTextStyle,
  onClearEdgeTextFormatting,
}: DiagramFormatPanelProps) {
  const [tab, setTab] = useState<FormatTab>('style');
  const [lastReqNonce, setLastReqNonce] = useState(0);

  if (requestedTab && requestedTab.nonce !== lastReqNonce) {
    setLastReqNonce(requestedTab.nonce);
    setTab(requestedTab.tab);
  }

  if (!selectedNode && !selectedEdge) return null;

  const spNode: DiagramNodeStyleProps = selectedNode?.data.styleProps ?? {};
  const nodeLocked = Boolean(selectedNode?.data.locked);
  const nodeW = Math.round(selectedNode?.measured?.width ?? selectedNode?.width ?? 160);
  const nodeH = Math.round(selectedNode?.measured?.height ?? selectedNode?.height ?? 80);
  const nodeX = Math.round(selectedNode?.position.x ?? 0);
  const nodeY = Math.round(selectedNode?.position.y ?? 0);

  const edgeData = (selectedEdge?.data ?? {}) as {
    routing?: DiagramEdgeRouting;
    styleProps?: DiagramEdgeStyleProps;
    locked?: boolean;
  };
  const spEdge: DiagramEdgeStyleProps = edgeData.styleProps ?? {};
  const edgeRouting: DiagramEdgeRouting = edgeData.routing ?? 'smoothstep';
  const edgeLocked = Boolean(edgeData.locked);

  return (
    <aside className="flex w-72 shrink-0 flex-col border-l border-line bg-paper-alt/90">
      {/* Header + 3-tab strip matching draw.io Style / Text / Arrange */}
      <div className="border-b border-line px-3 pt-2.5">
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-wider text-muted">
              {selectedNode ? 'Format Shape' : 'Format Connector'}
            </p>
            {selectedNode && (
              <p className="truncate text-[11px] font-semibold text-blue-ink">
                {selectedShapeDef?.name ??
                  (selectedNode.data.shapeId?.startsWith('custom.')
                    ? 'Custom Ink Shape'
                    : selectedNode.data.shape)}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {selectedNode && (
              <button
                type="button"
                onClick={onDuplicateNode}
                title="Duplicate node (Ctrl+D)"
                className="rounded-md p-1 text-muted hover:bg-card hover:text-ink"
              >
                <CopyPlus className="size-3.5" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={selectedNode ? onDeleteNode : onDeleteEdge}
              title={selectedNode ? 'Delete node' : 'Delete connector'}
              className="rounded-md p-1 text-coral hover:bg-coral-wash/40"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1">
          {(['style', 'text', 'arrange'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={cn(
                'rounded-t-md border-b-2 py-1.5 text-[11px] font-semibold capitalize transition-colors',
                tab === t
                  ? 'border-blue bg-card text-blue-ink'
                  : 'border-transparent text-muted hover:text-ink',
              )}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable Tab Body */}
      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-3.5 text-[11px] [scrollbar-width:thin]">
        {/* ================================================================ */}
        {/* NODE FORMAT PANEL                                                */}
        {/* ================================================================ */}
        {selectedNode && tab === 'style' && (
          <>
            {/* Quick Style Swatches */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-ink">Style Presets</span>
                <label
                  title="Pick any custom accent color for this shape"
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-line bg-card px-2 py-0.5 text-[10px] font-medium text-ink transition-colors hover:border-blue/50"
                >
                  <span
                    className="size-3 rounded-full border border-white/50"
                    style={{
                      background:
                        spNode.strokeColor && spNode.fillColor
                          ? spNode.strokeColor
                          : 'conic-gradient(from 0deg, #ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ef4444)',
                    }}
                  />
                  <span>Custom</span>
                  <input
                    type="color"
                    aria-label="Custom shape color"
                    value={spNode.strokeColor || '#3b82f6'}
                    onChange={(e) => {
                      const hex = e.target.value;
                      onUpdateNodeStyle({
                        fillEnabled: true,
                        fillColor: mixHexTo6(hex, '#1e293b', 0.28),
                        strokeEnabled: true,
                        strokeColor: hex,
                        gradientEnabled: false,
                      });
                    }}
                    className="sr-only"
                  />
                </label>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {NODE_STYLE_PRESETS.map((preset) => {
                  const active =
                    selectedNode.data.color === preset.color &&
                    spNode.fillColor === preset.patch.fillColor &&
                    spNode.fillEnabled === preset.patch.fillEnabled;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        onUpdateNode({ color: preset.color });
                        onUpdateNodeStyle(preset.patch);
                      }}
                      title={preset.label}
                      className={cn(
                        'flex flex-col items-center gap-1 rounded-md border p-1.5 transition-colors',
                        active ? 'border-blue bg-blue-wash/50' : 'border-line bg-card hover:border-blue/45',
                      )}
                    >
                      <span className={cn('size-4 rounded-full', preset.swatch)} />
                      <span className="truncate text-[9px] text-ink">{preset.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Fill & Gradient */}
            <div className="space-y-2 rounded-lg border border-line/70 bg-card/60 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 font-semibold text-ink">
                  <input
                    type="checkbox"
                    checked={spNode.fillEnabled !== false}
                    onChange={(e) => onUpdateNodeStyle({ fillEnabled: e.target.checked })}
                    className="size-3.5 accent-blue"
                  />
                  <span>Fill</span>
                </label>
                <input
                  type="color"
                  aria-label="Fill color"
                  disabled={spNode.fillEnabled === false}
                  value={spNode.fillColor || '#1e293b'}
                  onChange={(e) => onUpdateNodeStyle({ fillEnabled: true, fillColor: e.target.value })}
                  className="h-6 w-10 cursor-pointer rounded border border-line bg-transparent p-0.5 disabled:opacity-40"
                />
              </div>

              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-ink">
                  <input
                    type="checkbox"
                    checked={Boolean(spNode.gradientEnabled)}
                    onChange={(e) =>
                      onUpdateNodeStyle({
                        gradientEnabled: e.target.checked,
                        gradientColor: spNode.gradientColor || '#2563eb',
                      })
                    }
                    className="size-3.5 accent-blue"
                  />
                  <span>Gradient</span>
                </label>
                {spNode.gradientEnabled && (
                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="Gradient direction"
                      value={spNode.gradientDirection ?? 'south'}
                      onChange={(e) =>
                        onUpdateNodeStyle({
                          gradientDirection: e.target.value as DiagramNodeStyleProps['gradientDirection'],
                        })
                      }
                      className="rounded border border-line bg-card px-1.5 py-0.5 text-[10px] text-ink"
                    >
                      <option value="south">South</option>
                      <option value="north">North</option>
                      <option value="east">East</option>
                      <option value="west">West</option>
                    </select>
                    <input
                      type="color"
                      aria-label="Gradient end color"
                      value={spNode.gradientColor || '#2563eb'}
                      onChange={(e) => onUpdateNodeStyle({ gradientColor: e.target.value })}
                      className="h-6 w-8 cursor-pointer rounded border border-line bg-transparent p-0.5"
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Line / Border */}
            <div className="space-y-2 rounded-lg border border-line/70 bg-card/60 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 font-semibold text-ink">
                  <input
                    type="checkbox"
                    checked={spNode.strokeEnabled !== false}
                    onChange={(e) => onUpdateNodeStyle({ strokeEnabled: e.target.checked })}
                    className="size-3.5 accent-blue"
                  />
                  <span>Line</span>
                </label>
                <input
                  type="color"
                  aria-label="Stroke color"
                  disabled={spNode.strokeEnabled === false}
                  value={spNode.strokeColor || '#3b82f6'}
                  onChange={(e) => onUpdateNodeStyle({ strokeEnabled: true, strokeColor: e.target.value })}
                  className="h-6 w-10 cursor-pointer rounded border border-line bg-transparent p-0.5 disabled:opacity-40"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <StrokePatternPicker
                  ariaLabel="Line pattern"
                  value={spNode.strokePattern ?? 'solid'}
                  onChange={(nextPattern) => onUpdateNodeStyle({ strokePattern: nextPattern })}
                />
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min={1}
                    max={8}
                    aria-label="Stroke width"
                    value={spNode.strokeWidth ?? 2}
                    onChange={(e) =>
                      onUpdateNodeStyle({ strokeWidth: Math.max(1, Math.min(8, Number(e.target.value) || 2)) })
                    }
                    className="w-full rounded-md border border-line bg-card px-2 py-1 text-ink"
                  />
                  <span className="text-[10px] text-muted">pt</span>
                </div>
              </div>
            </div>

            {/* Standalone Directional Line Start / End Markers & Bending */}
            {isInteractiveLineShape(selectedNode.data.shapeId) && (() => {
              const lineDefaults = defaultLineGeometryForShape(
                selectedNode.data.shapeId,
                nodeW,
                nodeH,
              );
              const curStart = spNode.lineMarkerStart ?? lineDefaults.markerStart;
              const curEnd = spNode.lineMarkerEnd ?? lineDefaults.markerEnd;
              const curBendMode: DiagramLineBendMode =
                spNode.lineBendMode ??
                (spNode.lineWaypoints === undefined && spNode.lineControl
                  ? 'arc'
                  : lineDefaults.bendMode);
              const curRounded = spNode.lineRounded ?? lineDefaults.roundedCorners;
              const curCornerRadius = spNode.lineCornerRadius ?? lineDefaults.cornerRadius;
              const hasBends =
                Boolean(spNode.lineWaypoints && spNode.lineWaypoints.length > 0) ||
                Boolean(spNode.lineControl);
              return (
                <div className="space-y-2 rounded-lg border border-line/70 bg-card/60 p-2.5">
                  <span className="block font-semibold text-ink">Line Endpoints &amp; Bending</span>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <span className="block text-[10px] text-muted">Start</span>
                      <MarkerPickerPopover
                        ariaLabel="Line start marker"
                        direction="start"
                        value={curStart}
                        onChange={(nextMarker) =>
                          onUpdateNodeStyle({ lineMarkerStart: nextMarker })
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <span className="block text-[10px] text-muted">End</span>
                      <MarkerPickerPopover
                        ariaLabel="Line end marker"
                        direction="end"
                        value={curEnd}
                        onChange={(nextMarker) =>
                          onUpdateNodeStyle({ lineMarkerEnd: nextMarker })
                        }
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-1 pt-0.5">
                    {(
                      [
                        { id: 'polyline', label: 'Bend Pts', title: 'Recursive polyline bend points' },
                        { id: 'curve', label: 'Smooth', title: 'Multi-point smooth spline curve' },
                        { id: 'arc', label: 'Single Arc', title: 'Classic single-midpoint curve' },
                      ] as const
                    ).map((bm) => (
                      <button
                        key={bm.id}
                        type="button"
                        title={bm.title}
                        onClick={() => {
                          const existingWps =
                            spNode.lineWaypoints ??
                            (spNode.lineControl ? [spNode.lineControl] : []);
                          const nextWps = collapseWaypointsForMode(existingWps, bm.id);
                          onUpdateNodeStyle({
                            lineBendMode: bm.id,
                            lineWaypoints: nextWps,
                            lineControl: null,
                          });
                        }}
                        className={cn(
                          'rounded-md border px-1.5 py-1 text-[10px] font-medium transition-colors',
                          curBendMode === bm.id
                            ? 'border-blue bg-blue-wash/70 text-blue-ink'
                            : 'border-line bg-card text-muted hover:text-ink',
                        )}
                      >
                        {bm.label}
                      </button>
                    ))}
                  </div>
                  {curBendMode === 'polyline' && (
                    <div className="space-y-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateNodeStyle({
                            lineRounded: !curRounded,
                            lineCornerRadius: curCornerRadius || 14,
                          })
                        }
                        className={cn(
                          'flex w-full items-center justify-between rounded-md border px-2 py-1 text-[10px] font-medium transition-colors',
                          curRounded
                            ? 'border-blue bg-blue-wash/60 text-blue-ink'
                            : 'border-line bg-card text-muted hover:text-ink',
                        )}
                      >
                        <span>Round Bend Corners</span>
                        <span>{curRounded ? 'On' : 'Off'}</span>
                      </button>
                      {curRounded && (
                        <div className="flex items-center gap-2 text-[10px]">
                          <span className="text-muted">Radius</span>
                          <input
                            type="range"
                            min={4}
                            max={32}
                            step={2}
                            value={curCornerRadius}
                            onChange={(e) =>
                              onUpdateNodeStyle({ lineCornerRadius: Number(e.target.value) })
                            }
                            className="h-1 flex-1 accent-blue"
                          />
                          <span className="w-6 text-right tabular-nums text-muted">
                            {curCornerRadius}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                  {hasBends && (
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateNodeStyle({ lineWaypoints: [], lineControl: null })
                      }
                      className="w-full rounded-md border border-line bg-card px-2 py-1 text-[10px] font-medium text-blue-ink hover:border-blue/50"
                    >
                      Clear Waypoints (Straighten)
                    </button>
                  )}
                </div>
              );
            })()}

            {/* Opacity, Rounded, Shadow */}
            <div className="space-y-2 rounded-lg border border-line/70 bg-card/60 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-ink">Opacity</span>
                <span className="tabular-nums text-muted">{spNode.opacity ?? 100}%</span>
              </div>
              <input
                type="range"
                min={10}
                max={100}
                step={5}
                value={spNode.opacity ?? 100}
                onChange={(e) => onUpdateNodeStyle({ opacity: Number(e.target.value) })}
                className="w-full accent-blue"
              />
              <div className="flex items-center justify-between pt-1">
                <label className="flex items-center gap-1.5 text-ink">
                  <input
                    type="checkbox"
                    checked={Boolean(spNode.shadow)}
                    onChange={(e) => onUpdateNodeStyle({ shadow: e.target.checked })}
                    className="size-3.5 accent-blue"
                  />
                  <span>Shadow</span>
                </label>
                <label className="flex items-center gap-1.5 text-ink">
                  <input
                    type="checkbox"
                    checked={spNode.rounded !== false}
                    onChange={(e) => onUpdateNodeStyle({ rounded: e.target.checked })}
                    className="size-3.5 accent-blue"
                  />
                  <span>Rounded</span>
                </label>
              </div>
            </div>

            {/* Copy / Paste / Default Style */}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={onCopyNodeStyle}
                className="rounded-md border border-line bg-card px-2 py-1.5 font-medium text-ink hover:border-blue/50"
              >
                Copy Style
              </button>
              <button
                type="button"
                disabled={!hasCopiedNodeStyle}
                onClick={onPasteNodeStyle}
                className="rounded-md border border-line bg-card px-2 py-1.5 font-medium text-ink hover:border-blue/50 disabled:opacity-40"
              >
                Paste Style
              </button>
              <button
                type="button"
                onClick={onSetDefaultNodeStyle}
                className="col-span-2 rounded-md border border-line bg-card px-2 py-1.5 font-medium text-blue-ink hover:border-blue/50"
              >
                Set as Default Style
              </button>
            </div>
          </>
        )}

        {selectedNode && tab === 'text' && (
          <>
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-ink">Label</span>
                <div className="flex items-center gap-2">
                  {(spNode.labelOffsetX || spNode.labelOffsetY) ? (
                    <button
                      type="button"
                      onClick={() => onUpdateNodeStyle({ labelOffsetX: 0, labelOffsetY: 0 })}
                      className="text-[10px] font-medium text-blue-ink hover:underline"
                    >
                      Reset Position
                    </button>
                  ) : null}
                  {selectedNode.data.label ? (
                    <button
                      type="button"
                      onClick={() => onUpdateNode({ label: '' })}
                      className="text-[10px] font-medium text-coral hover:underline"
                    >
                      Clear Label
                    </button>
                  ) : null}
                </div>
              </div>
              <input
                type="text"
                value={selectedNode.data.label ?? ''}
                onChange={(e) => onUpdateNode({ label: e.target.value })}
                placeholder="Type text or leave blank…"
                className="w-full rounded-lg border border-line bg-card px-2.5 py-1.5 text-caption text-ink focus:border-blue focus:outline-none"
              />
            </div>

            <label className="block space-y-1">
              <span className="font-semibold text-ink">
                {selectedShapeDef?.cardKind === 'er-table'
                  ? 'Columns (PK | name | TYPE per line)'
                  : selectedShapeDef?.cardKind === 'c4'
                    ? '[Technology Tag] | Description'
                    : selectedShapeDef?.supportsCompartments
                      ? 'Members (separate with | )'
                      : 'Subtitle / Details'}
              </span>
              <textarea
                rows={2}
                value={selectedNode.data.subtitle ?? ''}
                onChange={(e) => onUpdateNode({ subtitle: e.target.value })}
                className="w-full resize-y rounded-lg border border-line bg-card px-2.5 py-1.5 text-caption text-ink focus:border-blue focus:outline-none"
              />
            </label>

            {/* Font Family & Size */}
            <div className="space-y-2 rounded-lg border border-line/70 bg-card/60 p-2.5">
              <span className="block font-semibold text-ink">Font</span>
              <div className="grid grid-cols-3 gap-1.5">
                <select
                  aria-label="Font family"
                  value={spNode.fontFamily ?? 'sans'}
                  onChange={(e) =>
                    onUpdateNodeStyle({ fontFamily: e.target.value as DiagramFontFamily })
                  }
                  className="col-span-2 rounded-md border border-line bg-card px-2 py-1 text-ink"
                >
                  <option value="sans">Sans-Serif</option>
                  <option value="serif">Serif</option>
                  <option value="mono">Monospace</option>
                  <option value="hand">Handwritten</option>
                </select>
                <input
                  type="number"
                  min={9}
                  max={32}
                  aria-label="Font size"
                  value={spNode.fontSize ?? 13}
                  onChange={(e) =>
                    onUpdateNodeStyle({ fontSize: Math.max(9, Math.min(32, Number(e.target.value) || 13)) })
                  }
                  className="rounded-md border border-line bg-card px-2 py-1 text-ink"
                />
              </div>

              {/* Bold / Italic / Underline + Align */}
              <div className="flex items-center justify-between gap-1 pt-1">
                <div className="inline-flex rounded-md border border-line bg-card p-0.5">
                  <button
                    type="button"
                    aria-label="Bold"
                    onClick={() => onUpdateNodeStyle({ fontBold: spNode.fontBold === false })}
                    className={cn(
                      'rounded p-1',
                      spNode.fontBold !== false ? 'bg-blue-wash text-blue-ink' : 'text-muted',
                    )}
                  >
                    <Bold className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Italic"
                    onClick={() => onUpdateNodeStyle({ fontItalic: !spNode.fontItalic })}
                    className={cn(
                      'rounded p-1',
                      spNode.fontItalic ? 'bg-blue-wash text-blue-ink' : 'text-muted',
                    )}
                  >
                    <Italic className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Underline"
                    onClick={() => onUpdateNodeStyle({ fontUnderline: !spNode.fontUnderline })}
                    className={cn(
                      'rounded p-1',
                      spNode.fontUnderline ? 'bg-blue-wash text-blue-ink' : 'text-muted',
                    )}
                  >
                    <Underline className="size-3.5" />
                  </button>
                </div>

                <div className="inline-flex rounded-md border border-line bg-card p-0.5">
                  {(
                    [
                      { id: 'left', icon: AlignLeft },
                      { id: 'center', icon: AlignCenter },
                      { id: 'right', icon: AlignRight },
                    ] as const
                  ).map((al) => {
                    const Icon = al.icon;
                    return (
                      <button
                        key={al.id}
                        type="button"
                        aria-label={`Align ${al.id}`}
                        onClick={() => onUpdateNodeStyle({ textAlign: al.id })}
                        className={cn(
                          'rounded p-1',
                          (spNode.textAlign ?? 'center') === al.id
                            ? 'bg-blue-wash text-blue-ink'
                            : 'text-muted',
                        )}
                      >
                        <Icon className="size-3.5" />
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Position + Vertical Align */}
              <div className="grid grid-cols-2 gap-1.5 pt-1">
                <label className="space-y-0.5">
                  <span className="text-[10px] text-muted">Position</span>
                  <select
                    value={spNode.labelPosition ?? 'auto'}
                    onChange={(e) =>
                      onUpdateNodeStyle({
                        labelPosition: e.target.value as DiagramLabelPosition,
                      })
                    }
                    className="w-full rounded-md border border-line bg-card px-1.5 py-1 text-ink"
                  >
                    <option value="auto">Auto</option>
                    <option value="center">Inside Center</option>
                    <option value="top">Top</option>
                    <option value="bottom">Bottom</option>
                    <option value="left">Left</option>
                    <option value="right">Right</option>
                  </select>
                </label>
                <label className="space-y-0.5">
                  <span className="text-[10px] text-muted">Vertical Align</span>
                  <select
                    value={spNode.verticalAlign ?? 'middle'}
                    onChange={(e) =>
                      onUpdateNodeStyle({
                        verticalAlign: e.target.value as DiagramNodeStyleProps['verticalAlign'],
                      })
                    }
                    className="w-full rounded-md border border-line bg-card px-1.5 py-1 text-ink"
                  >
                    <option value="top">Top</option>
                    <option value="middle">Middle</option>
                    <option value="bottom">Bottom</option>
                  </select>
                </label>
              </div>
            </div>

            {/* Font Color, Label Bg, Text Opacity */}
            <div className="space-y-2 rounded-lg border border-line/70 bg-card/60 p-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-ink">Font Color</span>
                <input
                  type="color"
                  aria-label="Font color"
                  value={spNode.fontColor || '#e2e8f0'}
                  onChange={(e) => onUpdateNodeStyle({ fontColor: e.target.value })}
                  className="h-6 w-10 cursor-pointer rounded border border-line bg-transparent p-0.5"
                />
              </div>
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 text-ink">
                  <input
                    type="checkbox"
                    checked={Boolean(spNode.labelBgEnabled)}
                    onChange={(e) => onUpdateNodeStyle({ labelBgEnabled: e.target.checked })}
                    className="size-3.5 accent-blue"
                  />
                  <span>Label Background</span>
                </label>
                {spNode.labelBgEnabled && (
                  <input
                    type="color"
                    aria-label="Label background color"
                    value={spNode.labelBgColor || '#0f172a'}
                    onChange={(e) => onUpdateNodeStyle({ labelBgColor: e.target.value })}
                    className="h-6 w-8 cursor-pointer rounded border border-line bg-transparent p-0.5"
                  />
                )}
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-ink">Text Opacity</span>
                  <span className="tabular-nums text-muted">{spNode.textOpacity ?? 100}%</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={100}
                  step={5}
                  value={spNode.textOpacity ?? 100}
                  onChange={(e) => onUpdateNodeStyle({ textOpacity: Number(e.target.value) })}
                  className="w-full accent-blue"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={onCopyNodeTextStyle}
                className="rounded-md border border-line bg-card px-2 py-1.5 font-medium text-ink hover:border-blue/50"
              >
                Copy Text Style
              </button>
              <button
                type="button"
                disabled={!hasCopiedNodeText}
                onClick={onPasteNodeTextStyle}
                className="rounded-md border border-line bg-card px-2 py-1.5 font-medium text-ink hover:border-blue/50 disabled:opacity-40"
              >
                Paste Text
              </button>
              <button
                type="button"
                onClick={onClearNodeTextFormatting}
                className="col-span-2 rounded-md border border-line bg-card px-2 py-1.5 font-medium text-muted hover:text-ink"
              >
                Clear Formatting
              </button>
              {onAddTextBoxBelow && selectedNode.data.shapeId !== 'core.text' && (
                <button
                  type="button"
                  onClick={onAddTextBoxBelow}
                  className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-md border border-blue/40 bg-blue-wash/50 px-2 py-1.5 font-semibold text-blue-ink hover:bg-blue-wash"
                >
                  <Type className="size-3.5" aria-hidden="true" />
                  <span>+ Add Separate Text Box Below</span>
                </button>
              )}
            </div>
          </>
        )}

        {selectedNode && tab === 'arrange' && (
          <>
            {/* Z-Order */}
            <div className="space-y-1.5">
              <span className="block font-semibold text-ink">Layer Order</span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => onZOrderNode('front')}
                  className="inline-flex items-center justify-center gap-1 rounded-md border border-line bg-card px-2 py-1.5 text-ink hover:border-blue/50"
                >
                  <ArrowUpToLine className="size-3" /> To Front
                </button>
                <button
                  type="button"
                  onClick={() => onZOrderNode('back')}
                  className="inline-flex items-center justify-center gap-1 rounded-md border border-line bg-card px-2 py-1.5 text-ink hover:border-blue/50"
                >
                  <ArrowDownToLine className="size-3" /> To Back
                </button>
                <button
                  type="button"
                  onClick={() => onZOrderNode('forward')}
                  className="rounded-md border border-line bg-card px-2 py-1.5 text-ink hover:border-blue/50"
                >
                  Bring Forward
                </button>
                <button
                  type="button"
                  onClick={() => onZOrderNode('backward')}
                  className="rounded-md border border-line bg-card px-2 py-1.5 text-ink hover:border-blue/50"
                >
                  Send Backward
                </button>
              </div>
            </div>

            {/* Size & Position */}
            <div className="space-y-2 rounded-lg border border-line/70 bg-card/60 p-2.5">
              <span className="block font-semibold text-ink">Size &amp; Position</span>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-0.5">
                  <span className="text-[10px] text-muted">Width (px)</span>
                  <input
                    type="number"
                    min={24}
                    max={1200}
                    value={nodeW}
                    onChange={(e) => onUpdateNodeRect({ width: Math.max(24, Number(e.target.value) || nodeW) })}
                    className="w-full rounded-md border border-line bg-card px-2 py-1 text-ink"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-[10px] text-muted">Height (px)</span>
                  <input
                    type="number"
                    min={24}
                    max={1200}
                    value={nodeH}
                    onChange={(e) => onUpdateNodeRect({ height: Math.max(24, Number(e.target.value) || nodeH) })}
                    className="w-full rounded-md border border-line bg-card px-2 py-1 text-ink"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-[10px] text-muted">Left (X)</span>
                  <input
                    type="number"
                    value={nodeX}
                    onChange={(e) => onUpdateNodeRect({ x: Number(e.target.value) || 0 })}
                    className="w-full rounded-md border border-line bg-card px-2 py-1 text-ink"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-[10px] text-muted">Top (Y)</span>
                  <input
                    type="number"
                    value={nodeY}
                    onChange={(e) => onUpdateNodeRect({ y: Number(e.target.value) || 0 })}
                    className="w-full rounded-md border border-line bg-card px-2 py-1 text-ink"
                  />
                </label>
              </div>
              <label className="flex items-center gap-2 pt-0.5 text-ink">
                <input
                  type="checkbox"
                  checked={spNode.aspectLocked ?? Boolean(selectedShapeDef?.aspectLocked)}
                  onChange={(e) => onUpdateNodeStyle({ aspectLocked: e.target.checked })}
                  className="size-3.5 accent-blue"
                />
                <span>Constrain Proportions</span>
              </label>
            </div>

            {/* Rotation & Flip */}
            <div className="space-y-2 rounded-lg border border-line/70 bg-card/60 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-ink">Rotation</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateNodeStyle({ rotation: ((spNode.rotation ?? 0) - 90 + 360) % 360 })
                    }
                    title="Rotate -90°"
                    className="rounded border border-line bg-card p-1 text-ink hover:border-blue/50"
                  >
                    <RotateCcw className="size-3" />
                  </button>
                  <input
                    type="number"
                    min={0}
                    max={360}
                    value={spNode.rotation ?? 0}
                    onChange={(e) =>
                      onUpdateNodeStyle({ rotation: ((Number(e.target.value) || 0) % 360 + 360) % 360 })
                    }
                    className="w-12 rounded border border-line bg-card px-1.5 py-0.5 text-center text-ink"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateNodeStyle({ rotation: ((spNode.rotation ?? 0) + 90) % 360 })
                    }
                    title="Rotate +90°"
                    className="rounded border border-line bg-card p-1 text-ink hover:border-blue/50"
                  >
                    <RotateCw className="size-3" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => onUpdateNodeStyle({ flipH: !spNode.flipH })}
                  className={cn(
                    'inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 font-medium',
                    spNode.flipH
                      ? 'border-blue bg-blue-wash/60 text-blue-ink'
                      : 'border-line bg-card text-ink',
                  )}
                >
                  <FlipHorizontal2 className="size-3.5" /> Flip H
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateNodeStyle({ flipV: !spNode.flipV })}
                  className={cn(
                    'inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 font-medium',
                    spNode.flipV
                      ? 'border-blue bg-blue-wash/60 text-blue-ink'
                      : 'border-line bg-card text-ink',
                  )}
                >
                  <FlipVertical2 className="size-3.5" /> Flip V
                </button>
              </div>
            </div>

            {/* Utility Actions */}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={onSnapNodeToGrid}
                className="col-span-2 rounded-md border border-line bg-card px-2 py-1.5 font-medium text-ink hover:border-blue/50"
              >
                Snap to Grid (16px)
              </button>
              <button
                type="button"
                onClick={onCopyNodeSize}
                className="rounded-md border border-line bg-card px-2 py-1.5 font-medium text-ink hover:border-blue/50"
              >
                Copy Size
              </button>
              <button
                type="button"
                disabled={!hasCopiedNodeSize}
                onClick={onPasteNodeSize}
                className="rounded-md border border-line bg-card px-2 py-1.5 font-medium text-ink hover:border-blue/50 disabled:opacity-40"
              >
                Paste Size
              </button>
              <button
                type="button"
                onClick={onToggleNodeLock}
                className={cn(
                  'col-span-2 inline-flex items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 font-semibold',
                  nodeLocked
                    ? 'border-amber-500/60 bg-sunny-wash/60 text-amber-ink'
                    : 'border-line bg-card text-ink hover:border-blue/50',
                )}
              >
                {nodeLocked ? <Unlock className="size-3.5" /> : <Lock className="size-3.5" />}
                <span>{nodeLocked ? 'Unlock Shape' : 'Lock / Freeze'}</span>
              </button>
            </div>
          </>
        )}

        {/* ================================================================ */}
        {/* CONNECTOR (EDGE) FORMAT PANEL                                    */}
        {/* ================================================================ */}
        {selectedEdge && tab === 'style' && (
          <>
            <div className="space-y-1.5">
              <span className="block font-semibold text-ink">Connector Presets</span>
              <div className="grid grid-cols-3 gap-1.5">
                {EDGE_STYLE_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      onUpdateEdgeStyle({
                        strokeColor: p.color,
                        strokePattern: p.pattern ?? 'solid',
                      });
                      onUpdateEdge({ animated: Boolean(p.animated) });
                    }}
                    className="flex items-center gap-1.5 rounded-md border border-line bg-card px-2 py-1 text-[10px] font-medium text-ink hover:border-blue/50"
                  >
                    <span
                      className="size-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: p.color }}
                    />
                    <span className="truncate">{p.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* UML & ERD Notation Presets */}
            <div className="space-y-1.5">
              <span className="block font-semibold text-ink">UML &amp; ERD Notations</span>
              <div className="grid grid-cols-2 gap-1.5">
                {NOTATION_EDGE_PRESETS.map((np) => (
                  <button
                    key={np.label}
                    type="button"
                    onClick={() =>
                      onUpdateEdgeStyle({
                        strokePattern: np.pattern,
                        markerStart: np.markerStart,
                        markerEnd: np.markerEnd,
                      })
                    }
                    className="rounded-md border border-line bg-card px-2 py-1 text-left text-[10px] font-medium text-ink hover:border-blue/50"
                  >
                    {np.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Waypoint Routing */}
            <div className="space-y-1.5">
              <span className="block font-semibold text-ink">Routing</span>
              <div className="grid grid-cols-4 gap-1">
                {(
                  [
                    { id: 'smoothstep', label: 'Rounded' },
                    { id: 'step', label: 'Sharp' },
                    { id: 'default', label: 'Curved' },
                    { id: 'straight', label: 'Straight' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onUpdateEdge({ routing: opt.id })}
                    className={cn(
                      'rounded-md border px-1.5 py-1 text-[10px] font-medium transition-colors',
                      edgeRouting === opt.id
                        ? 'border-blue bg-blue-wash/70 text-blue-ink'
                        : 'border-line bg-card text-muted hover:text-ink',
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {(() => {
                const activeBendMode: DiagramLineBendMode =
                  spEdge.bendMode ??
                  (Math.abs(spEdge.curveOffsetX ?? 0) > 1 ||
                  Math.abs(spEdge.curveOffsetY ?? 0) > 1
                    ? 'arc'
                    : 'polyline');
                const curRounded = spEdge.roundedCorners ?? edgeRouting === 'smoothstep';
                const curCornerRadius = spEdge.cornerRadius ?? 12;
                return (
                  <>
                    <div className="grid grid-cols-3 gap-1 pt-1">
                      {(
                        [
                          { id: 'polyline', label: 'Bend Pts', title: 'Recursive polyline bend points' },
                          { id: 'curve', label: 'Smooth', title: 'Multi-point smooth spline curve' },
                          { id: 'arc', label: 'Single Arc', title: 'Classic single-midpoint curve' },
                        ] as const
                      ).map((bm) => (
                        <button
                          key={bm.id}
                          type="button"
                          title={bm.title}
                          onClick={() => {
                            const nextWps = spEdge.waypoints
                              ? collapseWaypointsForMode(spEdge.waypoints, bm.id)
                              : undefined;
                            onUpdateEdgeStyle({
                              bendMode: bm.id,
                              ...(nextWps ? { waypoints: nextWps } : {}),
                            });
                          }}
                          className={cn(
                            'rounded-md border px-1.5 py-1 text-[10px] font-medium transition-colors',
                            activeBendMode === bm.id
                              ? 'border-blue bg-blue-wash/70 text-blue-ink'
                              : 'border-line bg-card text-muted hover:text-ink',
                          )}
                        >
                          {bm.label}
                        </button>
                      ))}
                    </div>
                    {activeBendMode === 'polyline' && (
                      <div className="space-y-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateEdgeStyle({
                              roundedCorners: !curRounded,
                              cornerRadius: curCornerRadius || 12,
                            })
                          }
                          className={cn(
                            'flex w-full items-center justify-between rounded-md border px-2 py-1 text-[10px] font-medium transition-colors',
                            curRounded
                              ? 'border-blue bg-blue-wash/60 text-blue-ink'
                              : 'border-line bg-card text-muted hover:text-ink',
                          )}
                        >
                          <span>Round Bend Corners</span>
                          <span>{curRounded ? 'On' : 'Off'}</span>
                        </button>
                        {curRounded && (
                          <div className="flex items-center gap-2 text-[10px]">
                            <span className="text-muted">Radius</span>
                            <input
                              type="range"
                              min={4}
                              max={32}
                              step={2}
                              value={curCornerRadius}
                              onChange={(e) =>
                                onUpdateEdgeStyle({ cornerRadius: Number(e.target.value) })
                              }
                              className="h-1 flex-1 accent-blue"
                            />
                            <span className="w-6 text-right tabular-nums text-muted">
                              {curCornerRadius}
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                );
              })()}
              {(Boolean(spEdge.waypoints && spEdge.waypoints.length > 0) ||
                Math.abs(spEdge.curveOffsetX ?? 0) > 1 ||
                Math.abs(spEdge.curveOffsetY ?? 0) > 1) && (
                <button
                  type="button"
                  onClick={() =>
                    onUpdateEdgeStyle({ waypoints: [], curveOffsetX: 0, curveOffsetY: 0 })
                  }
                  className="w-full rounded-md border border-line bg-card px-2 py-1 text-[10px] font-medium text-blue-ink hover:border-blue/50"
                >
                  Clear Waypoints
                </button>
              )}
            </div>

            {/* Line Stroke, Color & Pattern */}
            <div className="space-y-2 rounded-lg border border-line/70 bg-card/60 p-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-ink">Line Color</span>
                <input
                  type="color"
                  aria-label="Connector color"
                  value={spEdge.strokeColor || '#64748b'}
                  onChange={(e) => onUpdateEdgeStyle({ strokeColor: e.target.value })}
                  className="h-6 w-10 cursor-pointer rounded border border-line bg-transparent p-0.5"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <StrokePatternPicker
                  ariaLabel="Connector line pattern"
                  value={spEdge.strokePattern ?? 'solid'}
                  onChange={(nextPattern) => onUpdateEdgeStyle({ strokePattern: nextPattern })}
                />
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min={1}
                    max={8}
                    aria-label="Connector width"
                    value={spEdge.strokeWidth ?? 2}
                    onChange={(e) =>
                      onUpdateEdgeStyle({ strokeWidth: Math.max(1, Math.min(8, Number(e.target.value) || 2)) })
                    }
                    className="w-full rounded-md border border-line bg-card px-2 py-1 text-ink"
                  />
                  <span className="text-[10px] text-muted">pt</span>
                </div>
              </div>
            </div>

            {/* Line Start & Line End Markers + Sizes */}
            <div className="space-y-2 rounded-lg border border-line/70 bg-card/60 p-2.5">
              <span className="block font-semibold text-ink">Start &amp; End Arrows</span>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <span className="block text-[10px] text-muted">Start</span>
                  <MarkerPickerPopover
                    ariaLabel="Start marker"
                    direction="start"
                    value={spEdge.markerStart ?? 'none'}
                    onChange={(nextMarker) => onUpdateEdgeStyle({ markerStart: nextMarker })}
                  />
                </div>
                <div className="space-y-1">
                  <span className="block text-[10px] text-muted">End</span>
                  <MarkerPickerPopover
                    ariaLabel="End marker"
                    direction="end"
                    value={spEdge.markerEnd ?? 'arrowclosed'}
                    onChange={(nextMarker) => onUpdateEdgeStyle({ markerEnd: nextMarker })}
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 items-center gap-1.5">
                <span className="text-[10px] text-muted">Size</span>
                <input
                  type="number"
                  min={8}
                  max={32}
                  aria-label="Start marker size"
                  value={spEdge.markerStartSize ?? 14}
                  onChange={(e) =>
                    onUpdateEdgeStyle({ markerStartSize: Math.max(8, Math.min(32, Number(e.target.value) || 14)) })
                  }
                  className="rounded-md border border-line bg-card px-2 py-1 text-ink"
                />
                <input
                  type="number"
                  min={8}
                  max={32}
                  aria-label="End marker size"
                  value={spEdge.markerEndSize ?? 14}
                  onChange={(e) =>
                    onUpdateEdgeStyle({ markerEndSize: Math.max(8, Math.min(32, Number(e.target.value) || 14)) })
                  }
                  className="rounded-md border border-line bg-card px-2 py-1 text-ink"
                />
              </div>
            </div>

            {/* Opacity, Animated, Shadow */}
            <div className="space-y-2 rounded-lg border border-line/70 bg-card/60 p-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-ink">Opacity</span>
                <span className="tabular-nums text-muted">{spEdge.opacity ?? 100}%</span>
              </div>
              <input
                type="range"
                min={10}
                max={100}
                step={5}
                value={spEdge.opacity ?? 100}
                onChange={(e) => onUpdateEdgeStyle({ opacity: Number(e.target.value) })}
                className="w-full accent-blue"
              />
              <div className="flex items-center justify-between pt-1">
                <label className="flex items-center gap-1.5 text-ink">
                  <input
                    type="checkbox"
                    checked={Boolean(selectedEdge.animated)}
                    onChange={(e) => onUpdateEdge({ animated: e.target.checked })}
                    className="size-3.5 accent-blue"
                  />
                  <span>Animated Flow</span>
                </label>
                <label className="flex items-center gap-1.5 text-ink">
                  <input
                    type="checkbox"
                    checked={Boolean(spEdge.shadow)}
                    onChange={(e) => onUpdateEdgeStyle({ shadow: e.target.checked })}
                    className="size-3.5 accent-blue"
                  />
                  <span>Shadow</span>
                </label>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={onCopyEdgeStyle}
                className="rounded-md border border-line bg-card px-2 py-1.5 font-medium text-ink hover:border-blue/50"
              >
                Copy Style
              </button>
              <button
                type="button"
                disabled={!hasCopiedEdgeStyle}
                onClick={onPasteEdgeStyle}
                className="rounded-md border border-line bg-card px-2 py-1.5 font-medium text-ink hover:border-blue/50 disabled:opacity-40"
              >
                Paste Style
              </button>
              <button
                type="button"
                onClick={onSetDefaultEdgeStyle}
                className="col-span-2 rounded-md border border-line bg-card px-2 py-1.5 font-medium text-blue-ink hover:border-blue/50"
              >
                Set New Connection Default
              </button>
            </div>
          </>
        )}

        {selectedEdge && tab === 'text' && (
          <>
            <label className="block space-y-1">
              <span className="font-semibold text-ink">Edge Label</span>
              <input
                type="text"
                value={typeof selectedEdge.label === 'string' ? selectedEdge.label : ''}
                onChange={(e) => onUpdateEdge({ label: e.target.value })}
                placeholder="e.g. calls, implements, Yes"
                className="w-full rounded-lg border border-line bg-card px-2.5 py-1.5 text-caption text-ink focus:border-blue focus:outline-none"
              />
            </label>

            <div className="space-y-2 rounded-lg border border-line/70 bg-card/60 p-2.5">
              <span className="block font-semibold text-ink">Font</span>
              <div className="grid grid-cols-3 gap-1.5">
                <select
                  aria-label="Edge font family"
                  value={spEdge.fontFamily ?? 'sans'}
                  onChange={(e) =>
                    onUpdateEdgeStyle({ fontFamily: e.target.value as DiagramFontFamily })
                  }
                  className="col-span-2 rounded-md border border-line bg-card px-2 py-1 text-ink"
                >
                  <option value="sans">Sans-Serif</option>
                  <option value="serif">Serif</option>
                  <option value="mono">Monospace</option>
                  <option value="hand">Handwritten</option>
                </select>
                <input
                  type="number"
                  min={9}
                  max={24}
                  aria-label="Edge font size"
                  value={spEdge.fontSize ?? 11}
                  onChange={(e) =>
                    onUpdateEdgeStyle({ fontSize: Math.max(9, Math.min(24, Number(e.target.value) || 11)) })
                  }
                  className="rounded-md border border-line bg-card px-2 py-1 text-ink"
                />
              </div>

              <div className="flex items-center gap-1 pt-1">
                <button
                  type="button"
                  onClick={() => onUpdateEdgeStyle({ fontBold: !spEdge.fontBold })}
                  className={cn(
                    'rounded border border-line px-2 py-1',
                    spEdge.fontBold ? 'bg-blue-wash text-blue-ink' : 'bg-card text-muted',
                  )}
                >
                  <Bold className="size-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateEdgeStyle({ fontItalic: !spEdge.fontItalic })}
                  className={cn(
                    'rounded border border-line px-2 py-1',
                    spEdge.fontItalic ? 'bg-blue-wash text-blue-ink' : 'bg-card text-muted',
                  )}
                >
                  <Italic className="size-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateEdgeStyle({ fontUnderline: !spEdge.fontUnderline })}
                  className={cn(
                    'rounded border border-line px-2 py-1',
                    spEdge.fontUnderline ? 'bg-blue-wash text-blue-ink' : 'bg-card text-muted',
                  )}
                >
                  <Underline className="size-3.5" />
                </button>
              </div>
            </div>

            <div className="space-y-2 rounded-lg border border-line/70 bg-card/60 p-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-ink">Font Color</span>
                <input
                  type="color"
                  aria-label="Edge font color"
                  value={spEdge.fontColor || '#e2e8f0'}
                  onChange={(e) => onUpdateEdgeStyle({ fontColor: e.target.value })}
                  className="h-6 w-10 cursor-pointer rounded border border-line bg-transparent p-0.5"
                />
              </div>
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 text-ink">
                  <input
                    type="checkbox"
                    checked={spEdge.labelBgEnabled !== false}
                    onChange={(e) => onUpdateEdgeStyle({ labelBgEnabled: e.target.checked })}
                    className="size-3.5 accent-blue"
                  />
                  <span>Solid Background</span>
                </label>
                {spEdge.labelBgEnabled !== false && (
                  <input
                    type="color"
                    aria-label="Edge label background"
                    value={spEdge.labelBgColor || '#0f172a'}
                    onChange={(e) => onUpdateEdgeStyle({ labelBgColor: e.target.value })}
                    className="h-6 w-8 cursor-pointer rounded border border-line bg-transparent p-0.5"
                  />
                )}
              </div>
              <div className="flex items-center justify-between">
                <span className="text-ink">Border Color</span>
                <input
                  type="color"
                  aria-label="Edge label border color"
                  value={spEdge.labelBorderColor || '#334155'}
                  onChange={(e) => onUpdateEdgeStyle({ labelBorderColor: e.target.value })}
                  className="h-6 w-8 cursor-pointer rounded border border-line bg-transparent p-0.5"
                />
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-ink">Text Opacity</span>
                  <span className="tabular-nums text-muted">{spEdge.textOpacity ?? 100}%</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={100}
                  step={5}
                  value={spEdge.textOpacity ?? 100}
                  onChange={(e) => onUpdateEdgeStyle({ textOpacity: Number(e.target.value) })}
                  className="w-full accent-blue"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={onCopyEdgeTextStyle}
                className="rounded-md border border-line bg-card px-2 py-1.5 font-medium text-ink hover:border-blue/50"
              >
                Copy Text Style
              </button>
              <button
                type="button"
                disabled={!hasCopiedEdgeText}
                onClick={onPasteEdgeTextStyle}
                className="rounded-md border border-line bg-card px-2 py-1.5 font-medium text-ink hover:border-blue/50 disabled:opacity-40"
              >
                Paste Text
              </button>
              <button
                type="button"
                onClick={onClearEdgeTextFormatting}
                className="col-span-2 rounded-md border border-line bg-card px-2 py-1.5 font-medium text-muted hover:text-ink"
              >
                Clear Formatting
              </button>
            </div>
          </>
        )}

        {selectedEdge && tab === 'arrange' && (
          <>
            <div className="space-y-1.5">
              <span className="block font-semibold text-ink">Layer Order</span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => onZOrderEdge('front')}
                  className="inline-flex items-center justify-center gap-1 rounded-md border border-line bg-card px-2 py-1.5 text-ink hover:border-blue/50"
                >
                  <ArrowUpToLine className="size-3" /> To Front
                </button>
                <button
                  type="button"
                  onClick={() => onZOrderEdge('back')}
                  className="inline-flex items-center justify-center gap-1 rounded-md border border-line bg-card px-2 py-1.5 text-ink hover:border-blue/50"
                >
                  <ArrowDownToLine className="size-3" /> To Back
                </button>
                <button
                  type="button"
                  onClick={() => onZOrderEdge('forward')}
                  className="rounded-md border border-line bg-card px-2 py-1.5 text-ink hover:border-blue/50"
                >
                  Bring Forward
                </button>
                <button
                  type="button"
                  onClick={() => onZOrderEdge('backward')}
                  className="rounded-md border border-line bg-card px-2 py-1.5 text-ink hover:border-blue/50"
                >
                  Send Backward
                </button>
              </div>
            </div>

            <div className="space-y-1.5 rounded-lg border border-line/70 bg-card/60 p-2.5">
              <span className="block font-semibold text-ink">Direction</span>
              <button
                type="button"
                onClick={onReverseEdge}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-line bg-card px-2 py-1.5 font-medium text-ink hover:border-blue/50"
              >
                <ArrowLeftRight className="size-3.5 text-blue-ink" />
                <span>Reverse Direction</span>
              </button>
            </div>

            <div className="space-y-1.5">
              <button
                type="button"
                onClick={onResetEdgeStyle}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-line bg-card px-2 py-1.5 font-medium text-ink hover:border-blue/50"
              >
                <Redo className="size-3.5" />
                <span>Reset Edge Style</span>
              </button>
              <button
                type="button"
                onClick={onToggleEdgeLock}
                className={cn(
                  'inline-flex w-full items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 font-semibold',
                  edgeLocked
                    ? 'border-amber-500/60 bg-sunny-wash/60 text-amber-ink'
                    : 'border-line bg-card text-ink hover:border-blue/50',
                )}
              >
                {edgeLocked ? <Unlock className="size-3.5" /> : <Lock className="size-3.5" />}
                <span>{edgeLocked ? 'Unlock Connector' : 'Lock / Freeze'}</span>
              </button>
            </div>

            <div className="rounded-lg border border-dashed border-line/70 bg-paper/50 p-2.5 text-[10px] leading-relaxed text-muted">
              <div className="flex items-center gap-1.5 font-semibold text-ink">
                <ArrowUpDown className="size-3 text-blue-ink" /> Tip
              </div>
              Drag either endpoint onto any node port or double-click the edge label to edit inline.
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
