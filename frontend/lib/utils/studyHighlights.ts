export type NoteColorKey = 'sunny' | 'blue' | 'mint' | 'coral';

export interface HighlightableNote {
  id: string;
  mode: string;
  quote: string;
  note: string;
  color: NoteColorKey;
  block_line: number | null;
  created_at: string;
}

export interface BookmarkLike {
  id: string;
  time: number;
  label: string;
  createdAt: string;
}

export interface ExportBookmarkItem {
  mode: string;
  time_label: string;
  label: string;
}

export interface HighlightSpan<T extends HighlightableNote = HighlightableNote> {
  start: number;
  end: number;
  highlight: T;
}

export interface HighlightSegment<T extends HighlightableNote = HighlightableNote> {
  text: string;
  highlight: T | null;
}

export const NOTE_COLOR_META: Record<
  NoteColorKey,
  {
    label: string;
    dotClass: string;
    markClass: string;
    badgeClass: string;
    borderClass: string;
  }
> = {
  sunny: {
    label: 'Key Idea',
    dotClass: 'study-hl-dot-sunny',
    markClass: 'study-hl study-hl-sunny',
    badgeClass: 'bg-sunny-wash text-amber-ink border-sunny/45',
    borderClass: 'border-l-sunny',
  },
  blue: {
    label: 'Concept',
    dotClass: 'study-hl-dot-blue',
    markClass: 'study-hl study-hl-blue',
    badgeClass: 'bg-blue-wash text-blue-ink border-blue/40',
    borderClass: 'border-l-blue',
  },
  mint: {
    label: 'Example',
    dotClass: 'study-hl-dot-mint',
    markClass: 'study-hl study-hl-mint',
    badgeClass: 'bg-mint-wash text-mint-ink border-mint/40',
    borderClass: 'border-l-mint',
  },
  coral: {
    label: 'Review',
    dotClass: 'study-hl-dot-coral',
    markClass: 'study-hl study-hl-coral',
    badgeClass: 'bg-coral-wash text-coral-ink border-coral/40',
    borderClass: 'border-l-coral',
  },
};

export const NOTE_COLORS: NoteColorKey[] = ['sunny', 'blue', 'mint', 'coral'];

const MODE_LABELS: Record<string, string> = {
  full_text: 'Full Text',
  summarize: 'Summary',
  explain: 'Explanation',
};

/** Returns true when a record carries a user-authored study note (not just a quick highlight). */
export function isSavedStudyNote(entry: Pick<HighlightableNote, 'note'>): boolean {
  return entry.note.trim().length > 0;
}

/** Collapse line breaks and runs of whitespace so PDF wraps match browser selections. */
export function normalizeHighlightText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildWhitespaceRegex(phrase: string): RegExp | null {
  const tokens = normalizeHighlightText(phrase).split(' ').filter(Boolean);
  if (tokens.length === 0) return null;
  return new RegExp(tokens.map(escapeRegExp).join('\\s+'), 'g');
}

function findPatternMatches(text: string, pattern: string): Array<{ start: number; end: number }> {
  const regex = buildWhitespaceRegex(pattern);
  if (!regex) return [];
  const matches: Array<{ start: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    if (!m[0]) break;
    matches.push({ start: m.index, end: m.index + m[0].length });
  }
  return matches;
}

/**
 * Find non-overlapping highlight spans inside `text`.
 * Longest normalized quote wins, breaking ties in favor of newer entries
 * (later index in `highlights`) so re-highlighting a phrase updates its color.
 */
