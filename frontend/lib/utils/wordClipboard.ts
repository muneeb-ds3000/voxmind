import { reflowSoftLineWrapsInHtml } from './editorDiagrams';
import { markdownToHtml } from './markdownHtml';
import { parseExtractedText, splitImageText } from './parseExtractedText';

const WORD_ROOT_STYLE =
  'font-family:Calibri,"Segoe UI",Arial,sans-serif;font-size:11pt;line-height:1.5;color:#1e293b;';

const WORD_TAG_STYLES: Record<string, string> = {
  h1: 'font-size:18pt;font-weight:700;color:#0f172a;margin:14pt 0 6pt 0;',
  h2: 'font-size:15pt;font-weight:700;color:#0f172a;margin:12pt 0 5pt 0;',
  h3: 'font-size:13pt;font-weight:600;color:#0f172a;margin:10pt 0 4pt 0;',
  h4: 'font-size:11.5pt;font-weight:600;color:#0f172a;margin:8pt 0 4pt 0;',
  p: 'margin:0 0 8pt 0;color:#1e293b;',
  ul: 'margin:4pt 0 8pt 18pt;padding:0;',
  ol: 'margin:4pt 0 8pt 18pt;padding:0;',
  li: 'margin:2pt 0;color:#1e293b;',
  strong: 'font-weight:700;color:#0f172a;',
  em: 'font-style:italic;',
  blockquote:
    'margin:6pt 0 8pt 0;padding:4pt 0 4pt 10pt;border-left:3px solid #94a3b8;color:#475569;',
  table: 'border-collapse:collapse;width:100%;margin:8pt 0;font-size:10.5pt;',
  th: 'border:1px solid #cbd5e1;background-color:#f1f5f9;color:#0f172a;font-weight:700;padding:5pt 8pt;text-align:left;',
  td: 'border:1px solid #cbd5e1;color:#1e293b;padding:5pt 8pt;vertical-align:top;',
  pre: 'background-color:#f8fafc;border:1px solid #e2e8f0;padding:8pt 10pt;margin:6pt 0 8pt 0;font-family:Consolas,"Courier New",monospace;font-size:9.5pt;color:#0f172a;white-space:pre-wrap;',
  code: 'font-family:Consolas,"Courier New",monospace;font-size:9.5pt;background-color:#f1f5f9;color:#0f172a;padding:1pt 3pt;',
  hr: 'border:0;border-top:1px solid #cbd5e1;margin:10pt 0;',
};

const WORD_HL_BG: Record<string, string> = {
  sunny: '#fef08a',
  blue: '#bae6fd',
  mint: '#bbf7d0',
  coral: '#fecdd3',
};

function styleHtmlFragmentForWord(fragmentHtml: string): string {
  const reflowed = reflowSoftLineWrapsInHtml(fragmentHtml);
  const styled = reflowed.replace(
    /<(h[1-4]|p|ul|ol|li|strong|em|blockquote|table|th|td|pre|code|hr)(\b[^>]*)?>/gi,
    (_match, tag: string, attrs = '') => {
      const lower = tag.toLowerCase();
      const style = WORD_TAG_STYLES[lower];
      if (!style) return `<${lower}${attrs}>`;
      if (/style="/i.test(attrs)) {
        return `<${lower}${attrs.replace(/style="([^"]*)"/i, `style="$1;${style}"`)}>`;
      }
      return `<${lower}${attrs} style="${style}">`;
    },
  );
  return `<div style="${WORD_ROOT_STYLE}">${styled}</div>`;
}

/**
 * Convert Markdown into light-themed, Word-ready inline-styled HTML so pasting
 * into Microsoft Word or Google Docs preserves headings, lists, bold/italic,
 * tables, and code blocks even when VoxMind is using a dark theme.
 */
export function markdownToWordHtml(markdown: string): string {
  if (!markdown.trim()) return `<div style="${WORD_ROOT_STYLE}"></div>`;
  const rawHtml = markdownToHtml(markdown);
  return styleHtmlFragmentForWord(rawHtml);
}

/**
 * Strip Markdown syntax tokens into clean, readable plain text for plain-text
 * targets such as Notepad or unformatted input boxes.
 */
