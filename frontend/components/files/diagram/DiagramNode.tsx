'use client';

import { Handle, type NodeProps, NodeResizer, Position } from '@xyflow/react';
import { type CSSProperties, memo, useEffect, useState } from 'react';

import { ParametricShapeSvg } from '@/components/files/diagram/ParametricShapeSvg';
import type { DiagramNodeColor } from '@/lib/api/endpoints';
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
            className="!size-2.5 !border-[1.5px] !border-card !bg-blue opacity-75 transition-all hover:!scale-125 hover:opacity-100"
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

  // Auto-load pack shape asynchronously if a saved diagram uses an unloaded pack ID
  useEffect(() => {
    if (!def && shapeId) {
      void ensureShapeLoaded(shapeId);
    }
  }, [def, shapeId]);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.label);

  const commitInlineRename = () => {
    setEditing(false);
    const trimmed = draft.trim();
    const cb = (data as Record<string, unknown>).onRename as
      | ((nodeId: string, label: string) => void)
      | undefined;
    if (trimmed && trimmed !== data.label && cb) {
      cb(id, trimmed);
    }
  };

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
          setDraft(data.label);
          setEditing(false);
        }
      }}
      className="nodrag nopan w-full rounded border border-blue bg-paper px-1.5 py-0.5 text-center text-[12px] font-semibold text-ink focus:outline-none"
    />
  ) : (
    <div
      onDoubleClick={(e) => {
        e.stopPropagation();
        setDraft(data.label);
        setEditing(true);
      }}
      title="Double-click to rename"
      className="break-words text-[12.5px] font-semibold leading-snug text-ink"
    >
      {data.label}
    </div>
  );

  const ports = def?.ports?.length ? def.ports : CARDINAL_PORTS;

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
        className={cn(
          'relative flex h-full w-full min-h-[96px] min-w-[160px] flex-col overflow-hidden rounded-lg border-2 bg-card transition-shadow',
          palette.borderClass,
          selected
            ? 'ring-2 ring-blue ring-offset-2 ring-offset-paper shadow-lg'
            : 'shadow-sm hover:shadow-md',
        )}
      >
        <NodeResizer
          isVisible={Boolean(selected)}
          minWidth={150}
          minHeight={90}
          color="#3b82f6"
        />
        <PortHandles ports={ports} />

        <div
          className={cn(
            'shrink-0 border-b px-3 py-1.5 text-center',
            palette.borderClass,
            palette.headerClass,
          )}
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

  // ---------------------------------------------------------------------------
  // 2. Compiled Vendor / Engineering / Excalidraw Vector Stencil Nodes
  // ---------------------------------------------------------------------------
  if (def && def.renderKind !== 'parametric' && def.svgBody) {
    const isBelow = def.labelPlacement !== 'inside';
    const cssVars: CSSProperties = {
      '--vm-node-fill': palette.fillVar,
      '--vm-node-stroke': palette.strokeHex,
    } as CSSProperties;

    return (
      <div
        className={cn(
          'relative flex h-full w-full flex-col items-center justify-center rounded-xl transition-shadow',
          def.colorMode === 'brand-fixed'
            ? 'border border-line/80 bg-white/95 p-2 shadow-xs'
            : 'p-1',
          selected && 'ring-2 ring-blue ring-offset-2 ring-offset-paper shadow-lg',
        )}
        style={cssVars}
      >
        <NodeResizer
          isVisible={Boolean(selected)}
          minWidth={40}
          minHeight={40}
          keepAspectRatio={Boolean(def.aspectLocked)}
          color="#3b82f6"
        />
        <PortHandles ports={ports} />

        <svg
          viewBox={def.viewBox || '0 0 100 100'}
          className="h-full w-full overflow-visible"
          aria-hidden="true"
          dangerouslySetInnerHTML={{ __html: def.svgBody }}
        />

        {isBelow ? (
          <div className="pointer-events-auto absolute top-full mt-1.5 w-max max-w-[170px] rounded-md border border-line/70 bg-card/95 px-2 py-0.5 text-center shadow-xs backdrop-blur-xs">
            {titleEl}
          </div>
        ) : (
          <div className="pointer-events-auto absolute inset-3 flex flex-col items-center justify-center text-center">
            {titleEl}
            {data.subtitle && (
              <p className="mt-0.5 line-clamp-2 text-[10px] leading-tight text-muted">
                {data.subtitle}
              </p>
            )}
          </div>
        )}
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 3. Built-in Parametric Core Shapes (Flowchart, Databases, BPMN, UML, Arch)
  // ---------------------------------------------------------------------------
  const labelPlacement = def?.labelPlacement ?? 'inside';
  const below = labelPlacement === 'below';
  const topPad =
    shapeId.startsWith('db.') && shapeId !== 'db.datastore' && shapeId !== 'db.queue' && shapeId !== 'db.key_value' && shapeId !== 'db.horizontal_cylinder'
      ? 'pt-5'
      : shapeId === 'uml.swimlane' || shapeId === 'arch.browser'
        ? 'pt-6'
        : '';

  return (
    <div
      className={cn(
        'relative flex h-full w-full items-center justify-center rounded-lg transition-shadow',
        selected ? 'drop-shadow-[0_0_8px_rgba(59,130,246,0.45)]' : '',
      )}
    >
      <NodeResizer
        isVisible={Boolean(selected)}
        minWidth={52}
        minHeight={36}
        keepAspectRatio={Boolean(def?.aspectLocked)}
        color="#3b82f6"
      />
      <PortHandles ports={ports} />

      <div className="absolute inset-0">
        <ParametricShapeSvg
          shapeId={shapeId}
          fill={palette.fillVar}
          stroke={palette.strokeHex}
          headerFill={palette.headerVar}
        />
      </div>

      {below ? (
        <div className="pointer-events-auto absolute top-full mt-1.5 w-max max-w-[180px] rounded-md border border-line/70 bg-card/95 px-2 py-0.5 text-center shadow-xs">
          {titleEl}
        </div>
      ) : (
        <div
          className={cn(
            'relative z-10 flex w-full flex-col items-center justify-center px-3.5 py-2 text-center',
            topPad,
          )}
        >
          {titleEl}
          {data.subtitle && (
            <p className="mt-0.5 line-clamp-2 text-[10.5px] leading-tight text-muted">
              {data.subtitle}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export const DiagramNode = memo(DiagramNodeInner);
