/**
 * Utilities for merging two fenced Markdown code blocks via drag-and-drop.
 */

export interface CodeBlockRange {
  /** 1-based inclusive starting line number in the document body. */
  startLine: number;
  /** 1-based inclusive ending line number in the document body. */
  endLine: number;
}

interface ParsedFence {
  lang: string;
  bodyLines: string[];
}

function parseFenceLines(slice: string[]): ParsedFence | null {
  if (slice.length < 2) return null;
  const openMatch = slice[0]?.trim().match(/^```([A-Za-z0-9_+-]*)\s*$/);
  const closeMatch = slice[slice.length - 1]?.trim() === '```';
  if (!openMatch || !closeMatch) return null;

  const body = slice.slice(1, slice.length - 1);
  while (body.length > 0 && body[0]?.trim() === '') body.shift();
  while (body.length > 0 && body[body.length - 1]?.trim() === '') body.pop();
  return {
    lang: openMatch[1] ?? '',
    bodyLines: body,
  };
}

/**
 * Merge `source` into `target` (`before` prepends, `after` appends) inside `markdown`.
 * Returns the updated Markdown body, or `null` when either range is invalid or identical.
 */
export function mergeCodeBlocksInMarkdown(
  markdown: string,
  source: CodeBlockRange,
  target: CodeBlockRange,
  position: 'before' | 'after',
): string | null {
  if (!markdown) return null;
  if (
    source.startLine < 1 ||
    target.startLine < 1 ||
    source.endLine < source.startLine ||
    target.endLine < target.startLine ||
    (source.startLine === target.startLine && source.endLine === target.endLine)
  ) {
    return null;
  }

  // Overlap check
  if (
    source.startLine <= target.endLine &&
    target.startLine <= source.endLine
  ) {
    return null;
  }

  const lines = markdown.split('\n');
  if (source.endLine > lines.length || target.endLine > lines.length) {
    return null;
  }

  const srcSlice = lines.slice(source.startLine - 1, source.endLine);
  const tgtSlice = lines.slice(target.startLine - 1, target.endLine);
  const srcFence = parseFenceLines(srcSlice);
  const tgtFence = parseFenceLines(tgtSlice);
  if (!srcFence || !tgtFence) return null;

  const mergedLang = tgtFence.lang || srcFence.lang;
  const combinedBody =
    position === 'before'
      ? [...srcFence.bodyLines, '', ...tgtFence.bodyLines]
      : [...tgtFence.bodyLines, '', ...srcFence.bodyLines];
  const mergedFenceLines = [`\`\`\`${mergedLang}`, ...combinedBody, '```'];

  // Apply replacements from bottom-most line range upward so top indices stay exact.
  const ops: Array<{ start: number; end: number; replacement: string[] }> = [
    { start: source.startLine - 1, end: source.endLine, replacement: [] },
    { start: target.startLine - 1, end: target.endLine, replacement: mergedFenceLines },
  ].sort((a, b) => b.start - a.start);

  const next = [...lines];
  for (const op of ops) {
    next.splice(op.start, op.end - op.start, ...op.replacement);
  }

  return next
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
