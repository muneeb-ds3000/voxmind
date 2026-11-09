'use client';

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
export function MarkdownView({ children }: { children: string }) {
  const safeMarkdown = escapeRawHtmlTags(children);
  return (
    <div className="reading-column w-full max-w-none">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h2 className="mt-6 mb-2 text-lg font-semibold text-ink first:mt-0">
              {children}
            </h2>
          ),
          h2: ({ children }) => (
            <h2 className="mt-6 mb-2 text-lg font-semibold text-ink first:mt-0">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="mt-5 mb-2 text-base font-semibold text-ink first:mt-0">
              {children}
            </h3>
          ),
          h4: ({ children }) => (
            <h4 className="mt-4 mb-1 text-base font-medium text-ink first:mt-0">
              {children}
            </h4>
          ),
          p: ({ children }) => <p className="mt-3 first:mt-0">{children}</p>,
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
