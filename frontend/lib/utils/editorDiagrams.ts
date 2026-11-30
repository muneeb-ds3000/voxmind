import { markdownToHtml } from './markdownHtml';
import { computeInlineImagePlacements, type ParsedImage } from './parseExtractedText';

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
): string {
  return (
    `<div data-voxmind-diagram="${img.index}" ` +
    `data-description="${escapeHtmlAttr(img.description)}" ` +
    `data-original-description="${escapeHtmlAttr(originalDescription)}" ` +
    `data-file-id="${fileId ?? ''}"></div>`
  );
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
): string {
  if (!images || images.length === 0) {
    return markdownToHtml(markdownBody);
  }

  const placements = computeInlineImagePlacements(markdownBody, images);
  if (placements.size === 0) {
    const baseHtml = markdownToHtml(markdownBody);
    const tail = images
      .map((img) => {
        const orig =
          originalImages?.find((o) => o.index === img.index)?.description ??
          img.description;
        return buildDiagramPlaceholder(img, orig, fileId);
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
      htmlParts.push(markdownToHtml(chunk));
    }
    const imgsHere = placements.get(endLine) ?? [];
    for (const img of imgsHere) {
      placedIndices.add(img.index);
      const orig =
        originalImages?.find((o) => o.index === img.index)?.description ??
        img.description;
      htmlParts.push(buildDiagramPlaceholder(img, orig, fileId));
    }
    cursor = clampedEnd;
  }

  if (cursor < lines.length) {
    const tailChunk = lines.slice(cursor).join('\n');
    if (tailChunk.trim()) {
      htmlParts.push(markdownToHtml(tailChunk));
    }
  }

  // Defensive fallback for any image not assigned to a line
  for (const img of images) {
    if (!placedIndices.has(img.index)) {
      const orig =
        originalImages?.find((o) => o.index === img.index)?.description ??
        img.description;
      htmlParts.push(buildDiagramPlaceholder(img, orig, fileId));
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
