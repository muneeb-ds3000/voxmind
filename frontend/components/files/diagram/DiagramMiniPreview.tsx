'use client';

import type { DiagramPreviewNode } from '@/lib/api/endpoints';
import { cn } from '@/lib/utils/cn';

const PREVIEW_STROKE_COLORS: Record<string, string> = {
  blue: '#3b82f6',
  mint: '#10b981',
  amber: '#f59e0b',
  coral: '#ef4444',
  purple: '#8b5cf6',
  slate: '#64748b',
};

export function DiagramMiniPreview({
  nodes,
  className,
}: {
  nodes: DiagramPreviewNode[];
  className?: string;
}) {
  if (!nodes || nodes.length === 0) {
    return (
      <div
        className={cn(
          'flex items-center justify-center rounded-lg border border-dashed border-line/80 bg-paper-alt/60 text-[10px] text-muted',
          className,
        )}
      >
        Blank Canvas
      </div>
    );
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.w);
    maxY = Math.max(maxY, n.y + n.h);
  }

  const pad = 28;
  const vw = Math.max(120, maxX - minX + pad * 2);
  const vh = Math.max(80, maxY - minY + pad * 2);
  const ox = minX - pad;
  const oy = minY - pad;

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border border-line/70 bg-paper-alt/70 p-1.5',
        className,
      )}
    >
      <svg
        viewBox={`${ox} ${oy} ${vw} ${vh}`}
        className="h-full w-full"
        aria-hidden="true"
      >
        {nodes.map((n, idx) => {
          const stroke = PREVIEW_STROKE_COLORS[n.color] ?? PREVIEW_STROKE_COLORS.slate;
          if (n.shape === 'decision') {
            const cx = n.x + n.w / 2;
            const cy = n.y + n.h / 2;
            const pts = `${cx},${n.y} ${n.x + n.w},${cy} ${cx},${n.y + n.h} ${n.x},${cy}`;
            return (
              <polygon
                key={idx}
                points={pts}
                fill="var(--card)"
                stroke={stroke}
                strokeWidth={Math.max(4, vw * 0.008)}
                strokeLinejoin="round"
              />
            );
          }
          if (n.shape === 'terminal') {
            return (
              <rect
                key={idx}
                x={n.x}
                y={n.y}
                width={n.w}
                height={n.h}
                rx={Math.min(n.w, n.h) / 2}
                fill="var(--card)"
                stroke={stroke}
                strokeWidth={Math.max(4, vw * 0.008)}
              />
            );
          }
          return (
            <rect
              key={idx}
              x={n.x}
              y={n.y}
              width={n.w}
              height={n.h}
              rx={8}
              fill="var(--card)"
              stroke={stroke}
              strokeWidth={Math.max(4, vw * 0.008)}
            />
          );
        })}
      </svg>
    </div>
  );
}
