export interface DocumentSearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
}

export interface DocumentTextMatch {
  index: number;
  start: number;
  end: number;
  matchedText: string;
}

const WORD_CHAR_RE = /[A-Za-z0-9_]/;
const FENCE_LINE_RE = /^\s*```/;
const IGNORE_SELECTOR =
  'button, input, textarea, select, svg, [aria-hidden="true"], [data-find-ignore="true"]';
const BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, td, th, pre, blockquote, dd, dt';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function passesWholeWord(text: string, start: number, end: number, query: string): boolean {
  const checkStart = WORD_CHAR_RE.test(query[0] ?? '');
  const checkEnd = WORD_CHAR_RE.test(query[query.length - 1] ?? '');
  if (checkStart && start > 0 && WORD_CHAR_RE.test(text[start - 1])) {
    return false;
  }
  if (checkEnd && end < text.length && WORD_CHAR_RE.test(text[end])) {
    return false;
  }
  return true;
}

/**
 * Locate all occurrences of ``query`` in Markdown/text source while skipping
 * fenced-code delimiter lines (```` ```python ````) so language identifiers are
 * never counted or accidentally replaced.
 */
export function findDocumentMatches(
  source: string,
  query: string,
  options: DocumentSearchOptions,
): DocumentTextMatch[] {
  if (!source || !query) return [];

  const flags = options.caseSensitive ? 'g' : 'gi';
  const pattern = new RegExp(escapeRegExp(query), flags);
  const matches: DocumentTextMatch[] = [];

  const parts = source.split(/(\r?\n)/);
  let offset = 0;

  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i] ?? '';
    const lineBreak = parts[i + 1] ?? '';

    if (line && !FENCE_LINE_RE.test(line)) {
      pattern.lastIndex = 0;
      let hit: RegExpExecArray | null;
      while ((hit = pattern.exec(line)) !== null) {
        if (hit[0].length === 0) {
          pattern.lastIndex += 1;
          continue;
        }
        const localStart = hit.index;
        const localEnd = localStart + hit[0].length;
        if (
          options.wholeWord &&
          !passesWholeWord(line, localStart, localEnd, query)
        ) {
          continue;
        }
        matches.push({
          index: matches.length,
          start: offset + localStart,
          end: offset + localEnd,
          matchedText: hit[0],
        });
      }
    }

    offset += line.length + lineBreak.length;
  }

  return matches;
}

/** Replace one match using raw slices so `$&` / `$1` sequences stay literal. */
export function replaceSingleMatch(
  source: string,
  match: DocumentTextMatch,
  replacement: string,
): string {
  return source.slice(0, match.start) + replacement + source.slice(match.end);
}

/** Replace all pre-computed matches in one linear pass. */
export function replaceAllDocumentMatches(
  source: string,
  matches: DocumentTextMatch[],
  replacement: string,
): string {
  if (matches.length === 0) return source;
  const out: string[] = [];
  let cursor = 0;
  for (const match of matches) {
    if (match.start < cursor) continue;
    out.push(source.slice(cursor, match.start), replacement);
    cursor = match.end;
  }
  out.push(source.slice(cursor));
  return out.join('');
}

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

function collectRangesForRun(
  segments: TextSegment[],
  joined: string,
  query: string,
  options: DocumentSearchOptions,
): Range[] {
  if (!joined || segments.length === 0) return [];
  const flags = options.caseSensitive ? 'g' : 'gi';
  const pattern = new RegExp(escapeRegExp(query), flags);
  const ranges: Range[] = [];

  let hit: RegExpExecArray | null;
  while ((hit = pattern.exec(joined)) !== null) {
    if (hit[0].length === 0) {
      pattern.lastIndex += 1;
      continue;
    }
    const start = hit.index;
    const end = start + hit[0].length;
    if (options.wholeWord && !passesWholeWord(joined, start, end, query)) {
      continue;
    }

    const startSeg = segments.find((s) => start >= s.start && start < s.end);
    const endSeg = segments.find((s) => end > s.start && end <= s.end);
    if (!startSeg || !endSeg) continue;

    const range = document.createRange();
    range.setStart(startSeg.node, start - startSeg.start);
    range.setEnd(endSeg.node, end - endSeg.start);
    ranges.push(range);
  }

  return ranges;
}

/**
 * Walk rendered text nodes inside ``root`` (ignoring UI chrome/buttons/diagrams)
 * and build live DOM `Range` objects suitable for `CSS.highlights`.
 */
export function findDomTextRanges(
  root: HTMLElement,
  query: string,
  options: DocumentSearchOptions,
): Range[] {
  if (!query || typeof document === 'undefined') return [];

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const ranges: Range[] = [];
  let currentBlock: Element | null = null;
  let segments: TextSegment[] = [];
  let joined = '';

  const flush = () => {
    if (segments.length > 0 && joined) {
      ranges.push(...collectRangesForRun(segments, joined, query, options));
    }
    segments = [];
    joined = '';
  };

  let current = walker.nextNode();
  while (current !== null) {
    const textNode = current as Text;
    const parentEl = textNode.parentElement;
    const value = textNode.nodeValue ?? '';

    if (parentEl && value.length > 0 && !parentEl.closest(IGNORE_SELECTOR)) {
      const blockEl = parentEl.closest(BLOCK_SELECTOR) ?? parentEl;
      if (currentBlock !== null && blockEl !== currentBlock) {
        flush();
      }
      currentBlock = blockEl;
      const start = joined.length;
      joined += value;
      segments.push({ node: textNode, start, end: joined.length });
    }

    current = walker.nextNode();
  }

  flush();
  return ranges;
}
