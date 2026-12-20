'use client';

import {
  Handle,
  type NodeProps,
  Position,
  useConnection,
  useReactFlow,
  useUpdateNodeInternals,
} from '@xyflow/react';
import { Lock, X } from 'lucide-react';
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { InteractiveLineNode } from '@/components/files/diagram/InteractiveLineNode';
import { ParametricShapeSvg } from '@/components/files/diagram/ParametricShapeSvg';
import { ShapeTransformControls } from '@/components/files/diagram/ShapeTransformControls';
import type {
  DiagramFontFamily,
  DiagramNodeColor,
  DiagramNodeStyleProps,
} from '@/lib/api/endpoints';
import { legacyShapeToCoreId } from '@/lib/diagram/coreShapes';
import { customShapeToDefinition, getCustomShape } from '@/lib/diagram/customShapesStore';
import { isInteractiveLineShape } from '@/lib/diagram/lineGeometry';
import {
  buildShapeContourPorts,
  shouldUseMeasuredSvgContour,
} from '@/lib/diagram/shapeBoundary';
import { computeAutoInsideFontSize } from '@/lib/diagram/shapeDefaults';
import {
  ensureShapeLoaded,
  getShapeDefinition,
  useShapeRegistryVersion,
} from '@/lib/diagram/shapeRegistry';
import {
  ensureSvgContourMeasured,
  useSvgContourVersion,
} from '@/lib/diagram/svgContourSampler';
import { sanitizeSvgMarkup } from '@/lib/diagram/svgSanitize';
import { cssBorderStyleFor, strokeDashArrayFor } from '@/lib/diagram/strokePatterns';
import type { NormalizedPort } from '@/lib/diagram/types';
import { cn } from '@/lib/utils/cn';
import type { DiagramRFNode } from '@/lib/utils/diagramLayout';

const COLOR_VARIANTS: Record<
  DiagramNodeColor,
  {
    strokeHex: string;
    fillVar: string;
    headerVar: string;
    borderClass: string;
    headerClass: string;
    tagClass: string;
  }
> = {
  slate: {
    strokeHex: '#64748b',
    fillVar: 'var(--card)',
    headerVar: 'rgba(100, 116, 139, 0.16)',
    borderClass: 'border-slate-500/75',
    headerClass: 'bg-slate-500/15',
    tagClass: 'text-slate-500 dark:text-slate-300',
  },
  blue: {
    strokeHex: 'var(--blue)',
    fillVar: 'var(--card)',
    headerVar: 'var(--blue-wash)',
    borderClass: 'border-blue/65',
    headerClass: 'bg-blue-wash/85',
    tagClass: 'text-blue-ink',
  },
  mint: {
    strokeHex: 'var(--mint)',
    fillVar: 'var(--card)',
    headerVar: 'var(--mint-wash)',
    borderClass: 'border-mint/65',
    headerClass: 'bg-mint-wash/85',
    tagClass: 'text-mint-ink',
  },
  amber: {
    strokeHex: '#f59e0b',
    fillVar: 'var(--card)',
    headerVar: 'rgba(245, 158, 11, 0.18)',
    borderClass: 'border-amber-500/80',
    headerClass: 'bg-amber-500/18',
    tagClass: 'text-amber-ink',
  },
  coral: {
    strokeHex: 'var(--coral)',
    fillVar: 'var(--card)',
    headerVar: 'var(--coral-wash)',
    borderClass: 'border-coral/65',
    headerClass: 'bg-coral-wash/85',
    tagClass: 'text-coral-ink',
  },
  purple: {
    strokeHex: '#6366f1',
    fillVar: 'var(--card)',
    headerVar: 'rgba(99, 102, 241, 0.14)',
    borderClass: 'border-indigo-400/75',
    headerClass: 'bg-indigo-500/15',
    tagClass: 'text-indigo-500 dark:text-indigo-300',
  },
};

function sideToPosition(side: NormalizedPort['side']): Position {
  if (side === 'top') return Position.Top;
  if (side === 'bottom') return Position.Bottom;
  if (side === 'left') return Position.Left;
  return Position.Right;
}

function fontFamilyCss(family?: DiagramFontFamily): string {
  switch (family) {
    case 'serif':
      return 'Georgia, Cambria, "Times New Roman", serif';
    case 'mono':
      return 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
    case 'hand':
      return '"Comic Sans MS", "Segoe Print", cursive';
    case 'sans':
    default:
      return 'inherit';
  }
}

function stereotypeFor(shapeId: string): string | null {
  switch (shapeId) {
    case 'uml.interface':
      return '«interface»';
    case 'uml.abstract':
      return '«abstract»';
    case 'uml.enum':
      return '«enumeration»';
    case 'uml.deployment_spec':
      return '«deployment spec»';
    case 'uml.stereotype':
      return '«stereotype»';
    case 'uml.metaclass':
      return '«metaclass»';
    case 'sysml.block':
      return '«block»';
    case 'sysml.requirement':
      return '«requirement»';
    case 'uml.class':
    case 'uml.template_class':
      return '«class»';
    case 'uml.active_class':
      return '«active»';
    case 'uml.data_type':
      return '«dataType»';
    case 'uml.signal_class':
      return '«signal»';
    case 'uml.object':
    case 'uml.state':
      return null;
    default:
      return null;
  }
}

function PortHandles({
  mainPorts,
  perimeterPorts,
}: {
  mainPorts: NormalizedPort[];
  perimeterPorts: NormalizedPort[];
}) {
  return (
    <>
      {perimeterPorts.map((port) => {
        const position = sideToPosition(port.side);
        const style: CSSProperties = {
          left: `${port.x * 100}%`,
          top: `${port.y * 100}%`,
          transform: 'translate(-50%, -50%)',
        };
        return (
          <Handle
            key={port.id}
            id={port.id}
            type="source"
            position={position}
            style={style}
            title="Connect anywhere on shape boundary"
            className="vm-port-perim !z-10 !h-[2px] !w-[2px] !min-h-0 !min-w-0 !border-0 !bg-transparent"
          />
        );
      })}
      {mainPorts.map((port, idx) => {
        const position = sideToPosition(port.side);
        const style: CSSProperties = {
          left: `${port.x * 100}%`,
          top: `${port.y * 100}%`,
          transform: 'translate(-50%, -50%)',
        };
        return (
          <Handle
            key={`${port.id}-${idx}`}
            id={`${port.id}-${idx}`}
            type="source"
            position={position}
            style={style}
            title={port.id}
            className="vm-port-main !z-20 !h-[2px] !w-[2px] !min-h-0 !min-w-0 !border-0 !bg-transparent"
          />
        );
      })}
    </>
  );
}

