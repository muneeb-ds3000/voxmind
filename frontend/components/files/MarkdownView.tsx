'use client';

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

export function MarkdownView({
  children,
  onEditSectionAtLine,
}: {
  children: string;
  onEditSectionAtLine?: (line: number) => void;
}) {
  const safeMarkdown = escapeRawHtmlTags(children);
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

  return (
    <div className="reading-column w-full max-w-none">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children, node }) => (
            <h2 className="group mt-6 mb-2 text-lg font-semibold text-ink first:mt-0">
              {children}
              {sectionButton(node)}
            </h2>
          ),
          h2: ({ children, node }) => (
            <h2 className="group mt-6 mb-2 text-lg font-semibold text-ink first:mt-0">
              {children}
              {sectionButton(node)}
            </h2>
          ),
          h3: ({ children, node }) => (
            <h3 className="group mt-5 mb-2 text-base font-semibold text-ink first:mt-0">
              {children}
              {sectionButton(node)}
            </h3>
          ),
          h4: ({ children, node }) => (
            <h4 className="group mt-4 mb-1 text-base font-medium text-ink first:mt-0">
              {children}
              {sectionButton(node)}
            </h4>
          ),
          p: ({ children, node }) => (
            <p className="group mt-3 first:mt-0">
              {children}
              {sectionButton(node)}
            </p>
          ),
          // `space-y` rather than margins on <li>, so nested lists stay tight.
          ul: ({ children }) => (
            <ul className="mt-3 list-disc space-y-1.5 pl-5 first:mt-0">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="mt-3 list-decimal space-y-1.5 pl-5 first:mt-0">{children}</ol>
          ),
          li: ({ children }) => <li className="pl-1">{children}</li>,
          strong: ({ children }) => (
            <strong className="font-semibold text-ink">{children}</strong>
          ),
          em: ({ children }) => <em className="italic">{children}</em>,
          blockquote: ({ children }) => (
            <blockquote className="mt-3 border-l-2 border-line pl-4 text-muted">
              {children}
            </blockquote>
          ),
          pre: ({ children }: { children?: React.ReactNode }) => (
            <pre className="mt-3 overflow-x-auto rounded-lg border border-line bg-paper-alt/80 p-3.5 font-mono text-xs leading-relaxed text-ink shadow-sm">
              {children}
            </pre>
          ),
          code: ({ className, children }: { className?: string; children?: React.ReactNode }) => {
            const isBlock = Boolean(className) || (typeof children === 'string' && children.includes('\n'));
            if (isBlock) {
              return <code className="block font-mono text-xs">{children}</code>;
            }
            return (
              <code className="rounded bg-paper-alt px-1.5 py-0.5 font-mono text-[0.88em] text-ink">
                {children}
              </code>
            );
          },
          hr: () => <hr className="my-6 border-line" />,
          a: ({ children }) => <span>{children}</span>, // links are never actionable here
          // Tables are rare but Gemma does emit them; keep them scrollable so a
          // wide one never breaks the page layout.
          table: ({ children }) => (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full border-collapse text-sm">{children}</table>
            </div>
          ),
          th: ({ children }) => (
            <th className="border border-line bg-paper-alt px-3 py-1.5 text-left font-semibold">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="border border-line px-3 py-1.5 align-top">{children}</td>
          ),
        }}
      >
        {safeMarkdown}
      </Markdown>
    </div>
  );
}
