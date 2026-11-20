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
    dotClass: 'bg-sunny',
    markClass: 'bg-sunny-wash text-ink border-b-2 border-sunny/80 rounded-[3px] px-0.5',
    badgeClass: 'bg-sunny-wash text-amber-ink border-sunny/45',
    borderClass: 'border-l-sunny',
  },
  blue: {
    label: 'Concept',
    dotClass: 'bg-blue',
    markClass: 'bg-blue-wash text-ink border-b-2 border-blue/70 rounded-[3px] px-0.5',
    badgeClass: 'bg-blue-wash text-blue-ink border-blue/40',
    borderClass: 'border-l-blue',
  },
  mint: {
    label: 'Example',
    dotClass: 'bg-mint',
    markClass: 'bg-mint-wash text-ink border-b-2 border-mint/70 rounded-[3px] px-0.5',
    badgeClass: 'bg-mint-wash text-mint-ink border-mint/40',
    borderClass: 'border-l-mint',
  },
  coral: {
    label: 'Review',
    dotClass: 'bg-coral',
    markClass: 'bg-coral-wash text-ink border-b-2 border-coral/70 rounded-[3px] px-0.5',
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

/**
 * Split a plain text run into non-overlapping segments matched against saved
 * highlights. Longest quotes win when two highlights share an anchor index.
 */
export function splitTextByHighlights<T extends HighlightableNote>(
  text: string,
  highlights: T[],
): HighlightSegment<T>[] {
  if (!text || highlights.length === 0) {
    return text ? [{ text, highlight: null }] : [];
  }

  const candidates = highlights
    .filter((h) => h.quote.trim().length >= 2)
    .sort((a, b) => b.quote.length - a.quote.length);

  if (candidates.length === 0) {
    return [{ text, highlight: null }];
  }

  const occupied: Array<{ start: number; end: number; highlight: T }> = [];

  for (const hl of candidates) {
    const quote = hl.quote.trim();
    let searchFrom = 0;
    while (searchFrom < text.length) {
      const idx = text.indexOf(quote, searchFrom);
      if (idx === -1) break;
      const end = idx + quote.length;
      const overlaps = occupied.some((o) => !(end <= o.start || idx >= o.end));
      if (!overlaps) {
        occupied.push({ start: idx, end, highlight: hl });
      }
      searchFrom = end;
    }
  }

  if (occupied.length === 0) {
    return [{ text, highlight: null }];
  }

  occupied.sort((a, b) => a.start - b.start);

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
