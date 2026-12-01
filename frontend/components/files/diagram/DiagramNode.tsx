'use client';

import { Handle, type NodeProps, Position } from '@xyflow/react';
import { memo, useState } from 'react';

import type { DiagramNodeColor, DiagramNodeShape } from '@/lib/api/endpoints';
import type { DiagramRFNode } from '@/lib/utils/diagramLayout';
import { cn } from '@/lib/utils/cn';

export interface DiagramNodeCallbacks {
  onRename?: (nodeId: string, nextLabel: string) => void;
}

const COLOR_STYLES: Record<
  DiagramNodeColor,
  { border: string; bg: string; headerBg: string; accent: string; text: string }
> = {
  blue: {
    border: 'border-blue/60',
    bg: 'bg-card',
    headerBg: 'bg-blue-wash/80',
    accent: 'bg-blue',
    text: 'text-blue-ink',
  },
  mint: {
    border: 'border-mint/60',
    bg: 'bg-card',
    headerBg: 'bg-mint-wash/80',
    accent: 'bg-mint',
    text: 'text-mint-ink',
  },
  amber: {
    border: 'border-sunny/75',
    bg: 'bg-card',
    headerBg: 'bg-sunny-wash/80',
    accent: 'bg-amber',
    text: 'text-amber-ink',
  },
  coral: {
    border: 'border-coral/60',
    bg: 'bg-card',
    headerBg: 'bg-coral-wash/80',
    accent: 'bg-coral',
    text: 'text-coral-ink',
  },
  purple: {
    border: 'border-indigo-400/70',
    bg: 'bg-card',
    headerBg: 'bg-indigo-500/15',
    accent: 'bg-indigo-500',
    text: 'text-indigo-500 dark:text-indigo-300',
  },
  slate: {
    border: 'border-line',
    bg: 'bg-paper-alt',
    headerBg: 'bg-paper',
    accent: 'bg-muted',
    text: 'text-ink',
  },
};

function FourHandles() {
  const handleClass =
    '!size-2.5 !border-[1.5px] !border-card !bg-blue transition-transform hover:!scale-125';
  return (
    <>
      <Handle id="top" type="target" position={Position.Top} className={handleClass} />
      <Handle id="left" type="target" position={Position.Left} className={handleClass} />
      <Handle id="bottom" type="source" position={Position.Bottom} className={handleClass} />
      <Handle id="right" type="source" position={Position.Right} className={handleClass} />
    </>
  );
}

function DiagramNodeInner({ id, data, selected }: NodeProps<DiagramRFNode>) {
  const shape: DiagramNodeShape = data.shape ?? 'process';
  const color: DiagramNodeColor = data.color ?? 'blue';
  const palette = COLOR_STYLES[color] ?? COLOR_STYLES.blue;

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
      className="nodrag nopan w-full rounded border border-blue bg-paper px-1.5 py-0.5 text-center text-[13px] font-semibold text-ink focus:outline-none"
    />
  ) : (
    <div
      onDoubleClick={(e) => {
        e.stopPropagation();
        setDraft(data.label);
        setEditing(true);
      }}
      title="Double-click to rename"
      className="break-words text-[13px] font-semibold leading-snug text-ink"
    >
      {data.label}
    </div>
  );

  const ringClass = selected
    ? 'ring-2 ring-blue ring-offset-2 ring-offset-paper shadow-lg'
    : 'shadow-sm hover:shadow-md';

  if (shape === 'decision') {
    return (
      <div className="relative flex min-h-[110px] w-[176px] items-center justify-center">
        <FourHandles />
        <div
          className={cn(
            'absolute inset-3 rotate-45 rounded-md border-2 transition-shadow',
            palette.border,
            palette.headerBg,
            ringClass,
          )}
        />
        <div className="relative z-10 px-6 py-2 text-center">
          {titleEl}
          {data.subtitle && (
            <p className="mt-0.5 line-clamp-2 text-[10px] text-muted">{data.subtitle}</p>
          )}
        </div>
      </div>
    );
  }

  if (shape === 'terminal') {
    return (
      <div
        className={cn(
          'relative min-w-[168px] max-w-[230px] rounded-full border-2 px-5 py-3 text-center transition-shadow',
          palette.border,
          palette.headerBg,
          ringClass,
        )}
      >
        <FourHandles />
        {titleEl}
        {data.subtitle && (
          <p className="mt-0.5 line-clamp-2 text-[11px] text-muted">{data.subtitle}</p>
        )}
      </div>
    );
  }

  if (shape === 'database') {
    return (
      <div
        className={cn(
          'relative min-w-[184px] max-w-[236px] overflow-hidden rounded-b-xl rounded-t-[18px] border-2 transition-shadow',
          palette.border,
          palette.bg,
          ringClass,
        )}
      >
        <FourHandles />
        <div
          className={cn(
            'h-3.5 w-full border-b',
            palette.border,
            palette.headerBg,
          )}
        />
        <div className="px-3.5 py-2.5 text-center">
          {titleEl}
          {data.subtitle && (
            <p className="mt-1 line-clamp-3 text-[11px] text-muted">{data.subtitle}</p>
          )}
        </div>
      </div>
    );
  }

  if (shape === 'class') {
    const members = (data.subtitle || '')
      .split(/\s*\|\s*|\n+/)
      .map((s) => s.trim())
      .filter(Boolean);

    return (
      <div
        className={cn(
          'relative min-w-[216px] max-w-[264px] overflow-hidden rounded-lg border-2 transition-shadow',
          palette.border,
          palette.bg,
          ringClass,
        )}
      >
        <FourHandles />
        <div
          className={cn(
            'border-b px-3 py-2 text-center',
            palette.border,
            palette.headerBg,
          )}
        >
          <span
            className={cn(
              'block text-[9px] font-bold uppercase tracking-widest',
              palette.text,
            )}
          >
            &laquo;class&raquo;
          </span>
          {titleEl}
        </div>
        <div className="px-3 py-2 text-left font-mono text-[11px] leading-relaxed text-muted">
          {members.length > 0 ? (
            members.slice(0, 6).map((member, idx) => (
              <div key={idx} className="truncate">
                {member}
              </div>
            ))
          ) : (
            <div className="italic opacity-65">No members listed</div>
          )}
        </div>
      </div>
    );
  }

  if (shape === 'note') {
    return (
      <div
        className={cn(
          'relative min-w-[196px] max-w-[248px] rounded-lg rounded-tr-none border-2 border-dashed px-3.5 py-2.5 transition-shadow',
          palette.border,
          palette.headerBg,
          ringClass,
        )}
      >
        <FourHandles />
        <span
          aria-hidden="true"
          className="absolute right-0 top-0 size-3 border-b border-l border-line bg-card/90"
        />
        {titleEl}
        {data.subtitle && (
          <p className="mt-1 whitespace-pre-wrap text-[11px] leading-snug text-muted">
            {data.subtitle}
          </p>
        )}
      </div>
    );
  }

  // Default: 'process' architecture/step card
  return (
    <div
      className={cn(
        'relative min-w-[198px] max-w-[248px] overflow-hidden rounded-xl border-2 transition-shadow',
        palette.border,
        palette.bg,
        ringClass,
      )}
    >
      <FourHandles />
      <div className={cn('h-1.5 w-full', palette.accent)} />
      <div className="px-3.5 py-2.5 text-center">
        {titleEl}
        {data.subtitle && (
          <p className="mt-1 line-clamp-3 text-[11px] leading-snug text-muted">
            {data.subtitle}
          </p>
        )}
      </div>
    </div>
  );
}

export const DiagramNode = memo(DiagramNodeInner);
