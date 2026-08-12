'use client';

/**
 * The document, with each block mutable for narration.
 *
 * The automatic passes remove what is decidable — repeated section labels,
 * running footers, lines that only point at a diagram. What is left is
 * judgement: one reader wants the worked example read aloud, another does not.
 * Rather than guess harder, this lets the reader say so.
 *
 * Muting changes the audio and nothing else. The text on screen stays whole,
 * the Word download stays whole, and un-muting restores the passage instantly —
 * because it was never removed, only marked.
 *
 * Blocks map back to their source lines through `node.position`, which
 * remark-parse records for every node. That is the reason a block is the unit
 * here rather than an arbitrary text selection: a selection spanning half a
 * sentence has no line to key on, while a paragraph, list item or heading is
 * exactly the thing narration decides about.
 */

import { VolumeX, Volume2 } from 'lucide-react';
import type { ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { cn } from '@/lib/utils/cn';

/** Matches the backend's `normalise`: compare by words, ignore case and spacing. */
export function narrationKey(line: string): string {
  return line.trim().split(/\s+/).join(' ').toLowerCase();
}

/** The source lines a rendered node came from. */
function sourceLines(node: unknown, source: string): string[] {
  const position = (node as { position?: { start: { line: number }; end: { line: number } } })
    ?.position;
  if (!position) return [];
  const all = source.split('\n');
  return all.slice(position.start.line - 1, position.end.line).filter((l) => l.trim());
}

export function MutableMarkdown({
  children,
  muted,
  onToggle,
}: {
  children: string;
  muted: Set<string>;
  /** Given the block's source lines and whether they should now be muted. */
  onToggle: (lines: string[], mute: boolean) => void;
}) {
  const source = children;

  /** Wrap a block so it can be muted, keeping its own element and styling. */
  function mutable(render: (kids: ReactNode) => ReactNode) {
    return function Block({ children: kids, node }: { children?: ReactNode; node?: unknown }) {
      const lines = sourceLines(node, source);
      // A block with no source lines cannot be keyed, so it is simply not
      // mutable — better than a control that silently does nothing.
      if (!lines.length) return <>{render(kids)}</>;

      const isMuted = lines.every((l) => muted.has(narrationKey(l)));
      return (
        <div className="group relative">
          <div className={cn(isMuted && 'opacity-45')}>{render(kids)}</div>
          <button
            type="button"
            onClick={() => onToggle(lines, !isMuted)}
            aria-pressed={isMuted}
            aria-label={isMuted ? 'Include this when reading aloud' : 'Skip this when reading aloud'}
            title={isMuted ? 'Include when reading aloud' : 'Skip when reading aloud'}
            className={cn(
              'absolute -left-8 top-1 rounded p-1 text-muted transition',
              'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
              'hover:bg-paper-alt hover:text-ink',
              isMuted && 'opacity-100 text-blue-ink',
            )}
          >
            {isMuted ? (
              <VolumeX className="size-4" aria-hidden="true" />
            ) : (
              <Volume2 className="size-4" aria-hidden="true" />
            )}
          </button>
        </div>
      );
    };
  }

  return (
    <div className="reading-column">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: mutable((k) => (
            <h2 className="mt-6 mb-2 text-lg font-semibold text-ink first:mt-0">{k}</h2>
          )),
          h2: mutable((k) => (
            <h2 className="mt-6 mb-2 text-lg font-semibold text-ink first:mt-0">{k}</h2>
          )),
          h3: mutable((k) => (
            <h3 className="mt-5 mb-2 text-base font-semibold text-ink first:mt-0">{k}</h3>
          )),
          h4: mutable((k) => (
            <h4 className="mt-4 mb-1 text-base font-medium text-ink first:mt-0">{k}</h4>
          )),
          p: mutable((k) => <p className="mt-3 first:mt-0">{k}</p>),
          // Lists are mutable per ITEM, not per list: a reader wants to drop one
          // worked example, not every bullet under a heading.
          ul: ({ children: k }) => (
            <ul className="mt-3 list-disc space-y-1.5 pl-5 first:mt-0">{k}</ul>
          ),
          ol: ({ children: k }) => (
            <ol className="mt-3 list-decimal space-y-1.5 pl-5 first:mt-0">{k}</ol>
          ),
          li: mutable((k) => <li className="pl-1">{k}</li>),
          strong: ({ children: k }) => <strong className="font-semibold text-ink">{k}</strong>,
          em: ({ children: k }) => <em className="italic">{k}</em>,
          blockquote: mutable((k) => (
            <blockquote className="mt-3 border-l-2 border-line pl-4 text-muted">{k}</blockquote>
          )),
          code: ({ children: k }) => (
            <code className="rounded bg-paper-alt px-1.5 py-0.5 text-[0.9em]">{k}</code>
          ),
          hr: () => <hr className="my-6 border-line" />,
          a: ({ children: k }) => <span>{k}</span>,
          table: ({ children: k }) => (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full border-collapse text-sm">{k}</table>
            </div>
          ),
          th: ({ children: k }) => (
            <th className="border border-line bg-paper-alt px-3 py-1.5 text-left font-semibold">
              {k}
            </th>
          ),
          td: ({ children: k }) => (
            <td className="border border-line px-3 py-1.5 align-top">{k}</td>
          ),
        }}
      >
        {source}
      </Markdown>
    </div>
  );
}
