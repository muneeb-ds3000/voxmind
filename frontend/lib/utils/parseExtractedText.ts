/**
 * Split a document's body text from its embedded-image descriptions (§8.7).
 *
 * The backend folds image descriptions into the single `extracted_text` column
 * as `[Embedded image N: …]` blocks. Separating them for display is a frontend
 * presentation decision — the two things read completely differently and belong
 * in their own labelled sections.
 *
 * ⚠ This parser is a stopgap. §12.5 records the proper fix: a structured
 * `embedded_images: [{index, description}]` field on GET /api/files/{id}, which
 * would let this file be deleted. Until that exists, string parsing is the
 * contract, so it is written to FAIL OPEN — a bug here must never hide the
 * user's document.
 *
 * Deliberately not one greedy regex: descriptions routinely contain `]`, and a
 * lazy/greedy match either truncates them or swallows the next block.
 */

export interface ParsedImage {
  /** The N from the marker — matches the backend's numbering, 1-based. */
  index: number;
  description: string;
}

export interface ParsedContent {
  body: string;
  images: ParsedImage[];
  /** False when nothing parsed — callers fall back to showing raw text. */
  parseOk: boolean;
}

/** Global so `exec` walks the string; `lastIndex` is reset on every call. */
const MARKER = /\[Embedded image\s+(\d+)\s*:\s*/g;

export function parseExtractedText(text: string | null): ParsedContent {
  if (!text) return { body: '', images: [], parseOk: false };

  try {
    MARKER.lastIndex = 0;

    // 1. Locate every marker first. Positions are needed before slicing,
    //    because each block runs to the START of the next one.
    const markers: { start: number; contentStart: number; index: number }[] = [];
    let match: RegExpExecArray | null;
    while ((match = MARKER.exec(text)) !== null) {
      markers.push({
        start: match.index,
        contentStart: match.index + match[0].length,
        index: Number.parseInt(match[1], 10),
      });
    }

    if (markers.length === 0) {
      return { body: text.trim(), images: [], parseOk: false };
    }

    // 2. Each block ends where the next begins (or at end of string).
    const images: ParsedImage[] = markers.map((marker, i) => {
      const end = i + 1 < markers.length ? markers[i + 1].start : text.length;
      return {
        index: marker.index,
        description: stripTrailingBracket(text.slice(marker.contentStart, end)),
      };
    });

    // 3. Body = everything before the first marker, plus any text that follows
    //    the final block. Markers are appended at the end, so the tail is
    //    normally empty — but keeping it means stray content is never dropped.
    const body = text.slice(0, markers[0].start).trim();

    return { body, images, parseOk: images.length > 0 };
  } catch {
    // A presentation bug must never cost the user their document.
    return { body: text.trim(), images: [], parseOk: false };
  }
}

/**
 * Remove ONE trailing `]` (the marker's closer) plus surrounding whitespace.
 * Only one: a description that legitimately ends in `]` would otherwise lose a
 * character it needs.
 */
function stripTrailingBracket(block: string): string {
  const trimmed = block.trim();
  return trimmed.endsWith(']') ? trimmed.slice(0, -1).trim() : trimmed;
}

/**
 * Does the parsed set account for every image the backend counted?
 *
 * A mismatch is NORMAL, not exceptional: empty descriptions are silently
 * dropped from the appendix backend-side, so 5 images can legitimately produce
 * 4 markers. The Result page says "Showing N of M images" rather than pretending
 * the difference isn't there.
 */
export function imageCountMismatch(
  parsed: ParsedContent,
  embeddedImageCount: number,
): boolean {
  return parsed.parseOk && parsed.images.length !== embeddedImageCount;
}

/**
 * Pull out a "text in this image" line if the description mentions one.
 *
 * The most useful part of a description for an accessibility user is any text
 * the model read out of the picture, so it gets its own labelled line rather
 * than being buried mid-paragraph. Returns null when there's nothing to split.
 */
export function splitImageText(description: string): {
  prose: string;
  imageText: string | null;
} {
  const patterns = [
    /(?:visible\s+)?text(?:\s+in\s+the\s+image)?\s*(?:reads|says|:)\s*["“]([^"”]+)["”]/i,
    /the\s+(?:visible\s+)?text\s+(?:reads|says)\s*:?\s*(.+)$/i,
  ];

  for (const pattern of patterns) {
    const match = description.match(pattern);
    if (match?.[1]) {
      return {
        prose: description.replace(match[0], '').trim(),
        imageText: match[1].trim(),
      };
    }
  }
  return { prose: description, imageText: null };
}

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
      return line
        .split(/(`[^`]*`)/g)
        .map((segment, idx) =>
          idx % 2 === 1 ? segment : segment.replace(/<(?=[A-Za-z!/])/g, '\\<'),
        )
        .join('');
    })
    .join('\n');
}

export interface ImagePlacementAnchor {
  index: number;
  url?: string;
  name?: string;
  page?: number | null;
  y_ratio?: number | null;
  before_text?: string | null;
  after_text?: string | null;
  placement?: string | null;
  page_count?: number | null;
}

function compactAlnum(text: string): string {
  return text.replace(/\u00ad/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function findBestAnchorBlock(
  blockKeys: string[],
  needle: string,
  mode: 'tail' | 'head',
  expectedRatio: number | null,
  minBlockIdx: number,
): number | null {
  const key = compactAlnum(needle);
  if (key.length < 6 || blockKeys.length === 0) return null;

  const probes: string[] = [];
  for (const length of [64, 32, 18]) {
    if (key.length >= Math.min(length, 6)) {
      const probe = mode === 'tail' ? key.slice(-length) : key.slice(0, length);
      if (probe.length >= 6 && !probes.includes(probe)) {
        probes.push(probe);
      }
    }
  }

  let candidates: number[] = [];
  for (const probe of probes) {
    candidates = [];
    for (let bi = 0; bi < blockKeys.length; bi++) {
      if (blockKeys[bi]!.includes(probe)) candidates.push(bi);
    }
    if (candidates.length > 0) break;
  }

  if (candidates.length === 0) {
    for (let bi = 0; bi < blockKeys.length; bi++) {
      const bk = blockKeys[bi]!;
      if (bk.length < 8) continue;
      if (mode === 'tail' ? key.endsWith(bk) : key.startsWith(bk)) {
        candidates.push(bi);
      }
    }
  }

  if (candidates.length === 0) return null;

  const total = Math.max(1, blockKeys.length - 1);
  if (expectedRatio !== null) {
    let bestBi = candidates[0]!;
    let bestScore = Infinity;
    for (const bi of candidates) {
      const score =
        Math.abs(bi / total - expectedRatio) - (bi >= minBlockIdx ? 0.02 : 0);
      if (score < bestScore) {
        bestScore = score;
        bestBi = bi;
      }
    }
    return bestBi;
  }

  const afterCursor = candidates.find((bi) => bi >= minBlockIdx);
  return afterCursor !== undefined ? afterCursor : candidates[0]!;
}

/**
 * Place analyzed embedded images inline where they belong in the document body.
 * Prefers source position anchors (page, vertical coordinate, before/after text)
 * when available, falling back to structural heuristics for legacy uploads.
 */
export function computeInlineImagePlacements(
  source: string,
  images?: ParsedImage[],
  anchors?: ImagePlacementAnchor[] | Map<number, ImagePlacementAnchor>,
  pageCount?: number | null,
): Map<number, ParsedImage[]> {
  const placements = new Map<number, ParsedImage[]>();
  if (!source || !images || images.length === 0) return placements;

  const rawLines = source.split('\n');
  interface CandidateBlock {
    startLine: number;
    endLine: number;
    text: string;
    isHeading: boolean;
    isList: boolean;
  }

  const blocks: CandidateBlock[] = [];
  let inFence = false;
  let i = 0;

  while (i < rawLines.length) {
    const line = rawLines[i] ?? '';
    const trimmed = line.trim();

    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      i += 1;
      continue;
    }
    if (inFence || !trimmed) {
      i += 1;
      continue;
    }
    // Skip markdown table rows
    if (/^\|/.test(trimmed)) {
      i += 1;
      continue;
    }

    if (/^#{1,6}\s+/.test(trimmed)) {
      blocks.push({
        startLine: i + 1,
        endLine: i + 1,
        text: trimmed,
        isHeading: true,
        isList: false,
      });
      i += 1;
      continue;
    }

    const isListItem = /^(?:[-*+]\s|\d+\.\s)/.test(trimmed);
    const startLine = i + 1;
    const textParts: string[] = [trimmed];

    while (i + 1 < rawLines.length) {
      const nextTrimmed = (rawLines[i + 1] ?? '').trim();
      if (
        !nextTrimmed ||
        /^(?:```|~~~)/.test(nextTrimmed) ||
        /^#{1,6}\s+/.test(nextTrimmed) ||
        /^\|/.test(nextTrimmed)
      ) {
        break;
      }
      const nextIsListItem = /^(?:[-*+]\s|\d+\.\s)/.test(nextTrimmed);
      if (isListItem !== nextIsListItem) {
        break;
      }
      textParts.push(nextTrimmed);
      i += 1;
    }

    const endLine = i + 1;
    blocks.push({
      startLine,
      endLine,
      text: textParts.join(' '),
      isHeading: false,
      isList: isListItem,
    });
    i += 1;
  }

  if (blocks.length === 0) return placements;

  const anchorMap =
    anchors instanceof Map
      ? anchors
      : new Map((anchors ?? []).map((a) => [a.index, a]));
  const blockKeys = blocks.map((b) => compactAlnum(b.text));
  const unanchored: ParsedImage[] = [];
  let minBlockIdx = 0;

  for (const img of images) {
    const anchor = anchorMap.get(img.index);
    const hasAnchor = Boolean(
      anchor &&
        (anchor.placement ||
          anchor.before_text ||
          anchor.after_text ||
          (anchor.page !== null && anchor.page !== undefined)),
    );
    if (!hasAnchor || !anchor) {
      unanchored.push(img);
      continue;
    }

    const page = anchor.page ?? null;
    const yRatio = anchor.y_ratio ?? null;
    const effPages = anchor.page_count ?? pageCount ?? null;
    let expectedRatio: number | null = null;
    if (page !== null && page >= 1 && effPages !== null && effPages > 0) {
      const yr = yRatio !== null ? yRatio : 0.5;
      expectedRatio = Math.max(0, Math.min(1, (page - 1 + yr) / effPages));
    }

    const beforeText = (anchor.before_text ?? '').trim();
    const afterText = (anchor.after_text ?? '').trim();
    const placement = anchor.placement;

    if (
      placement === 'before_start' ||
      (!beforeText && page === 1 && (yRatio ?? 0) < 0.2)
    ) {
      const existing = placements.get(0) ?? [];
      existing.push(img);
      placements.set(0, existing);
      continue;
    }

    const bi = beforeText
      ? findBestAnchorBlock(
          blockKeys,
          beforeText,
          'tail',
          expectedRatio,
          minBlockIdx,
        )
      : null;
    if (bi !== null) {
      minBlockIdx = Math.max(minBlockIdx, bi);
      const endLine = blocks[bi]!.endLine;
      const existing = placements.get(endLine) ?? [];
      existing.push(img);
      placements.set(endLine, existing);
      continue;
    }

    const ai = afterText
      ? findBestAnchorBlock(
          blockKeys,
          afterText,
          'head',
          expectedRatio,
          minBlockIdx,
        )
      : null;
    if (ai !== null) {
      minBlockIdx = Math.max(minBlockIdx, ai);
      const endLine = ai === 0 ? 0 : blocks[ai - 1]!.endLine;
      const existing = placements.get(endLine) ?? [];
      existing.push(img);
      placements.set(endLine, existing);
      continue;
    }

    if (expectedRatio !== null) {
      let endLine: number;
      if (page === 1 && (yRatio ?? 0) < 0.15 && expectedRatio <= 0.01) {
        endLine = 0;
      } else {
        const posIdx = Math.round(expectedRatio * (blocks.length - 1));
        endLine = blocks[posIdx]!.endLine;
      }
      const existing = placements.get(endLine) ?? [];
      existing.push(img);
      placements.set(endLine, existing);
      continue;
    }

    unanchored.push(img);
  }

  if (unanchored.length === 0) return placements;

  const scored: { endLine: number; score: number }[] = [];
  for (let idx = 0; idx < blocks.length; idx++) {
    const b = blocks[idx]!;
    if (b.isHeading) continue;

    const prev = idx > 0 ? blocks[idx - 1] : undefined;
    const prevIsStructureHeading =
      prev?.isHeading &&
      /\b(?:structure|architecture|diagram|figure|overview|workflow|visual|report|attack|breach|malware|policy|outline)\b/i.test(
        prev.text,
      );

    let score = 1;
    const lower = b.text.toLowerCase();
    if (
      /\b(?:diagram|figure|illustration|flowchart|shown\s+below|image\s+below|pictured\s+below)\b/i.test(
        lower,
      )
    ) {
      score = 3;
    } else if (
      prevIsStructureHeading ||
      (/\b(?:structure|components|architecture|consists\s+of|illustrated|following\s+example|report|attacks?|malware|statistics)\b/i.test(
        lower,
      ) &&
        (b.text.endsWith(':') || b.text.startsWith('**') || b.text.startsWith('http')))
    ) {
      score = 2;
    }
    scored.push({ endLine: b.endLine, score });
  }

  // If there are no non-heading blocks, allow headings to be candidates
  if (scored.length === 0) {
    for (const b of blocks) {
      scored.push({ endLine: b.endLine, score: 1 });
    }
  }

  if (scored.length === 0) return placements;

  const chosenLines: number[] = [];
  const tryPick = (endLine: number) => {
    if (chosenLines.length >= unanchored.length) return;
    if (chosenLines.some((l) => Math.abs(l - endLine) < 2)) return;
    chosenLines.push(endLine);
  };

  for (const item of scored.filter((s) => s.score === 3)) {
    tryPick(item.endLine);
  }
  for (const item of scored.filter((s) => s.score === 2)) {
    tryPick(item.endLine);
  }

  // Distribute any remaining images across candidate blocks (works for ANY number of images)
  if (chosenLines.length < unanchored.length) {
    const remaining = scored.filter((s) => !chosenLines.includes(s.endLine));
    const needed = unanchored.length - chosenLines.length;
    for (let k = 0; k < needed && remaining.length > 0; k++) {
      const pickIdx = Math.min(
        remaining.length - 1,
        Math.floor(((k + 1) * remaining.length) / (needed + 1)),
      );
      const candidate = remaining[pickIdx];
      if (candidate && !chosenLines.includes(candidate.endLine)) {
        chosenLines.push(candidate.endLine);
      }
    }
  }

  // If we still need lines (e.g. more images than candidate blocks), allow cycling
  let cycle = 0;
  while (chosenLines.length < unanchored.length && scored.length > 0) {
    const cand = scored[cycle % scored.length];
    if (cand) chosenLines.push(cand.endLine);
    cycle++;
  }

  chosenLines.sort((a, b) => a - b);

  chosenLines.forEach((endLine, idx) => {
    const img = unanchored[idx];
    if (!img) return;
    const existing = placements.get(endLine) ?? [];
    existing.push(img);
    placements.set(endLine, existing);
  });

  return placements;
}

/**
 * Recombine an edited body with its `[Embedded image N: ...]` visual analysis
 * blocks so full-text saves preserve diagram descriptions cleanly.
 */
export function formatExtractedTextWithImages(
  body: string,
  images: ParsedImage[],
): string {
  const cleanBody = body.trim();
  if (!images || images.length === 0) return cleanBody;
  const appendix = images
    .map((img) => `[Embedded image ${img.index}: ${img.description.trim()}]`)
    .join('\n\n');
  return cleanBody ? `${cleanBody}\n\n${appendix}` : appendix;
}
