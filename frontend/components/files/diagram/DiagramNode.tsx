'use client';

import { Handle, type NodeProps, NodeResizer, Position } from '@xyflow/react';
import { Lock } from 'lucide-react';
import { type CSSProperties, memo, useEffect, useState } from 'react';

import { ParametricShapeSvg } from '@/components/files/diagram/ParametricShapeSvg';
import type {
  DiagramFontFamily,
  DiagramNodeColor,
  DiagramNodeStyleProps,
} from '@/lib/api/endpoints';
import { CARDINAL_PORTS, legacyShapeToCoreId } from '@/lib/diagram/coreShapes';
import {
  ensureShapeLoaded,
  getShapeDefinition,
  useShapeRegistryVersion,
} from '@/lib/diagram/shapeRegistry';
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
    strokeHex: 'var(--amber)',
    fillVar: 'var(--card)',
    headerVar: 'var(--sunny-wash)',
    borderClass: 'border-sunny/80',
    headerClass: 'bg-sunny-wash/85',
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
  slate: {
    strokeHex: 'var(--muted)',
    fillVar: 'var(--paper-alt)',
    headerVar: 'var(--paper)',
    borderClass: 'border-line',
    headerClass: 'bg-paper',
    tagClass: 'text-muted',
  },
};

const COMPARTMENT_IDS = new Set([
  'uml.class',
  'uml.interface',
  'uml.abstract',
  'uml.enum',
  'erd.entity',
]);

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

function dashArrayFor(pattern?: DiagramNodeStyleProps['strokePattern']): string | undefined {
  if (pattern === 'dashed') return '6 4';
  if (pattern === 'dotted') return '2 3';
  return undefined;
}

function PortHandles({ ports }: { ports: NormalizedPort[] }) {
  return (
    <>
      {ports.map((port, idx) => {
        const position = sideToPosition(port.side);
        const type =
          port.side === 'top' || port.side === 'left' ? 'target' : 'source';
        const style: CSSProperties = {
          left: `${port.x * 100}%`,
          top: `${port.y * 100}%`,
          transform: 'translate(-50%, -50%)',
        };
        return (
          <Handle
            key={`${port.id}-${idx}`}
            id={`${port.id}-${idx}`}
            type={type}
            position={position}
            style={style}
            title={port.id}
            className="!size-2.5 !border-[1.5px] !border-card !bg-blue opacity-70 transition-all hover:!scale-125 hover:opacity-100"
          />
        );
      })}
    </>
  );
}