export function findHighlightSpans<T extends HighlightableNote>(
  text: string,
  highlights: T[],
  options?: { allowLineParts?: boolean },
): HighlightSpan<T>[] {
  if (!text || highlights.length === 0) {
    return [];
  }

  const candidates = highlights
    .map((highlight, index) => ({
      highlight,
      index,
      normLen: normalizeHighlightText(highlight.quote).length,
    }))
    .filter((item) => item.normLen >= 2)
    .sort((a, b) => b.normLen - a.normLen || b.index - a.index);

  if (candidates.length === 0) {
    return [];
  }

  const occupied: HighlightSpan<T>[] = [];
  const tryClaim = (start: number, end: number, highlight: T): boolean => {
    const overlaps = occupied.some((o) => !(end <= o.start || start >= o.end));
    if (overlaps) return false;
    occupied.push({ start, end, highlight });
    return true;
  };

  for (const { highlight } of candidates) {
    const rawQuote = highlight.quote.trim();
    const wholeMatches = findPatternMatches(text, rawQuote);
    let matchedAny = false;
    for (const m of wholeMatches) {
      if (tryClaim(m.start, m.end, highlight)) {
        matchedAny = true;
      }
    }

    if (!matchedAny && options?.allowLineParts && rawQuote.includes('\n')) {
      const parts = rawQuote
        .split('\n')
        .map((p) => p.trim())
        .filter((p) => normalizeHighlightText(p).length >= 2)
        .sort((a, b) => b.length - a.length);

      for (const part of parts) {
        const partMatches = findPatternMatches(text, part);
        for (const m of partMatches) {
          tryClaim(m.start, m.end, highlight);
        }
      }
    }
  }

  occupied.sort((a, b) => a.start - b.start);
  return occupied;
}

/**
 * Split a plain text run into non-overlapping segments matched against saved
 * highlights. Longest quotes win when two highlights share an anchor index.
 */
export function splitTextByHighlights<T extends HighlightableNote>(
  text: string,
  highlights: T[],
): HighlightSegment<T>[] {
  if (!text) return [];
  const occupied = findHighlightSpans(text, highlights);
  if (occupied.length === 0) {
    return [{ text, highlight: null }];
  }

  const segments: HighlightSegment<T>[] = [];
  let cursor = 0;
  for (const span of occupied) {
    if (span.start > cursor) {
      segments.push({ text: text.slice(cursor, span.start), highlight: null });
    }
    segments.push({ text: text.slice(span.start, span.end), highlight: span.highlight });
    cursor = span.end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), highlight: null });
  }
  return segments;
}

