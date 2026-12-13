'use client';

import { memo, useMemo } from 'react';
import { Pencil } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * Escape raw HTML-like tags (`<div class="container">`, `<span>`, `<address>`)
 * outside fenced code blocks and inline code spans so `react-markdown` renders
 * them as visible literal text instead of stripping them as raw HTML.
 *
 * Line breaks are preserved 1-for-1 so line-based AST mappings (`MutableMarkdown`)
 * remain exact.
 */
export function escapeRawHtmlTags(markdown: string): string {
  if (!markdown || !markdown.includes('<')) return markdown;
  let inFence = false;
  return markdown
    .split('\n')
    .map((line) => {
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      // Split by inline code spans (`...`) so code spans stay untouched.
      return line
        .split(/(`[^`]*`)/g)
        .map((segment, idx) =>
          idx % 2 === 1 ? segment : segment.replace(/<(?=[A-Za-z!/])/g, '\\<'),
        )
        .join('');
    })
    .join('\n');
}

/**
 * Renders the Summarize / Explain output.
 *
 * Those prompts ask the model for Markdown structure — headings and bullet
 * points — so the result can be scanned rather than read as a wall of prose.
 * Without a renderer the user just sees literal `##` and `**` on screen.
 *
 * Elements are mapped explicitly to the design tokens instead of pulling in a
 * typography plugin: the model only ever emits a small subset, and the output
 * should look like the rest of the app rather than like generic documentation.
 *
 * The Markdown is model output, not user HTML, and react-markdown builds React
 * elements rather than injecting HTML — so there is no dangerouslySetInnerHTML
 * and no injection surface here.
 */
function nodeStartLine(node: unknown): number | null {
  const line = (node as { position?: { start?: { line?: number } } })?.position
    ?.start?.line;
  return typeof line === 'number' && line > 0 ? line : null;
}

/**
 * Split Markdown into completed top-level blocks (respecting fenced code blocks)
 * plus one trailing active block so SSE streaming renders in O(1) per token instead
 * of re-parsing the whole document from scratch on every chunk (A4).
 */
export function splitMarkdownStreamingBlocks(markdown: string): string[] {
  if (!markdown) return [];
  const lines = markdown.split('\n');
  const blocks: string[] = [];
  let buf: string[] = [];
  let inFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      buf.push(line);
      continue;
    }
    if (!inFence && line.trim() === '' && buf.length > 0) {
      blocks.push(buf.join('\n'));
      buf = [];
    } else {
      buf.push(line);
    }
  }
  if (buf.length > 0) {
    blocks.push(buf.join('\n'));
  }
  return blocks;
}

const FrozenMarkdownBlock = memo(function FrozenMarkdownBlock({
  content,
  components,
}: {
  content: string;
  components: Record<string, unknown>;
}) {
  return (
    <Markdown remarkPlugins={[remarkGfm]} components={components}>
      {content}
    </Markdown>
  );
});

export function MarkdownView({
  children,
  onEditSectionAtLine,
  streaming = false,
}: {
  children: string;
  onEditSectionAtLine?: (line: number) => void;
  streaming?: boolean;
}) {
  const safeMarkdown = useMemo(() => escapeRawHtmlTags(children), [children]);
  const components = useMemo(() => {
    const sectionButton = (node: unknown) => {
      if (!onEditSectionAtLine) return null;
      const line = nodeStartLine(node);
      if (line === null) return null;
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onEditSectionAtLine(line);
          }}
          aria-label="Quick edit this section"
          title="Quick edit this section in place"
          className="ml-2 inline-flex size-6 align-middle items-center justify-center rounded-md border border-line/70 bg-paper text-muted opacity-0 shadow-2xs transition-all duration-150 hover:border-blue hover:bg-blue-wash hover:text-blue-ink group-hover:opacity-100 focus-visible:opacity-100"
        >
          <Pencil className="size-3" aria-hidden="true" />
        </button>
      );
    };

    return {
      h1: ({ children: c, node }: { children?: React.ReactNode; node?: unknown }) => (
        <h2 className="group mt-6 mb-2 text-lg font-semibold text-ink first:mt-0">
          {c}
          {sectionButton(node)}
        </h2>
      ),
      h2: ({ children: c, node }: { children?: React.ReactNode; node?: unknown }) => (
        <h2 className="group mt-6 mb-2 text-lg font-semibold text-ink first:mt-0">
          {c}
          {sectionButton(node)}
        </h2>
      ),
      h3: ({ children: c, node }: { children?: React.ReactNode; node?: unknown }) => (
        <h3 className="group mt-5 mb-2 text-base font-semibold text-ink first:mt-0">
          {c}
          {sectionButton(node)}
        </h3>
      ),
      h4: ({ children: c, node }: { children?: React.ReactNode; node?: unknown }) => (
        <h4 className="group mt-4 mb-1 text-base font-medium text-ink first:mt-0">
          {c}
          {sectionButton(node)}
        </h4>
      ),
      p: ({ children: c, node }: { children?: React.ReactNode; node?: unknown }) => (
        <p className="group mt-3 first:mt-0">
          {c}
          {sectionButton(node)}
        </p>
      ),
      ul: ({ children: c }: { children?: React.ReactNode }) => (
        <ul className="mt-3 list-disc space-y-1.5 pl-5 first:mt-0">{c}</ul>
      ),
      ol: ({ children: c }: { children?: React.ReactNode }) => (
        <ol className="mt-3 list-decimal space-y-1.5 pl-5 first:mt-0">{c}</ol>
      ),
      li: ({ children: c }: { children?: React.ReactNode }) => <li className="pl-1">{c}</li>,
      strong: ({ children: c }: { children?: React.ReactNode }) => (
        <strong className="font-semibold text-ink">{c}</strong>
      ),
      em: ({ children: c }: { children?: React.ReactNode }) => <em className="italic">{c}</em>,
      blockquote: ({ children: c }: { children?: React.ReactNode }) => (
        <blockquote className="mt-3 border-l-2 border-line pl-4 text-muted">{c}</blockquote>
      ),
      pre: ({ children: c }: { children?: React.ReactNode }) => (
        <pre className="mt-3 overflow-x-auto rounded-lg border border-line bg-paper-alt/80 p-3.5 font-mono text-xs leading-relaxed text-ink shadow-sm">
          {c}
        </pre>
      ),
      code: ({ className, children: c }: { className?: string; children?: React.ReactNode }) => {
        const isBlock = Boolean(className) || (typeof c === 'string' && c.includes('\n'));
        if (isBlock) {
          return <code className="block font-mono text-xs">{c}</code>;
        }
        return (
          <code className="rounded bg-paper-alt px-1.5 py-0.5 font-mono text-[0.88em] text-ink">
            {c}
          </code>
        );
      },
      hr: () => <hr className="my-6 border-line" />,
      a: ({ children: c }: { children?: React.ReactNode }) => <span>{c}</span>,
      table: ({ children: c }: { children?: React.ReactNode }) => (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse text-sm">{c}</table>
        </div>
      ),
      th: ({ children: c }: { children?: React.ReactNode }) => (
        <th className="border border-line bg-paper-alt px-3 py-1.5 text-left font-semibold">
          {c}
        </th>
      ),
      td: ({ children: c }: { children?: React.ReactNode }) => (
        <td className="border border-line px-3 py-1.5 align-top">{c}</td>
      ),
    };
  }, [onEditSectionAtLine]);

  // Use O(1) frozen-block incremental rendering when actively streaming tokens (A4)
  // without section-line quick-edit buttons (since block splitting resets relative lines).
  const useFrozenBlocks = streaming && !onEditSectionAtLine;
  const blocks = useMemo(
    () => (useFrozenBlocks ? splitMarkdownStreamingBlocks(safeMarkdown) : null),
    [useFrozenBlocks, safeMarkdown],
  );

  return (
    <div className="reading-column w-full">
      {blocks ? (
        blocks.map((block, idx) => (
          <FrozenMarkdownBlock key={idx} content={block} components={components} />
        ))
      ) : (
        <Markdown remarkPlugins={[remarkGfm]} components={components}>
          {safeMarkdown}
        </Markdown>
      )}
    </div>
  );
}