function DiagramNodeInner({ id, data, selected }: NodeProps<DiagramRFNode>) {
  useShapeRegistryVersion();

  const shapeId = data.shapeId || legacyShapeToCoreId(data.shape);
  const def = getShapeDefinition(shapeId);
  const color: DiagramNodeColor = data.color ?? 'blue';
  const palette = COLOR_VARIANTS[color] ?? COLOR_VARIANTS.blue;
  const sp: DiagramNodeStyleProps = data.styleProps ?? {};
  const locked = Boolean(data.locked);

  useEffect(() => {
    if (!def && shapeId) {
      void ensureShapeLoaded(shapeId);
    }
  }, [def, shapeId]);

  const currentLabel = data.label ?? '';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(currentLabel);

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
    if (locked) return;
    setDraft(currentLabel);
    setEditing(true);
  };

  const labelTextStyle: CSSProperties = {
    fontFamily: fontFamilyCss(sp.fontFamily),
    fontSize: sp.fontSize ? `${sp.fontSize}px` : undefined,
    fontWeight: sp.fontBold === false ? 400 : 600,
    fontStyle: sp.fontItalic ? 'italic' : undefined,
    textDecoration: sp.fontUnderline ? 'underline' : undefined,
    textAlign: sp.textAlign ?? 'center',
    color: sp.fontColor || undefined,
    opacity: typeof sp.textOpacity === 'number' ? sp.textOpacity / 100 : undefined,
    backgroundColor: sp.labelBgEnabled ? sp.labelBgColor || 'var(--card)' : undefined,
    padding: sp.labelBgEnabled ? '1px 5px' : undefined,
    borderRadius: sp.labelBgEnabled ? '4px' : undefined,
  };

  const hasLabel = currentLabel.trim().length > 0;

  const titleEl = editing ? (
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
      placeholder="Empty label…"
      className="nodrag nopan w-full min-w-[72px] rounded border border-blue bg-paper px-1.5 py-0.5 text-center text-[12px] font-semibold text-ink focus:outline-none"
    />
  ) : hasLabel ? (
    <div
      onDoubleClick={(e) => {
        e.stopPropagation();
        startEditing();
      }}
      title={locked ? 'Locked' : 'Double-click to edit or clear label'}
      style={labelTextStyle}
      className={cn(
        'w-full break-words text-[12.5px] leading-snug',
        !sp.fontColor && 'text-ink',
      )}
    >
      {currentLabel}
    </div>
  ) : null;

  const ports = def?.ports?.length ? def.ports : CARDINAL_PORTS;
  const effectiveFill = sp.fillEnabled === false ? 'none' : sp.fillColor || palette.fillVar;
  const effectiveStroke = sp.strokeEnabled === false ? 'none' : sp.strokeColor || palette.strokeHex;
  const effectiveStrokeWidth = sp.strokeWidth ?? 2;
  const effectiveDash = dashArrayFor(sp.strokePattern);
  const nodeOpacity = typeof sp.opacity === 'number' ? sp.opacity / 100 : 1;
  const aspectLocked = sp.aspectLocked ?? Boolean(def?.aspectLocked);

  const transformParts: string[] = [];
  if (typeof sp.rotation === 'number' && sp.rotation !== 0) {
    transformParts.push(`rotate(${sp.rotation}deg)`);
  }
  if (sp.flipH) transformParts.push('scaleX(-1)');
  if (sp.flipV) transformParts.push('scaleY(-1)');
  const graphicStyle: CSSProperties = {
    opacity: nodeOpacity,
    ...(transformParts.length > 0 ? { transform: transformParts.join(' ') } : {}),
    ...(sp.shadow ? { filter: 'drop-shadow(0 4px 10px rgba(0,0,0,0.32))' } : {}),
  };

  const lockBadge = locked && selected && (
    <span
      title="Node locked"
      className="pointer-events-none absolute -right-2 -top-2 z-20 flex size-5 items-center justify-center rounded-full border border-line bg-card text-amber-ink shadow-xs"
    >
      <Lock className="size-2.5" aria-hidden="true" />
    </span>
  );

  // ---------------------------------------------------------------------------
  // 1. Compartment Card Nodes (UML Class, Interface, Abstract, Enum, ER Table)
  // ---------------------------------------------------------------------------
  if (COMPARTMENT_IDS.has(shapeId)) {
    const stereotype =
      shapeId === 'uml.interface'
        ? '«interface»'
        : shapeId === 'uml.abstract'
          ? '«abstract»'
          : shapeId === 'uml.enum'
            ? '«enum»'
            : shapeId === 'erd.entity'
              ? '«entity»'
              : '«class»';

    const members = (data.subtitle || '')
      .split(/\s*\|\s*|\n+/)
      .map((s) => s.trim())
      .filter(Boolean);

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
          borderStyle: sp.strokePattern ?? 'solid',
          ...(transformParts.length > 0 ? { transform: transformParts.join(' ') } : {}),
        }}
        className={cn(
          'relative flex h-full w-full min-h-[96px] min-w-[160px] flex-col overflow-hidden bg-card transition-shadow',
          sp.rounded === false ? 'rounded-none' : 'rounded-lg',
          !sp.strokeColor && palette.borderClass,
          sp.shadow && 'shadow-xl',
          selected
            ? 'ring-2 ring-blue ring-offset-2 ring-offset-paper shadow-lg'
            : 'shadow-sm hover:shadow-md',
        )}
      >
        <NodeResizer
          isVisible={Boolean(selected) && !locked}
          minWidth={150}
          minHeight={90}
          keepAspectRatio={aspectLocked}
          color="#3b82f6"
        />
        {lockBadge}
        <PortHandles ports={ports} />

        <div
          className={cn(
            'shrink-0 border-b px-3 py-1.5 text-center',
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
          <span
            className={cn(
              'block text-[9px] font-bold uppercase tracking-widest',
              palette.tagClass,
            )}
          >
            {stereotype}
          </span>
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
    );
  }

  const labelPos =
    sp.labelPosition && sp.labelPosition !== 'auto'
      ? sp.labelPosition
      : def?.labelPlacement === 'below'
        ? 'bottom'
        : 'center';

  const renderPositionedLabel = (topPadClass = '') => {
    if (!titleEl && !data.subtitle) return null;
    if (labelPos === 'bottom') {
      if (!titleEl) return null;
      return (
        <div className="pointer-events-auto absolute top-full mt-1.5 w-max max-w-[190px] rounded-md border border-line/70 bg-card/95 px-2 py-0.5 text-center shadow-xs backdrop-blur-xs">
          {titleEl}
        </div>
      );
    }
    if (labelPos === 'top') {
      if (!titleEl) return null;
      return (
        <div className="pointer-events-auto absolute bottom-full mb-1.5 w-max max-w-[190px] rounded-md border border-line/70 bg-card/95 px-2 py-0.5 text-center shadow-xs backdrop-blur-xs">
          {titleEl}
        </div>
      );
    }
    if (labelPos === 'left') {
      if (!titleEl) return null;
      return (
        <div className="pointer-events-auto absolute right-full mr-2 w-max max-w-[160px] rounded-md border border-line/70 bg-card/95 px-2 py-0.5 text-right shadow-xs backdrop-blur-xs">
          {titleEl}
        </div>
      );
    }
    if (labelPos === 'right') {
      if (!titleEl) return null;
      return (
        <div className="pointer-events-auto absolute left-full ml-2 w-max max-w-[160px] rounded-md border border-line/70 bg-card/95 px-2 py-0.5 text-left shadow-xs backdrop-blur-xs">
          {titleEl}
        </div>
      );
    }

    const vJustify =
      sp.verticalAlign === 'top'
        ? 'justify-start pt-2'
        : sp.verticalAlign === 'bottom'
          ? 'justify-end pb-2'
          : 'justify-center';

    return (
      <div
        className={cn(
          'pointer-events-auto relative z-10 flex h-full w-full flex-col items-center px-3 py-1.5',
          vJustify,
          topPadClass,
        )}
      >
        {titleEl}
        {data.subtitle && (
          <p className="mt-0.5 line-clamp-2 text-[10.5px] leading-tight text-muted">
            {data.subtitle}
          </p>
        )}
      </div>
    );
  };

  // ---------------------------------------------------------------------------
  // 2. Compiled Official Vendor / Engineering / Excalidraw Stencil & SVG Nodes
  // ---------------------------------------------------------------------------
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
          'relative flex h-full w-full flex-col items-center justify-center rounded-xl p-0.5 transition-shadow',
          selected && 'ring-2 ring-blue/70 ring-offset-2 ring-offset-paper',
        )}
        style={cssVars}
      >
        <NodeResizer
          isVisible={Boolean(selected) && !locked}
          minWidth={36}
          minHeight={36}
          keepAspectRatio={aspectLocked}
          color="#3b82f6"
        />
        {lockBadge}
        <PortHandles ports={ports} />

        <div className="h-full w-full" style={graphicStyle}>
          <svg
            viewBox={def.viewBox || '0 0 100 100'}
            className="h-full w-full overflow-visible"
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: def.svgBody }}
          />
        </div>

        {labelPos === 'center' ? (
          <div className="pointer-events-auto absolute inset-2 flex items-center justify-center">
            {renderPositionedLabel()}
          </div>
        ) : (
          renderPositionedLabel()
        )}
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 3. Built-in Lean Parametric Core Primitives
  // ---------------------------------------------------------------------------
  const topPad = shapeId === 'db.cylinder' ? 'pt-5' : '';
  const gradId =
    sp.gradientEnabled && sp.gradientColor ? `vm-grad-${id.replace(/[^a-zA-Z0-9_-]/g, '')}` : undefined;

  return (
    <div
      onDoubleClick={(e) => {
        e.stopPropagation();
        startEditing();
      }}
      className={cn(
        'relative flex h-full w-full items-center justify-center rounded-lg transition-shadow',
        selected ? 'drop-shadow-[0_0_8px_rgba(59,130,246,0.45)]' : '',
      )}
    >
      <NodeResizer
        isVisible={Boolean(selected) && !locked}
        minWidth={48}
        minHeight={36}
        keepAspectRatio={aspectLocked}
        color="#3b82f6"
      />
      {lockBadge}
      <PortHandles ports={ports} />

      <div className="absolute inset-0" style={graphicStyle}>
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
        />
      </div>

      {renderPositionedLabel(topPad)}
    </div>
  );
}

export const DiagramNode = memo(DiagramNodeInner);