export function markdownToPlainText(markdown: string): string {
  if (!markdown) return '';
  let inCodeFence = false;
  const out: string[] = [];

  for (const rawLine of markdown.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) {
      out.push(rawLine);
      continue;
    }
    // Skip GFM table delimiter rows (`| --- | --- |`)
    if (/^\|[\s:|-]+\|$/.test(trimmed)) {
      continue;
    }

    let line = rawLine;
    // Strip heading markers
    line = line.replace(/^\s{0,3}#{1,6}\s+/, '');
    // Strip blockquote markers
    line = line.replace(/^\s*>\s?/, '');
    // Normalize pipe table rows to readable tab-separated values
    if (/^\|.*\|$/.test(trimmed)) {
      line = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim())
        .join('\t');
    }
    // Convert links/images `[label](url)` -> `label`
    line = line.replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1');
    // Remove inline formatting delimiters while keeping inner words
    line = line
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/\*([^*\n]+)\*/g, '$1')
      .replace(/_([^_\n]+)_/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\\([\\`*_{}[\]()#+\-.!<>])/g, '$1');

    out.push(line);
  }

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Prepare a document's text (including parsed diagram analyses in Full Text mode)
 * for clipboard export without leaking raw internal `[Embedded image N: ...]` tags.
 */
export function formatDocumentForClipboard(content: string, isFullText: boolean): string {
  if (!isFullText) return content;
  const parsed = parseExtractedText(content);
  if (!parsed.parseOk) return content;
  if (parsed.images.length === 0) return parsed.body;

  const sections = [parsed.body.trim(), '', '## Embedded Diagrams & Visual Analysis', ''];
  for (const img of parsed.images) {
    const { prose, imageText } = splitImageText(img.description);
    sections.push(`### Diagram / Image ${img.index}`);
    if (prose) sections.push(prose, '');
    if (imageText) sections.push(`Text Inside Diagram: "${imageText}"`, '');
  }
  return sections.join('\n').trim();
}

async function writeWordClipboardPayload(html: string, plainText: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard) return false;

  if (
    typeof ClipboardItem !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof navigator.clipboard.write === 'function'
  ) {
    try {
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plainText], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
      return true;
    } catch {
      // Fall through to plain-text clipboard write.
    }
  }

  if (typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(plainText);
    return true;
  }
  return false;
}

/**
 * Copy Markdown content to the clipboard with rich Microsoft Word / Docs
 * HTML formatting alongside clean plain-text fallback.
 */
export async function copyFormattedForWord(markdown: string): Promise<boolean> {
  const html = markdownToWordHtml(markdown);
  const plain = markdownToPlainText(markdown);
  return writeWordClipboardPayload(html, plain);
}

/**
 * Copy a live DOM selection range to the clipboard cleanly styled for Word,
 * stripping dark-theme colors and interactive VoxMind hover buttons.
 */
export async function copySelectionForWord(
  range: Range,
  fallbackPlainText: string,
): Promise<boolean> {
  if (typeof document === 'undefined') {
    return copyFormattedForWord(fallbackPlainText);
  }

  const wrapper = document.createElement('div');
  wrapper.appendChild(range.cloneContents());

  wrapper
    .querySelectorAll('button, [data-find-ignore="true"]')
    .forEach((node) => node.remove());

  wrapper.querySelectorAll<HTMLElement>('*').forEach((el) => {
    const tag = el.tagName.toLowerCase();
    const hlColor = el.dataset.highlightColor;
    el.removeAttribute('class');
    el.removeAttribute('style');
    if (tag === 'pre') {
      const codeOnly = el.textContent ?? '';
      el.textContent = codeOnly;
    }
    const baseStyle = WORD_TAG_STYLES[tag];
    if (baseStyle) {
      el.setAttribute('style', baseStyle);
    }
    if (hlColor && WORD_HL_BG[hlColor]) {
      el.setAttribute(
        'style',
        `background-color:${WORD_HL_BG[hlColor]};color:#0f172a;padding:0 2px;`,
      );
    }
  });

  const html = `<div style="${WORD_ROOT_STYLE}">${reflowSoftLineWrapsInHtml(wrapper.innerHTML)}</div>`;
  const plain = fallbackPlainText.trim() || (wrapper.textContent ?? '').trim();
  return writeWordClipboardPayload(html, plain);
}