function stripInlineMarkdownForAnchor(text: string): string {
  return normalizeHighlightText(
    text
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '')
      .replace(/^\s*>\s?/gm, '')
      .replace(/[*_`~]/g, ''),
  );
}

/**
 * Identify which highlights still match source text near their recorded `block_line`
 * so repeated phrases in other paragraphs aren't all highlighted simultaneously.
 */
export function computeAnchoredHighlightIds(
  source: string,
  highlights: HighlightableNote[],
): Set<string> {
  const anchored = new Set<string>();
  if (!source || highlights.length === 0) return anchored;

  const lines = source.split('\n');
  for (const hl of highlights) {
    if (hl.block_line === null || hl.block_line === undefined || hl.block_line < 1) {
      continue;
    }
    const firstPart = hl.quote
      .split('\n')
      .map((p) => normalizeHighlightText(p))
      .find((p) => p.length >= 2);
    if (!firstPart) continue;

    const startIdx = Math.max(0, hl.block_line - 1);
    const endIdx = Math.min(lines.length, startIdx + 30);
    const windowText = stripInlineMarkdownForAnchor(lines.slice(startIdx, endIdx).join(' '));
    if (windowText.includes(firstPart)) {
      anchored.add(hl.id);
    }
  }
  return anchored;
}

/**
 * Resolve each highlight's effective 1-based anchor line in ``source``.
 *
 * Checks near the recorded ``block_line`` first, and when edits shift text beyond
 * the local window, re-anchors to the single nearest matching line instead of
 * letting a repeated phrase pollute every paragraph across the document.
 */
export function resolveAnchoredHighlightLines(
  source: string,
  highlights: HighlightableNote[],
): Map<string, number> {
  const anchored = new Map<string, number>();
  if (!source || highlights.length === 0) return anchored;

  const lines = source.split('\n');
  const normalizedLines = lines.map((l) => stripInlineMarkdownForAnchor(l));

  for (const hl of highlights) {
    if (hl.block_line === null || hl.block_line === undefined || hl.block_line < 1) {
      continue;
    }
    const firstPart = hl.quote
      .split('\n')
      .map((p) => normalizeHighlightText(p))
      .find((p) => p.length >= 2);
    if (!firstPart) continue;

    const startIdx = Math.max(0, hl.block_line - 1);
    const endIdx = Math.min(lines.length, startIdx + 30);
    const windowText = stripInlineMarkdownForAnchor(lines.slice(startIdx, endIdx).join(' '));
    if (windowText.includes(firstPart)) {
      anchored.set(hl.id, hl.block_line);
      continue;
    }

    // Fallback: locate the single nearest matching line so insertions >30 lines
    // earlier never de-anchor a repeated phrase across the whole document.
    let bestLine: number | null = null;
    let bestDist = Infinity;
    for (let i = 0; i < normalizedLines.length; i += 1) {
      if (normalizedLines[i]?.includes(firstPart)) {
        const lineNum = i + 1;
        const dist = Math.abs(lineNum - hl.block_line);
        if (dist < bestDist) {
          bestDist = dist;
          bestLine = lineNum;
        }
      }
    }
    if (bestLine !== null) {
      anchored.set(hl.id, bestLine);
    }
  }
  return anchored;
}

/** Narrow block-level highlights when line anchoring succeeded, falling back globally otherwise. */
export function selectHighlightsForBlock<T extends HighlightableNote>(
  highlights: T[],
  anchoredIds: Set<string> | Map<string, number>,
  startLine: number,
  endLine: number,
): T[] {
  return highlights.filter((hl) => {
    const resolvedLine =
      anchoredIds instanceof Map
        ? anchoredIds.get(hl.id)
        : anchoredIds.has(hl.id)
          ? hl.block_line
          : undefined;
    if (resolvedLine === null || resolvedLine === undefined) {
      return true;
    }
    if (hl.quote.includes('\n')) {
      const lineCount = hl.quote.split('\n').filter((l) => l.trim().length > 0).length;
      const spanLimit = resolvedLine + Math.max(12, lineCount * 6);
      return startLine >= resolvedLine && startLine <= spanLimit;
    }
    return startLine <= resolvedLine && resolvedLine <= endLine;
  });
}

export function formatBookmarkSeconds(seconds: number): string {
  const sec = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

/** Collect all audio bookmarks across output modes for one file, ordered by mode then timestamp. */
export function collectFileBookmarks(
  fileId: number,
  bookmarksByTrack: Record<string, BookmarkLike[]>,
): Array<BookmarkLike & { mode: 'full_text' | 'summarize' | 'explain'; timeLabel: string }> {
  const modes: Array<'full_text' | 'summarize' | 'explain'> = [
    'full_text',
    'summarize',
    'explain',
  ];
  const out: Array<BookmarkLike & { mode: 'full_text' | 'summarize' | 'explain'; timeLabel: string }> =
    [];
  for (const mode of modes) {
    const items = bookmarksByTrack[`${fileId}:${mode}`] ?? [];
    for (const item of [...items].sort((a, b) => a.time - b.time)) {
      out.push({
        ...item,
        mode,
        timeLabel: formatBookmarkSeconds(item.time),
      });
    }
  }
  return out;
}

export function toBookmarkExportItems(
  fileId: number,
  bookmarksByTrack: Record<string, BookmarkLike[]>,
): ExportBookmarkItem[] {
  return collectFileBookmarks(fileId, bookmarksByTrack).map((bm) => ({
    mode: bm.mode,
    time_label: bm.timeLabel,
    label: bm.label,
  }));
}

export function compileStudyNotesMarkdown(
  filename: string,
  notes: HighlightableNote[],
  bookmarks: ExportBookmarkItem[],
): string {
  const lines: string[] = [`# ${filename} — Study Notes`, ''];

  for (const modeKey of ['full_text', 'summarize', 'explain']) {
    const modeNotes = notes.filter((n) => n.mode === modeKey);
    if (modeNotes.length === 0) continue;
    lines.push(`## ${MODE_LABELS[modeKey] ?? modeKey}`, '');
    for (const entry of modeNotes) {
      const meta = NOTE_COLOR_META[entry.color] ?? NOTE_COLOR_META.sunny;
      lines.push(`### ${meta.label}`);
      if (entry.quote) {
        for (const qLine of entry.quote.split('\n')) {
          lines.push(`> ${qLine}`);
        }
        lines.push('');
      }
      if (entry.note) {
        lines.push(`**Study Note:** ${entry.note}`, '');
      }
    }
  }

  if (bookmarks.length > 0) {
    lines.push('## Audio Bookmarks', '');
    for (const bm of bookmarks) {
      lines.push(`- **${bm.time_label}** (${MODE_LABELS[bm.mode] ?? bm.mode}) — ${bm.label}`);
    }
    lines.push('');
  }

  return lines.join('\n').trim() + '\n';
}
