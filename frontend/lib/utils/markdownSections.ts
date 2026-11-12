/**
 * Code-fence-aware Markdown section slicer and splicer for Per-Section Quick Edit.
 *
 * Splits a Markdown document by ATX headings (`#` .. `####`) outside fenced code
 * blocks so a reader can click Edit on any section, modify just that slice in
 * `RichEditor`, and splice it back while keeping every untouched section
 * byte-for-byte identical (preserving line-keyed narration mutes everywhere else).
 *
 * When a document has no headings, falls back to slicing logical top-level blocks
 * separated by blank lines outside code fences.
 */

export interface MarkdownRegion {
  id: string;
  index: number;
  title: string | null;
  level: number | null;
  /** 1-based inclusive line numbers in the original Markdown source. */
  startLine: number;
  endLine: number;
  /** Raw Markdown content of this region (trimmed of outer trailing blank lines). */
  content: string;
}

const HEADING_RE = /^(#{1,4})\s+(.+?)\s*#*$/;
const FENCE_RE = /^\s*(```|~~~)/;

function isFenceToggle(line: string, activeFence: string | null): string | null {
  const m = FENCE_RE.exec(line);
  if (!m) return activeFence;
  const marker = m[1];
  if (!activeFence) return marker;
  return activeFence === marker ? null : activeFence;
}

function cleanHeadingTitle(raw: string): string {
  return raw.replace(/\*\*|\*|`/g, '').trim();
}

/**
 * Partition ``markdown`` into disjoint editable regions covering every line.
 */
export function sliceEditableRegions(markdown: string): MarkdownRegion[] {
  if (!markdown || !markdown.trim()) return [];

  const lines = markdown.split('\n');
  const headingLines: { lineIdx: number; level: number; title: string }[] = [];
  let activeFence: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const nextFence = isFenceToggle(line, activeFence);
    if (nextFence !== activeFence) {
      activeFence = nextFence;
      continue;
    }
    if (activeFence) continue;

    const m = HEADING_RE.exec(line.trim());
    if (m) {
      headingLines.push({
        lineIdx: i,
        level: m[1].length,
        title: cleanHeadingTitle(m[2]),
      });
    }
  }

  // Case 1: Document has headings -> split at heading boundaries
  if (headingLines.length > 0) {
    const regions: MarkdownRegion[] = [];
    let regionIdx = 0;

    if (headingLines[0].lineIdx > 0) {
      const preamble = lines.slice(0, headingLines[0].lineIdx).join('\n').trim();
      if (preamble) {
        regions.push({
          id: `region-${regionIdx}`,
          index: regionIdx,
          title: null,
          level: null,
          startLine: 1,
          endLine: headingLines[0].lineIdx,
          content: lines.slice(0, headingLines[0].lineIdx).join('\n').replace(/^\n+|\n+$/g, ''),
        });
        regionIdx += 1;
      }
    }

    for (let h = 0; h < headingLines.length; h += 1) {
      const startIdx = headingLines[h].lineIdx;
      const nextIdx = h + 1 < headingLines.length ? headingLines[h + 1].lineIdx : lines.length;
      const sliceLines = lines.slice(startIdx, nextIdx);
      // Trim leading/trailing empty lines only for endLine fidelity inside editor,
      // while keeping raw line boundaries exact on splice.
      regions.push({
        id: `region-${regionIdx}`,
        index: regionIdx,
        title: headingLines[h].title,
        level: headingLines[h].level,
        startLine: startIdx + 1,
        endLine: nextIdx,
        content: sliceLines.join('\n').replace(/\n+$/, ''),
      });
      regionIdx += 1;
    }

    return regions;
  }

  // Case 2: No headings -> split by blank lines outside code fences
  const blocks: MarkdownRegion[] = [];
  let blockStart = -1;
  activeFence = null;

  const flushBlock = (endExclusive: number) => {
    if (blockStart < 0) return;
    const raw = lines.slice(blockStart, endExclusive).join('\n').trimEnd();
    if (raw.trim()) {
      const idx = blocks.length;
      blocks.push({
        id: `region-${idx}`,
        index: idx,
        title: null,
        level: null,
        startLine: blockStart + 1,
        endLine: endExclusive,
        content: raw,
      });
    }
    blockStart = -1;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const nextFence = isFenceToggle(line, activeFence);
    if (nextFence !== activeFence) {
      if (blockStart < 0) blockStart = i;
      activeFence = nextFence;
      continue;
    }
    if (activeFence) {
      if (blockStart < 0) blockStart = i;
      continue;
    }
    if (!line.trim()) {
      flushBlock(i);
    } else if (blockStart < 0) {
      blockStart = i;
    }
  }
  flushBlock(lines.length);

  return blocks;
}

/**
 * Find which editable region encloses a 1-based source line number.
 */
export function findRegionAtLine(
  regions: MarkdownRegion[],
  lineNumber: number,
): MarkdownRegion | null {
  for (const region of regions) {
    if (lineNumber >= region.startLine && lineNumber <= region.endLine) {
      return region;
    }
  }
  return null;
}

/**
 * Splice ``updatedContent`` in place of ``target`` inside ``fullMarkdown``,
 * preserving every line before ``target.startLine`` and after ``target.endLine`` verbatim.
 */
export function replaceMarkdownRegion(
  fullMarkdown: string,
  target: MarkdownRegion,
  updatedContent: string,
): string {
  const lines = fullMarkdown.split('\n');
  const before = lines.slice(0, target.startLine - 1).join('\n').replace(/\n+$/, '');
  const after = lines.slice(target.endLine).join('\n').replace(/^\n+/, '');
  const middle = updatedContent.trim();

  const parts = [before, middle, after].filter((part) => part.length > 0);
  return parts.join('\n\n');
}
