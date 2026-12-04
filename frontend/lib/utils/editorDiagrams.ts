import { markdownToHtml } from './markdownHtml';
import {
  computeInlineImagePlacements,
  type ImagePlacementAnchor,
  type ParsedImage,
} from './parseExtractedText';

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildDiagramPlaceholder(
  img: ParsedImage,
  originalDescription: string,
  fileId?: number,
  imageName?: string,
): string {
  return (
    `<div data-voxmind-diagram="${img.index}" ` +
    `data-description="${escapeHtmlAttr(img.description)}" ` +
    `data-original-description="${escapeHtmlAttr(originalDescription)}" ` +
    `data-image-name="${escapeHtmlAttr(imageName ?? '')}" ` +
    `data-file-id="${fileId ?? ''}"></div>`
  );
}

/**
 * Collapse PDF soft line wraps inside prose HTML blocks (`<p>`, `<li>`, headings,
 * blockquotes, table cells) into single spaces so TipTap/ProseMirror
 * (`white-space: pre-wrap`) reflows paragraphs edge-to-edge cleanly instead of
 * wrapping at narrow source column widths.
 *
 * Preserves `<pre>...</pre>` code fences, HTML tags/attributes, inter-block
 * whitespace nodes, `<br>` tags, and explicit colon breaks (`"Label:\n..."`).
 */
export function reflowSoftLineWrapsInHtml(html: string): string {
  if (!html || !html.includes('\n')) return html;

  const parts = html.split(/(<pre\b[^>]*>[\s\S]*?<\/pre>)/gi);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      const tokens = part.split(/(<[^>]+>)/g);
      return tokens
        .map((tok, tIdx) => {
          if (tIdx % 2 === 1 || !tok.includes('\n')) return tok;
          if (/^\s+$/.test(tok)) return tok;
          const nextTok = tokens[tIdx + 1] ?? '';
          const nextIsClosingBlock = /^<\/(?:p|li|h[1-6]|blockquote|td|th|div)\b/i.test(nextTok);
          return tok.replace(/[ \t]*\r?\n[ \t]*/g, (match, offset: number, full: string) => {
            const before = full.slice(0, offset);
            if (before.trimEnd().endsWith(':')) {
              return match;
            }
            if (nextIsClosingBlock && offset + match.length === full.length) {
              return '';
            }
            return ' ';
          });
        })
        .join('');
    })
    .join('');
}

/**
 * Convert Markdown into editor HTML while weaving any analyzed diagrams
 * inline right after their matching contextual blocks — matching Reading Mode.
 */
export function buildEditorHtmlWithDiagrams(
  markdownBody: string,
  images?: ParsedImage[],
  fileId?: number,
  originalImages?: ParsedImage[],
  imageAnchors?: ImagePlacementAnchor[],
  pageCount?: number | null,
): string {
  const imageNameFor = (index: number) =>
    imageAnchors?.find((a) => a.index === index)?.name;

  if (!images || images.length === 0) {
    return reflowSoftLineWrapsInHtml(markdownToHtml(markdownBody));
  }

  const placements = computeInlineImagePlacements(
    markdownBody,
    images,
    imageAnchors,
    pageCount,
  );
  if (placements.size === 0) {
    const baseHtml = reflowSoftLineWrapsInHtml(markdownToHtml(markdownBody));
    const tail = images
      .map((img) => {
        const orig =
          originalImages?.find((o) => o.index === img.index)?.description ??
          img.description;
        return buildDiagramPlaceholder(img, orig, fileId, imageNameFor(img.index));
      })
      .join('\n');
    return baseHtml ? `${baseHtml}\n${tail}` : tail;
  }

  const lines = markdownBody.split('\n');
  const targetLines = Array.from(placements.keys()).sort((a, b) => a - b);
  const placedIndices = new Set<number>();
  const htmlParts: string[] = [];

  let cursor = 0; // 0-based line index
  for (const endLine of targetLines) {
    const clampedEnd = Math.min(lines.length, Math.max(cursor, endLine));
    const chunk = lines.slice(cursor, clampedEnd).join('\n');
    if (chunk.trim()) {
      htmlParts.push(reflowSoftLineWrapsInHtml(markdownToHtml(chunk)));
    }
    const imgsHere = placements.get(endLine) ?? [];
    for (const img of imgsHere) {
      placedIndices.add(img.index);
      const orig =
        originalImages?.find((o) => o.index === img.index)?.description ??
        img.description;
      htmlParts.push(
        buildDiagramPlaceholder(img, orig, fileId, imageNameFor(img.index)),
      );
    }
    cursor = clampedEnd;
  }

  if (cursor < lines.length) {
    const tailChunk = lines.slice(cursor).join('\n');
    if (tailChunk.trim()) {
      htmlParts.push(reflowSoftLineWrapsInHtml(markdownToHtml(tailChunk)));
    }
  }

  // Defensive fallback for any image not assigned to a line
  for (const img of images) {
    if (!placedIndices.has(img.index)) {
      const orig =
        originalImages?.find((o) => o.index === img.index)?.description ??
        img.description;
      htmlParts.push(
        buildDiagramPlaceholder(img, orig, fileId, imageNameFor(img.index)),
      );
    }
  }

  return htmlParts.join('\n');
}

/**
 * Strip inline diagram node-view placeholders from ProseMirror HTML before
 * converting back to Markdown so saves never leak diagram attributes into body text.
 */
export function stripDiagramPlaceholders(html: string): string {
  return html.replace(/<div\b[^>]*\bdata-voxmind-diagram\b[^>]*>\s*<\/div>/gi, '');
}