function DiagramNodeInner({ id, data, selected, width, height }: NodeProps<DiagramRFNode>) {
  useShapeRegistryVersion();
  useSvgContourVersion();
  const { getZoom } = useReactFlow();
  const updateNodeInternals = useUpdateNodeInternals();
  const connectionInProgress = useConnection((c) => c.inProgress);
  const svgHostRef = useRef<HTMLDivElement>(null);

  const shapeId = data.shapeId || legacyShapeToCoreId(data.shape);
  const customStored = getCustomShape(shapeId);
  const def =
    getShapeDefinition(shapeId) ??
    (customStored ? customShapeToDefinition(customStored) : undefined);
  const color: DiagramNodeColor = data.color ?? 'slate';
  const palette = COLOR_VARIANTS[color] ?? COLOR_VARIANTS.slate;
  const sp: DiagramNodeStyleProps = data.styleProps ?? {};
  const locked = Boolean(data.locked);
  const showTransformControls = Boolean(selected) && !locked && !connectionInProgress;

  useEffect(() => {
    if (!def && shapeId && !shapeId.startsWith('custom.')) {
      void ensureShapeLoaded(shapeId);
    }
  }, [def, shapeId]);

  const currentLabel = data.label ?? '';
  const [editing, setEditing] = useState(() => Boolean(data.autoFocus) && !locked);
  const [draft, setDraft] = useState(currentLabel);
  const labelDragDidMoveRef = useRef(false);

  useEffect(() => {
    const onEditTrigger = (ev: Event) => {
      const detail = (ev as CustomEvent<{ nodeId?: string }>).detail;
      if (detail?.nodeId === id && !locked) {
        setDraft(currentLabel);
        setEditing(true);
      }
    };
    window.addEventListener('voxmind:edit-diagram-node', onEditTrigger);
    return () => window.removeEventListener('voxmind:edit-diagram-node', onEditTrigger);
  }, [currentLabel, id, locked]);

  const updateLabelStyle = (patch: Partial<DiagramNodeStyleProps>) => {
    const cb = (data as Record<string, unknown>).onUpdateStyle as
      | ((nodeId: string, stylePatch: Partial<DiagramNodeStyleProps>) => void)
      | undefined;
    if (cb) cb(id, patch);
  };

  const startLabelDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!selected || locked || editing || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, textarea')) return;
    e.stopPropagation();
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const baseX = sp.labelOffsetX ?? 0;
    const baseY = sp.labelOffsetY ?? 0;
    labelDragDidMoveRef.current = false;

    const onMove = (ev: PointerEvent) => {
      const zoom = Math.max(0.1, getZoom());
      const dx = (ev.clientX - startClientX) / zoom;
      const dy = (ev.clientY - startClientY) / zoom;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        labelDragDidMoveRef.current = true;
        updateLabelStyle({
          labelOffsetX: Math.round(baseX + dx),
          labelOffsetY: Math.round(baseY + dy),
        });
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const clearLabelText = () => {
    const cb = (data as Record<string, unknown>).onRename as
      | ((nodeId: string, label: string) => void)
      | undefined;
    if (cb) cb(id, '');
  };

  const commitInlineRename = () => {
    setEditing(false);
    const nextVal = draft.trim();
    const cb = (data as Record<string, unknown>).onRename as
      | ((nodeId: string, label: string) => void)
      | undefined;
    if (nextVal !== currentLabel && cb) {
      cb(id, nextVal);
    }
  };

  const startEditing = () => {
    if (locked || labelDragDidMoveRef.current) {
      labelDragDidMoveRef.current = false;
      return;
    }
    setDraft(currentLabel);
    setEditing(true);
  };

  const isAbstract = shapeId === 'uml.abstract';
  const isObject = shapeId === 'uml.object';
  const resolvedW = typeof width === 'number' && width > 6 ? width : (def?.defaultWidth ?? 160);
  const resolvedH = typeof height === 'number' && height > 6 ? height : (def?.defaultHeight ?? 84);
  const autoInsideFontSize =
    sp.fontSize ?? computeAutoInsideFontSize(currentLabel, resolvedW, resolvedH, shapeId);

  const labelTextStyle: CSSProperties = {
    fontFamily: fontFamilyCss(sp.fontFamily),
    fontSize: `${sp.fontSize ?? 12.5}px`,
    fontWeight: sp.fontBold === false ? 400 : 600,
    fontStyle: sp.fontItalic || isAbstract ? 'italic' : undefined,
    textDecoration:
      sp.fontUnderline || isObject ? 'underline' : undefined,
    textAlign: sp.textAlign ?? 'center',
    color: sp.fontColor || undefined,
    opacity: typeof sp.textOpacity === 'number' ? sp.textOpacity / 100 : undefined,
    backgroundColor: sp.labelBgEnabled ? sp.labelBgColor || 'var(--card)' : undefined,
    padding: sp.labelBgEnabled ? '1px 5px' : undefined,
    borderRadius: sp.labelBgEnabled ? '4px' : undefined,
  };

  const hasLabel = currentLabel.trim().length > 0;

  const titleEl = editing ? (
    <textarea
      value={draft}
      autoFocus
      rows={Math.max(1, Math.min(4, draft.split('\n').length))}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commitInlineRename}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          commitInlineRename();
        } else if (e.key === 'Escape') {
          setDraft(currentLabel);
          setEditing(false);
        }
      }}
      placeholder="Type text…"
      style={{
        fontFamily: fontFamilyCss(sp.fontFamily),
        fontSize: `${autoInsideFontSize}px`,
        color: sp.fontColor || undefined,
      }}
      className="nodrag nopan w-full min-w-[56px] resize-none border-b border-blue/70 bg-transparent px-1 py-0.5 text-center font-semibold leading-snug text-ink focus:outline-none"
    />
  ) : hasLabel ? (
    <div
      onDoubleClick={(e) => {
        e.stopPropagation();
        startEditing();
      }}
      title={locked ? 'Locked' : 'Double-click or press Enter to edit text'}
      style={labelTextStyle}
      className={cn(
        'w-full whitespace-pre-wrap break-words leading-snug',
        !sp.fontColor && 'text-ink',
      )}
    >
      {currentLabel}
    </div>
  ) : null;

  const rawCustomSvg = data.customSvg || customStored?.svgBody;
  const resolvedCustomSvg = rawCustomSvg ? sanitizeSvgMarkup(rawCustomSvg) : undefined;
  const resolvedCustomVb = data.customViewBox || customStored?.viewBox || '0 0 120 100';
  const contourKey =
    shapeId === 'core.custom_svg'
      ? `custom:${resolvedCustomSvg?.length ?? 0}:${resolvedCustomVb}:${(resolvedCustomSvg ?? '').slice(0, 48)}`
      : shapeId;

  useLayoutEffect(() => {
    if (!shouldUseMeasuredSvgContour(shapeId, def)) return;
    const svgEl = svgHostRef.current?.querySelector('svg') as SVGSVGElement | null;
    if (!svgEl) return;
    const vb =
      shapeId === 'core.custom_svg' || shapeId.startsWith('custom.')
        ? resolvedCustomVb
        : def?.viewBox;
    ensureSvgContourMeasured(contourKey, svgEl, vb);
  }, [contourKey, def, resolvedCustomSvg, resolvedCustomVb, shapeId]);

  const rotationDeg = typeof sp.rotation === 'number' ? sp.rotation : 0;
  const aspectLocked = Boolean(sp.aspectLocked);
  const { mainPorts, perimeterPorts, boundaryKey } = buildShapeContourPorts(shapeId, def, {
    width: resolvedW,
    height: resolvedH,
    rotation: rotationDeg,
    flipH: Boolean(sp.flipH),
    flipV: Boolean(sp.flipV),
    aspectLocked,
    customViewBox: resolvedCustomVb,
    contourKey,
  });
  useLayoutEffect(() => {
    updateNodeInternals(id);
  }, [boundaryKey, id, updateNodeInternals]);
  const effectiveFill = sp.fillEnabled === false ? 'none' : sp.fillColor || palette.fillVar;
  const effectiveStroke = sp.strokeEnabled === false ? 'none' : sp.strokeColor || palette.strokeHex;
  const effectiveStrokeWidth = sp.strokeWidth ?? 2;
  const effectiveDash = strokeDashArrayFor(sp.strokePattern);
  const nodeOpacity = typeof sp.opacity === 'number' ? sp.opacity / 100 : 1;
  const onUpdateGeometry = (data as Record<string, unknown>).onUpdateGeometry as
    | ((
        nodeId: string,
        nextPos: { x: number; y: number },
        nextSize: { width: number; height: number },
        stylePatch: Partial<DiagramNodeStyleProps>,
      ) => void)
    | undefined;
  const handleResizeRotated = onUpdateGeometry
    ? (nextPos: { x: number; y: number }, nextSize: { width: number; height: number }) =>
        onUpdateGeometry(id, nextPos, nextSize, {})
    : undefined;

  // ---------------------------------------------------------------------------
  // 0. Interactive Standalone Directional Lines & Arrows (Start / Mid Curve / End)
  // ---------------------------------------------------------------------------
  if (isInteractiveLineShape(shapeId)) {
    const onRename = (data as Record<string, unknown>).onRename as
      | ((nodeId: string, label: string) => void)
      | undefined;
    const onUpdateGeometry = (data as Record<string, unknown>).onUpdateGeometry as
      | ((
          nodeId: string,
          nextPos: { x: number; y: number },
          nextSize: { width: number; height: number },
          stylePatch: Partial<DiagramNodeStyleProps>,
        ) => void)
      | undefined;
    const onUpdateStyle = (data as Record<string, unknown>).onUpdateStyle as
      | ((nodeId: string, stylePatch: Partial<DiagramNodeStyleProps>) => void)
      | undefined;

    return (
      <InteractiveLineNode
        id={id}
        shapeId={shapeId}
        width={resolvedW}
        height={resolvedH}
        selected={Boolean(selected)}
        locked={locked}
        eraserMarked={Boolean(data.eraserMarked)}
        currentLabel={currentLabel}
        effectiveStroke={effectiveStroke}
        effectiveStrokeWidth={effectiveStrokeWidth}
        nodeOpacity={nodeOpacity}
        styleProps={sp}
        labelTextStyle={labelTextStyle}
        onRename={onRename}
        onUpdateGeometry={onUpdateGeometry}
        onUpdateStyle={onUpdateStyle}
      />
    );
  }

  const flipParts: string[] = [];
  if (sp.flipH) flipParts.push('scaleX(-1)');
  if (sp.flipV) flipParts.push('scaleY(-1)');
  const rotationStyle: CSSProperties =
    rotationDeg !== 0 ? { transform: `rotate(${rotationDeg}deg)` } : {};

  const graphicStyle: CSSProperties = {
    opacity: nodeOpacity,
    ...(flipParts.length > 0 ? { transform: flipParts.join(' ') } : {}),
    ...(sp.shadow ? { filter: 'var(--vm-shape-shadow)' } : {}),
  };

  const lockBadge = locked && selected && (
    <span
      title="Node locked"
      className="pointer-events-none absolute -right-2 -top-2 z-20 flex size-5 items-center justify-center rounded-full border border-line bg-card text-amber-ink shadow-xs"
    >
      <Lock className="size-2.5" aria-hidden="true" />
    </span>
  );

  const eraserOverlay = Boolean(data.eraserMarked)
    ? 'vm-node-host grayscale opacity-25 transition-opacity'
    : 'vm-node-host';

  // ---------------------------------------------------------------------------
  // 0a. Freehand Pen Sketch Node (`core.freehand`)
  // ---------------------------------------------------------------------------
  if (shapeId === 'core.freehand' || def?.cardKind === 'freehand') {
    const svgContent = sanitizeSvgMarkup(data.customSvg || '');
    const vb = data.customViewBox || '0 0 100 100';
    return (
      <div
        className={cn(
          'relative h-full w-full transition-opacity',
          eraserOverlay,
        )}
        style={{
          opacity: data.eraserMarked ? 0.25 : nodeOpacity,
          ['--vm-node-stroke' as string]: effectiveStroke,
          ['--vm-node-fill' as string]: 'none',
        }}
      >
        <ShapeTransformControls
          nodeId={id}
          width={resolvedW}
          height={resolvedH}
          isVisible={showTransformControls}
          minWidth={1}
          minHeight={1}
          keepAspectRatio={aspectLocked}
          allowRotate
          rotation={rotationDeg}
          onRotate={(deg) => updateLabelStyle({ rotation: deg })}
          onResizeRotated={handleResizeRotated}
        />
        {lockBadge}
        <div className="h-full w-full" style={{ ...rotationStyle, ...graphicStyle, transform: [rotationDeg !== 0 ? `rotate(${rotationDeg}deg)` : '', ...flipParts].filter(Boolean).join(' ') || undefined }}>
          <svg
            viewBox={vb}
            preserveAspectRatio="none"
            className="h-full w-full overflow-visible"
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: svgContent }}
          />
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 0b. Borderless Text Node (`core.text`)
  // ---------------------------------------------------------------------------
  if (shapeId === 'core.text' || def?.cardKind === 'text') {
    return (
      <div
        onDoubleClick={(e) => {
          e.stopPropagation();
          startEditing();
        }}
        style={{
          opacity: data.eraserMarked ? 0.35 : nodeOpacity,
          backgroundColor: sp.fillEnabled === true && sp.fillColor ? sp.fillColor : 'transparent',
          borderColor: sp.strokeEnabled === true && sp.strokeColor ? sp.strokeColor : 'transparent',
          borderWidth: sp.strokeEnabled === true ? `${effectiveStrokeWidth}px` : undefined,
        }}
        className={cn(
          'group relative flex h-full w-full items-center justify-center rounded-md px-2 py-1 transition-colors',
          !selected && 'hover:ring-1 hover:ring-line/70',
          eraserOverlay,
        )}
      >
        <ShapeTransformControls
          nodeId={id}
          width={resolvedW}
          height={resolvedH}
          isVisible={showTransformControls}
          minWidth={48}
          minHeight={28}
          keepAspectRatio={aspectLocked}
          allowRotate
          rotation={rotationDeg}
          onRotate={(deg) => updateLabelStyle({ rotation: deg })}
          onResizeRotated={handleResizeRotated}
        />
        {lockBadge}
        <PortHandles mainPorts={mainPorts} perimeterPorts={perimeterPorts} />

        <div
          className="flex h-full w-full items-center justify-center"
          style={{
            ...rotationStyle,
            ...(sp.shadow ? { filter: 'var(--vm-shape-shadow)' } : {}),
          }}
        >
          {editing ? (
            <textarea
              value={draft}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              rows={Math.max(1, draft.split('\n').length)}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitInlineRename}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  commitInlineRename();
                } else if (e.key === 'Escape') {
                  setDraft(currentLabel);
                  setEditing(false);
                }
              }}
              placeholder="Type text…"
              style={labelTextStyle}
              className="nodrag nopan h-full w-full resize-none rounded border border-blue bg-paper/90 px-1.5 py-0.5 text-[14px] text-ink focus:outline-none"
            />
          ) : (
            <div
              style={{
                ...labelTextStyle,
                fontSize: sp.fontSize ? `${sp.fontSize}px` : '15px',
              }}
              className={cn(
                'w-full whitespace-pre-wrap break-words leading-snug',
                !sp.fontColor && 'text-ink',
                !hasLabel && 'italic text-muted',
              )}
            >
              {hasLabel ? currentLabel : 'Double-click to type…'}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 0c. Embedded Image Node (`core.image`)
  // ---------------------------------------------------------------------------
  if (shapeId === 'core.image' || def?.cardKind === 'image') {
    return (
      <div
        onDoubleClick={(e) => {
          e.stopPropagation();
          startEditing();
        }}
        style={{
          opacity: data.eraserMarked ? 0.35 : nodeOpacity,
          borderColor: sp.strokeEnabled === true && sp.strokeColor ? sp.strokeColor : undefined,
          borderWidth: sp.strokeEnabled === true ? `${effectiveStrokeWidth}px` : undefined,
        }}
        className={cn(
          'relative flex h-full w-full items-center justify-center overflow-visible rounded-lg border border-transparent p-1 transition-shadow',
          sp.shadow && 'shadow-lg',
          eraserOverlay,
        )}
      >
        <ShapeTransformControls
          nodeId={id}
          width={resolvedW}
          height={resolvedH}
          isVisible={showTransformControls}
          minWidth={48}
          minHeight={48}
          keepAspectRatio={sp.aspectLocked !== false}
          allowRotate
          rotation={rotationDeg}
          onRotate={(deg) => updateLabelStyle({ rotation: deg })}
          onResizeRotated={handleResizeRotated}
        />
        {lockBadge}
        <PortHandles mainPorts={mainPorts} perimeterPorts={perimeterPorts} />

        {data.imageData ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={data.imageData}
            alt={currentLabel || 'Inserted diagram image'}
            style={{
              ...graphicStyle,
              transform:
                [rotationDeg !== 0 ? `rotate(${rotationDeg}deg)` : '', ...flipParts]
                  .filter(Boolean)
                  .join(' ') || undefined,
            }}
            className={cn(
              'pointer-events-none h-full w-full select-none rounded-md',
              sp.aspectLocked !== false ? 'object-contain' : 'object-fill',
            )}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center rounded-md border border-dashed border-line bg-card/50 text-[11px] text-muted">
            Empty Image
          </div>
        )}

        {(editing || hasLabel) && (
          <div
            onPointerDown={startLabelDrag}
            style={{
              transform: `translate(${sp.labelOffsetX ?? 0}px, ${sp.labelOffsetY ?? 0}px)`,
            }}
            className={cn(
              'group/lbl pointer-events-auto absolute top-full mt-1.5 flex w-max max-w-[220px] items-center gap-1 px-1.5 py-0.5 text-center',
              selected && !editing && !locked && 'nodrag nopan cursor-move rounded hover:ring-1 hover:ring-blue/50',
              sp.labelBgEnabled && 'rounded-md border border-line/70 shadow-xs',
            )}
          >
            {editing ? (
              <input
                type="text"
                value={draft}
                autoFocus
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitInlineRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitInlineRename();
                  } else if (e.key === 'Escape') {
                    setDraft(currentLabel);
                    setEditing(false);
                  }
                }}
                placeholder="Image caption…"
                className="nodrag nopan w-36 border-b border-blue/70 bg-transparent text-center text-[11px] font-medium text-ink focus:outline-none"
              />
            ) : (
              <>
                <span style={labelTextStyle} className="text-[11px] text-ink">
                  {currentLabel}
                </span>
                {selected && !locked && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      clearLabelText();
                    }}
                    title="Delete label"
                    aria-label="Delete label"
                    className="hidden rounded p-0.5 text-muted hover:bg-coral-wash/60 hover:text-coral group-hover/lbl:inline-flex"
                  >
                    <X className="size-2.5" aria-hidden="true" />
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 0d. Grouping Frame Container (`core.frame`)
  // ---------------------------------------------------------------------------
  if (shapeId === 'core.frame' || def?.cardKind === 'frame') {
    return (
      <div
        style={{
          opacity: data.eraserMarked ? 0.35 : nodeOpacity,
          borderColor: sp.strokeEnabled === false ? 'transparent' : sp.strokeColor || undefined,
          borderWidth: `${sp.strokeWidth ?? 2}px`,
          borderStyle: cssBorderStyleFor(sp.strokePattern),
          ...(sp.shadow ? { filter: 'var(--vm-shape-shadow)' } : {}),
          backgroundColor:
            sp.fillEnabled === false
              ? 'transparent'
              : sp.fillColor || 'rgba(100, 116, 139, 0.05)',
        }}
        className={cn(
          'relative h-full w-full rounded-xl border transition-shadow',
          !sp.strokeColor && palette.borderClass,
          eraserOverlay,
        )}
      >
        <ShapeTransformControls
          nodeId={id}
          width={resolvedW}
          height={resolvedH}
          isVisible={showTransformControls}
          minWidth={160}
          minHeight={100}
          keepAspectRatio={aspectLocked}
          allowRotate={false}
        />
        {lockBadge}
        <PortHandles mainPorts={mainPorts} perimeterPorts={perimeterPorts} />

        <div
          onDoubleClick={(e) => {
            e.stopPropagation();
            startEditing();
          }}
          className={cn(
            'absolute -top-6 left-2 inline-flex max-w-[85%] items-center rounded-md border px-2 py-0.5 text-[11px] font-bold shadow-xs',
            palette.borderClass,
            palette.headerClass,
            'bg-card text-ink',
          )}
        >
          {editing ? (
            <input
              type="text"
              value={draft}
              autoFocus
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitInlineRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitInlineRename();
                } else if (e.key === 'Escape') {
                  setDraft(currentLabel);
                  setEditing(false);
                }
              }}
              className="nodrag nopan w-32 bg-transparent text-[11px] font-bold text-ink focus:outline-none"
            />
          ) : (
            <span style={labelTextStyle} className="truncate">
              {hasLabel ? currentLabel : 'Frame'}
            </span>
          )}
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 1. ER Table Card (PK / FK / UK | Column Name | Data Type)
  // ---------------------------------------------------------------------------
  if (def?.cardKind === 'er-table') {
    const rawRows = (data.subtitle || '')
      .split(/\n+/)
      .map((r) => r.trim())
      .filter(Boolean);
    const parsedRows = rawRows.map((line) => {
      const cells = line.split('|').map((c) => c.trim());
      if (cells.length >= 3) {
        return { key: cells[0].toUpperCase(), name: cells[1], type: cells[2] };
      }
      if (cells.length === 2) {
        return { key: '', name: cells[0], type: cells[1] };
      }
      return { key: '', name: cells[0], type: '' };
    });

    return (
      <div
        onDoubleClick={() => {
          if (!hasLabel && !editing) startEditing();
        }}
        className={cn(
          'relative h-full w-full min-h-[110px] min-w-[200px]',
          eraserOverlay,
        )}
      >
        <ShapeTransformControls
          nodeId={id}
          width={resolvedW}
          height={resolvedH}
          isVisible={showTransformControls}
          minWidth={190}
          minHeight={96}
          keepAspectRatio={aspectLocked}
          allowRotate
          rotation={rotationDeg}
          onRotate={(deg) => updateLabelStyle({ rotation: deg })}
          onResizeRotated={handleResizeRotated}
        />
        {lockBadge}
        <PortHandles mainPorts={mainPorts} perimeterPorts={perimeterPorts} />

        <div
          style={{
            opacity: nodeOpacity,
            backgroundColor: sp.fillEnabled === false ? 'transparent' : sp.fillColor || undefined,
            borderColor: sp.strokeEnabled === false ? 'transparent' : sp.strokeColor || undefined,
            borderWidth: `${effectiveStrokeWidth}px`,
            borderStyle: cssBorderStyleFor(sp.strokePattern),
            ...rotationStyle,
            ...(sp.shadow ? { filter: 'var(--vm-shape-shadow)' } : {}),
          }}
          className={cn(
            'flex h-full w-full flex-col overflow-hidden bg-card transition-shadow',
            sp.rounded === false ? 'rounded-none' : 'rounded-lg',
            !sp.strokeColor && palette.borderClass,
            !selected && !sp.shadow && 'shadow-sm',
          )}
        >
          <div
            className={cn(
              'shrink-0 border-b px-3 py-1.5 text-center',
              sp.rounded === false ? 'rounded-none' : 'rounded-t-lg',
              palette.borderClass,
              palette.headerClass,
            )}
          >
            <span className={cn('block text-[8.5px] font-bold uppercase tracking-widest', palette.tagClass)}>
              «table»
            </span>
            {titleEl}
          </div>

          <div className="min-h-0 flex-1 divide-y divide-line/50 overflow-hidden text-[10.5px]">
            {parsedRows.length > 0 ? (
              parsedRows.slice(0, 10).map((row, idx) => (
                <div key={idx} className="grid grid-cols-[36px_1fr_auto] items-center gap-1.5 px-2.5 py-1">
                  <span>
                    {row.key ? (
                      <span
                        className={cn(
                          'inline-block rounded px-1 py-0.5 text-[8.5px] font-bold uppercase',
                          row.key === 'PK'
                            ? 'bg-amber-500/20 text-amber-400'
                            : row.key === 'FK'
                              ? 'bg-blue-500/20 text-blue-400'
                              : 'bg-emerald-500/20 text-emerald-400',
                        )}
                      >
                        {row.key}
                      </span>
                    ) : null}
                  </span>
                  <span className="truncate font-medium text-ink">{row.name}</span>
                  <span className="truncate font-mono text-[9.5px] text-muted">{row.type}</span>
                </div>
              ))
            ) : (
              <div className="px-3 py-2 italic text-muted opacity-65">Add PK | column | TYPE rows…</div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 2. UML / SysML Compartment Card Nodes
  // ---------------------------------------------------------------------------
  if (def?.cardKind === 'compartment') {
    const stereotype = stereotypeFor(shapeId);
    const members = (data.subtitle || '')
      .split(/\s*\|\s*|\n+/)
      .map((s) => s.trim())
      .filter(Boolean);

    return (
      <div
        onDoubleClick={() => {
          if (!hasLabel && !editing) startEditing();
        }}
        className={cn(
          'relative h-full w-full min-h-[96px] min-w-[160px]',
          eraserOverlay,
        )}
      >
        <ShapeTransformControls
          nodeId={id}
          width={resolvedW}
          height={resolvedH}
          isVisible={showTransformControls}
          minWidth={150}
          minHeight={90}
          keepAspectRatio={aspectLocked}
          allowRotate
          rotation={rotationDeg}
          onRotate={(deg) => updateLabelStyle({ rotation: deg })}
          onResizeRotated={handleResizeRotated}
        />
        {lockBadge}
        <PortHandles mainPorts={mainPorts} perimeterPorts={perimeterPorts} />

        <div
          style={{
            opacity: nodeOpacity,
            backgroundColor: sp.fillEnabled === false ? 'transparent' : sp.fillColor || undefined,
            borderColor: sp.strokeEnabled === false ? 'transparent' : sp.strokeColor || undefined,
            borderWidth: `${effectiveStrokeWidth}px`,
            borderStyle: cssBorderStyleFor(sp.strokePattern),
            ...rotationStyle,
            ...(sp.shadow ? { filter: 'var(--vm-shape-shadow)' } : {}),
          }}
          className={cn(
            'relative flex h-full w-full flex-col overflow-visible bg-card transition-shadow',
            shapeId === 'uml.state'
              ? 'rounded-2xl'
              : sp.rounded === false
                ? 'rounded-none'
                : 'rounded-lg',
            shapeId === 'uml.active_class' && 'px-2 before:pointer-events-none before:absolute before:inset-y-0 before:left-1.5 before:w-px before:bg-current before:opacity-45 after:pointer-events-none after:absolute after:inset-y-0 after:right-1.5 after:w-px after:bg-current after:opacity-45',
            !sp.strokeColor && palette.borderClass,
            !selected && !sp.shadow && 'shadow-sm hover:shadow-md',
          )}
        >
          {shapeId === 'uml.template_class' && (
            <div className="pointer-events-none absolute -right-2 -top-2.5 z-20 rounded border border-dashed border-ink/60 bg-paper px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-ink shadow-xs">
              T
            </div>
          )}

          <div
            className={cn(
              'shrink-0 border-b px-3 py-1.5 text-center',
              shapeId === 'uml.state' ? 'rounded-t-2xl' : 'rounded-t-lg',
              palette.borderClass,
              palette.headerClass,
            )}
            style={
              sp.gradientEnabled && sp.gradientColor
                ? {
                    backgroundImage: `linear-gradient(to bottom, ${sp.fillColor || palette.headerVar}, ${sp.gradientColor})`,
                  }
                : undefined
            }
          >
            {stereotype && (
              <span
                className={cn(
                  'block text-[9px] font-bold uppercase tracking-widest',
                  palette.tagClass,
                )}
              >
                {stereotype}
              </span>
            )}
            {titleEl}
          </div>

          <div className="min-h-0 flex-1 overflow-hidden px-3 py-2 text-left font-mono text-[10.5px] leading-relaxed text-muted">
            {members.length > 0 ? (
              members.slice(0, 8).map((member, idx) => (
                <div key={idx} className="truncate">
                  {member}
                </div>
              ))
            ) : (
              <div className="italic opacity-60">Add fields/methods…</div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 3. C4 Model Elements (Person, Software System, Container, DB, Component)
  // ---------------------------------------------------------------------------
  if (def?.cardKind === 'c4') {
    const parts = (data.subtitle || '').split('|').map((s) => s.trim());
    const c4Tag = parts[0] || '[Container]';
    const c4Desc = parts.slice(1).join(' | ');
    const isPerson = shapeId === 'c4.person';
    const isExt = shapeId === 'c4.external_system';
    const isDb = shapeId === 'c4.database';

    return (
      <div
        onDoubleClick={() => {
          if (!hasLabel && !editing) startEditing();
        }}
        style={{ opacity: nodeOpacity }}
        className={cn(
          'relative flex h-full w-full flex-col items-center justify-center rounded-xl transition-shadow',
          eraserOverlay,
        )}
      >
        <ShapeTransformControls
          nodeId={id}
          width={resolvedW}
          height={resolvedH}
          isVisible={showTransformControls}
          minWidth={140}
          minHeight={95}
          keepAspectRatio={aspectLocked}
          allowRotate
          rotation={rotationDeg}
          onRotate={(deg) => updateLabelStyle({ rotation: deg })}
          onResizeRotated={handleResizeRotated}
        />
        {lockBadge}
        <PortHandles mainPorts={mainPorts} perimeterPorts={perimeterPorts} />

        <div
          className="relative flex h-full w-full flex-col items-center justify-center"
          style={rotationStyle}
        >
          <div className={cn('absolute inset-0', !aspectLocked && 'vm-stretch-svg')} style={graphicStyle}>
            {isPerson ? (
              <ParametricShapeSvg
                shapeId="c4.person"
                fill={effectiveFill}
                stroke={effectiveStroke}
                headerFill={sp.fillColor ? sp.fillColor : palette.headerVar}
                strokeWidth={effectiveStrokeWidth}
                strokeDasharray={effectiveDash}
                preserveAspectRatio={aspectLocked ? 'xMidYMid meet' : 'none'}
              />
            ) : isDb ? (
              <ParametricShapeSvg
                shapeId="c4.database"
                fill={effectiveFill}
                stroke={effectiveStroke}
                headerFill={sp.fillColor ? sp.fillColor : palette.headerVar}
                strokeWidth={effectiveStrokeWidth}
                strokeDasharray={effectiveDash}
                preserveAspectRatio={aspectLocked ? 'xMidYMid meet' : 'none'}
              />
            ) : (
              <ParametricShapeSvg
                shapeId={isExt ? 'c4.external_system' : 'c4.system'}
                fill={effectiveFill}
                stroke={effectiveStroke}
                headerFill={palette.headerVar}
                strokeWidth={effectiveStrokeWidth}
                strokeDasharray={effectiveDash}
                preserveAspectRatio={aspectLocked ? 'xMidYMid meet' : 'none'}
              />
            )}
          </div>

          <div className={cn('relative z-10 flex flex-col items-center px-3 text-center', isPerson ? 'pt-9' : isDb ? 'pt-5' : '')}>
            {titleEl}
            <span className="mt-0.5 text-[9.5px] font-semibold text-muted">{c4Tag}</span>
            {c4Desc && <p className="mt-1 line-clamp-2 text-[10px] leading-tight text-muted/90">{c4Desc}</p>}
          </div>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 4. Container Boundaries, Swimlanes & Sequence Combined Fragments
  // ---------------------------------------------------------------------------
  if (def?.cardKind === 'boundary') {
    const isBottomLabel = shapeId.startsWith('c4.');
    return (
      <div
        onDoubleClick={() => {
          if (!hasLabel && !editing) startEditing();
        }}
        style={{
          opacity: nodeOpacity,
          backgroundColor: sp.fillEnabled === false ? 'transparent' : sp.fillColor || undefined,
          borderColor: sp.strokeEnabled === false ? 'transparent' : sp.strokeColor || undefined,
          borderWidth: `${effectiveStrokeWidth}px`,
          borderStyle: sp.strokePattern ? cssBorderStyleFor(sp.strokePattern) : 'dashed',
          ...(sp.shadow ? { filter: 'var(--vm-shape-shadow)' } : {}),
        }}
        className={cn(
          'relative flex h-full w-full flex-col rounded-xl border-dashed bg-paper-alt/20',
          !sp.strokeColor && palette.borderClass,
          eraserOverlay,
        )}
      >
        <ShapeTransformControls
          nodeId={id}
          width={resolvedW}
          height={resolvedH}
          isVisible={showTransformControls}
          minWidth={180}
          minHeight={120}
          keepAspectRatio={aspectLocked}
          allowRotate={false}
        />
        {lockBadge}
        <PortHandles mainPorts={mainPorts} perimeterPorts={perimeterPorts} />

        <div
          className={cn(
            'pointer-events-auto px-3 py-1.5',
            isBottomLabel ? 'mt-auto text-left' : 'border-b border-dashed border-line/60 text-left',
          )}
        >
          {titleEl}
          {data.subtitle && <p className="text-[9.5px] font-medium text-muted">{data.subtitle}</p>}
        </div>
      </div>
    );
  }

  if (def?.cardKind === 'swimlane') {
    const isVert = shapeId.endsWith('_v') || shapeId === 'bpmn.pool_vertical';
    return (
      <div
        onDoubleClick={() => {
          if (!hasLabel && !editing) startEditing();
        }}
        style={{
          opacity: nodeOpacity,
          backgroundColor: sp.fillEnabled === false ? 'transparent' : sp.fillColor || undefined,
          borderColor: sp.strokeEnabled === false ? 'transparent' : sp.strokeColor || undefined,
          borderWidth: `${effectiveStrokeWidth}px`,
          borderStyle: sp.strokePattern ? cssBorderStyleFor(sp.strokePattern) : 'dashed',
          ...(sp.shadow ? { filter: 'var(--vm-shape-shadow)' } : {}),
        }}
        className={cn(
          'relative flex h-full w-full overflow-visible rounded-md border bg-paper-alt/25',
          isVert ? 'flex-col' : 'flex-row',
          !sp.strokeColor && palette.borderClass,
          eraserOverlay,
        )}
      >
        <ShapeTransformControls
          nodeId={id}
          width={resolvedW}
          height={resolvedH}
          isVisible={showTransformControls}
          minWidth={180}
          minHeight={120}
          keepAspectRatio={aspectLocked}
          allowRotate={false}
        />
        {lockBadge}
        <PortHandles mainPorts={mainPorts} perimeterPorts={perimeterPorts} />

        <div
          className={cn(
            'flex shrink-0 items-center justify-center border-line/70 px-2 py-1.5',
            palette.headerClass,
            isVert ? 'border-b text-center' : 'w-10 border-r',
          )}
        >
          <div className={!isVert ? '-rotate-90 whitespace-nowrap' : 'w-full'}>{titleEl}</div>
        </div>
        <div className="flex-1" />
      </div>
    );
  }

  if (def?.cardKind === 'fragment') {
    const tag = shapeId === 'uml.interaction_use' ? 'ref' : shapeId === 'uml.interaction_frame' ? 'sd' : 'alt';
    return (
      <div
        onDoubleClick={() => {
          if (!hasLabel && !editing) startEditing();
        }}
        style={{
          opacity: nodeOpacity,
          backgroundColor: sp.fillEnabled === false ? 'transparent' : sp.fillColor || undefined,
          borderColor: sp.strokeEnabled === false ? 'transparent' : sp.strokeColor || undefined,
          borderWidth: `${effectiveStrokeWidth}px`,
          borderStyle: sp.strokePattern ? cssBorderStyleFor(sp.strokePattern) : 'dashed',
          ...(sp.shadow ? { filter: 'var(--vm-shape-shadow)' } : {}),
        }}
        className={cn(
          'relative flex h-full w-full flex-col rounded-sm border bg-paper-alt/15',
          !sp.strokeColor && palette.borderClass,
          eraserOverlay,
        )}
      >
        <ShapeTransformControls
          nodeId={id}
          width={resolvedW}
          height={resolvedH}
          isVisible={showTransformControls}
          minWidth={160}
          minHeight={90}
          keepAspectRatio={aspectLocked}
          allowRotate={false}
        />
        {lockBadge}
        <PortHandles mainPorts={mainPorts} perimeterPorts={perimeterPorts} />

        <div className="flex items-center gap-2">
          <div
            className={cn(
              'inline-flex min-w-[54px] items-center justify-center border-b border-r border-line/70 px-2.5 py-1 text-[11px] font-bold text-ink',
              palette.headerClass,
            )}
            style={{ clipPath: 'polygon(0 0, 100% 0, 100% 68%, 82% 100%, 0 100%)' }}
          >
            {hasLabel ? currentLabel : tag}
          </div>
          {data.subtitle && <span className="truncate font-mono text-[10px] text-muted">{data.subtitle}</span>}
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 5. DFD Gane & Sarson Numbered Cards
  // ---------------------------------------------------------------------------
  if (def?.cardKind === 'dfd-gs') {
    const isProc = shapeId === 'dfd.process_gs';
    return (
      <div
        onDoubleClick={() => {
          if (!hasLabel && !editing) startEditing();
        }}
        className={cn(
          'relative h-full w-full',
          eraserOverlay,
        )}
      >
        <ShapeTransformControls
          nodeId={id}
          width={resolvedW}
          height={resolvedH}
          isVisible={showTransformControls}
          minWidth={120}
          minHeight={52}
          keepAspectRatio={aspectLocked}
          allowRotate
          rotation={rotationDeg}
          onRotate={(deg) => updateLabelStyle({ rotation: deg })}
          onResizeRotated={handleResizeRotated}
        />
        {lockBadge}
        <PortHandles mainPorts={mainPorts} perimeterPorts={perimeterPorts} />

        <div
          style={{
            opacity: nodeOpacity,
            borderColor: effectiveStroke,
            backgroundColor: effectiveFill === 'none' ? 'transparent' : effectiveFill,
            borderStyle: cssBorderStyleFor(sp.strokePattern),
            ...rotationStyle,
            ...(sp.shadow ? { filter: 'var(--vm-shape-shadow)' } : {}),
          }}
          className={cn(
            'flex h-full w-full overflow-hidden border-2 transition-shadow',
            isProc ? 'flex-col rounded-xl' : 'flex-row border-r-0',
          )}
        >
          {isProc ? (
            <>
              <div className={cn('border-b border-line/70 px-2 py-0.5 text-center font-mono text-[10px] font-bold text-ink', palette.headerClass)}>
                {data.subtitle || '1.0'}
              </div>
              <div className="flex flex-1 items-center justify-center px-2.5 text-center">{titleEl}</div>
            </>
          ) : (
            <>
              <div className={cn('flex min-w-[44px] max-w-[84px] shrink-0 items-center justify-center border-r border-line/70 px-1.5 text-center font-mono text-[10.5px] font-bold leading-tight text-ink', palette.headerClass)}>
                {data.subtitle || 'D1'}
              </div>
              <div className="flex flex-1 items-center justify-center px-3 text-center">{titleEl}</div>
            </>
          )}
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 6. Standard Label Placement & SVG Rendering (Compiled Icons or Authoritative Shapes)
  // ---------------------------------------------------------------------------
  const labelPos =
    sp.labelPosition && sp.labelPosition !== 'auto'
      ? sp.labelPosition
      : def?.labelPlacement === 'below'
        ? 'bottom'
        : 'center';

  const wrapExternalLabel = (posClass: string, alignClass: string): ReactNode => {
    if (!titleEl) return null;
    const offsetStyle: CSSProperties =
      sp.labelOffsetX || sp.labelOffsetY
        ? { transform: `translate(${sp.labelOffsetX ?? 0}px, ${sp.labelOffsetY ?? 0}px)` }
        : {};
    return (
      <div
        onPointerDown={startLabelDrag}
        style={offsetStyle}
        className={cn(
          'group/lbl pointer-events-auto absolute z-20 flex w-max max-w-[200px] items-center gap-1 px-1.5 py-0.5',
          posClass,
          alignClass,
          selected && !editing && !locked && 'nodrag nopan cursor-move rounded hover:ring-1 hover:ring-blue/55',
          sp.labelBgEnabled && 'rounded-md border border-line/70 shadow-xs',
        )}
      >
        <div className="min-w-0 flex-1">{titleEl}</div>
        {selected && hasLabel && !editing && !locked && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              clearLabelText();
            }}
            title="Remove label"
            aria-label="Remove label"
            className="hidden shrink-0 rounded p-0.5 text-muted hover:bg-coral-wash/60 hover:text-coral group-hover/lbl:inline-flex"
          >
            <X className="size-2.5" aria-hidden="true" />
          </button>
        )}
      </div>
    );
  };

  const renderPositionedLabel = (topPadClass = '') => {
    if (!titleEl && !data.subtitle) return null;
    if (labelPos === 'bottom') {
      return wrapExternalLabel('top-full mt-1.5', 'text-center');
    }
    if (labelPos === 'top') {
      return wrapExternalLabel('bottom-full mb-1.5', 'text-center');
    }
    if (labelPos === 'left') {
      return wrapExternalLabel('right-full mr-2', 'text-right');
    }
    if (labelPos === 'right') {
      return wrapExternalLabel('left-full ml-2', 'text-left');
    }

    const vJustify =
      sp.verticalAlign === 'top' ||
      (!sp.verticalAlign &&
        (shapeId === 'uml.lifeline' || shapeId === 'uml.active_lifeline'))
        ? 'justify-start pt-2.5'
        : sp.verticalAlign === 'bottom'
          ? 'justify-end pb-2'
          : 'justify-center';

    const fittedTitle =
      hasLabel && !editing ? (
        <div
          onDoubleClick={(e) => {
            e.stopPropagation();
            startEditing();
          }}
          title={locked ? 'Locked' : 'Double-click or press Enter to edit text'}
          style={{
            ...labelTextStyle,
            fontSize: `${autoInsideFontSize}px`,
          }}
          className={cn(
            'w-full whitespace-pre-wrap break-words leading-snug',
            !sp.fontColor && 'text-ink',
          )}
        >
          {currentLabel}
        </div>
      ) : (
        titleEl
      );

    return (
      <div
        className={cn(
          'pointer-events-none relative z-10 flex h-full w-full flex-col items-center px-2.5 py-1.5',
          vJustify,
          topPadClass,
        )}
      >
        <div className="pointer-events-auto flex max-w-full items-center gap-1">
          {fittedTitle}
        </div>
        {data.subtitle && (
          <p className="mt-0.5 line-clamp-2 text-[10.5px] leading-tight text-muted">
            {data.subtitle}
          </p>
        )}
      </div>
    );
  };

  // Custom Ink Beautified SVG Shape (`core.custom_svg` or `custom.*`)
  if (
    resolvedCustomSvg &&
    (def?.cardKind === 'custom-svg' || shapeId === 'core.custom_svg' || shapeId.startsWith('custom.'))
  ) {
    const cssVars: CSSProperties = {
      '--vm-node-fill': effectiveFill,
      '--vm-node-stroke': effectiveStroke,
    } as CSSProperties;
    return (
      <div
        onDoubleClick={(e) => {
          e.stopPropagation();
          startEditing();
        }}
        className={cn(
          'relative flex h-full w-full flex-col items-center justify-center rounded-xl transition-shadow',
          eraserOverlay,
        )}
        style={cssVars}
      >
        <ShapeTransformControls
          nodeId={id}
          width={resolvedW}
          height={resolvedH}
          isVisible={showTransformControls}
          minWidth={40}
          minHeight={36}
          keepAspectRatio={aspectLocked}
          allowRotate
          rotation={rotationDeg}
          onRotate={(deg) => updateLabelStyle({ rotation: deg })}
          onResizeRotated={handleResizeRotated}
        />
        {lockBadge}
        <PortHandles mainPorts={mainPorts} perimeterPorts={perimeterPorts} />

        <div className="relative h-full w-full" style={rotationStyle}>
          <div
            ref={svgHostRef}
            className={cn('h-full w-full', !aspectLocked && 'vm-stretch-svg')}
            style={graphicStyle}
          >
            <svg
              viewBox={resolvedCustomVb}
              preserveAspectRatio={aspectLocked ? 'xMidYMid meet' : 'none'}
              className="h-full w-full overflow-visible"
              aria-hidden="true"
              dangerouslySetInnerHTML={{ __html: resolvedCustomSvg }}
            />
          </div>

          {labelPos === 'center' && (
            <div className="pointer-events-auto absolute inset-2 flex items-center justify-center">
              {renderPositionedLabel()}
            </div>
          )}
        </div>

        {labelPos !== 'center' && renderPositionedLabel()}
      </div>
    );
  }

  // Compiled External Icons & Extended Stencils (Icons Tab)
  if (def && def.renderKind !== 'parametric' && def.svgBody) {
    const cssVars: CSSProperties = {
      '--vm-node-fill': effectiveFill,
      '--vm-node-stroke': effectiveStroke,
    } as CSSProperties;

    return (
      <div
        onDoubleClick={(e) => {
          e.stopPropagation();
          startEditing();
        }}
        className={cn(
          'relative flex h-full w-full flex-col items-center justify-center rounded-xl transition-shadow',
          eraserOverlay,
        )}
        style={cssVars}
      >
        <ShapeTransformControls
          nodeId={id}
          width={resolvedW}
          height={resolvedH}
          isVisible={showTransformControls}
          minWidth={36}
          minHeight={36}
          keepAspectRatio={aspectLocked}
          allowRotate
          rotation={rotationDeg}
          onRotate={(deg) => updateLabelStyle({ rotation: deg })}
          onResizeRotated={handleResizeRotated}
        />
        {lockBadge}
        <PortHandles mainPorts={mainPorts} perimeterPorts={perimeterPorts} />

        <div className="relative h-full w-full" style={rotationStyle}>
          <div
            ref={svgHostRef}
            className={cn('h-full w-full', !aspectLocked && 'vm-stretch-svg')}
            style={graphicStyle}
          >
            <svg
              viewBox={def.viewBox || '0 0 100 100'}
              preserveAspectRatio={aspectLocked ? 'xMidYMid meet' : 'none'}
              className="h-full w-full overflow-visible"
              aria-hidden="true"
              dangerouslySetInnerHTML={{ __html: def.svgBody }}
            />
          </div>

          {labelPos === 'center' && (
            <div className="pointer-events-auto absolute inset-2 flex items-center justify-center">
              {renderPositionedLabel()}
            </div>
          )}
        </div>

        {labelPos !== 'center' && renderPositionedLabel()}
      </div>
    );
  }

  // Authoritative Diagram Shapes (Shapes Tab)
  const topPad =
    shapeId === 'db.cylinder' ||
    shapeId === 'erd.database' ||
    shapeId === 'bpmn.data_store'
      ? 'pt-5'
      : shapeId === 'uml.package' ||
          shapeId === 'uml.profile' ||
          shapeId === 'ui.browser' ||
          shapeId === 'ui.modal'
        ? 'pt-6'
        : '';
  const gradId =
    sp.gradientEnabled && sp.gradientColor
      ? `vm-grad-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`
      : undefined;

  return (
    <div
      onDoubleClick={(e) => {
        e.stopPropagation();
        startEditing();
      }}
      className={cn(
        'relative flex h-full w-full items-center justify-center rounded-lg transition-shadow',
        eraserOverlay,
      )}
    >
      <ShapeTransformControls
        nodeId={id}
        width={resolvedW}
        height={resolvedH}
        isVisible={showTransformControls}
        minWidth={36}
        minHeight={24}
        keepAspectRatio={aspectLocked}
        allowRotate
        rotation={rotationDeg}
        onRotate={(deg) => updateLabelStyle({ rotation: deg })}
        onResizeRotated={handleResizeRotated}
      />
      {lockBadge}
      <PortHandles mainPorts={mainPorts} perimeterPorts={perimeterPorts} />

      <div className="relative flex h-full w-full items-center justify-center" style={rotationStyle}>
        <div
          ref={svgHostRef}
          className={cn('absolute inset-0', !aspectLocked && 'vm-stretch-svg')}
          style={graphicStyle}
        >
          <ParametricShapeSvg
            shapeId={shapeId}
            fill={effectiveFill}
            stroke={effectiveStroke}
            headerFill={sp.fillColor ? sp.fillColor : palette.headerVar}
            strokeWidth={effectiveStrokeWidth}
            strokeDasharray={effectiveDash}
            gradientId={gradId}
            gradientColor={sp.gradientColor}
            gradientDirection={sp.gradientDirection}
            rounded={sp.rounded}
            preserveAspectRatio={aspectLocked ? 'xMidYMid meet' : 'none'}
          />
        </div>

        {labelPos === 'center' && renderPositionedLabel(topPad)}
      </div>

      {labelPos !== 'center' && renderPositionedLabel(topPad)}
    </div>
  );
}

export const DiagramNode = memo(DiagramNodeInner);
