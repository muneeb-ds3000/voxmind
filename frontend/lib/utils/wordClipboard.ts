import { getDesktopBridge } from './apiBaseUrl';
import { reflowSoftLineWrapsInHtml } from './editorDiagrams';
import { markdownToHtml } from './markdownHtml';
import { parseExtractedText, splitImageText } from './parseExtractedText';

export interface RichClipboardPayload {
  html?: string;
  rtf?: string;
  text: string;
}

const WORD_ROOT_STYLE =
  'font-family:Calibri,"Segoe UI",Arial,sans-serif;font-size:12pt;line-height:1.45;color:#000000;';

const WORD_TAG_STYLES: Record<string, string> = {
  h1: 'font-size:18pt;font-weight:700;color:#000000;margin:14pt 0 6pt 0;',
  h2: 'font-size:15pt;font-weight:700;color:#000000;margin:12pt 0 5pt 0;',
  h3: 'font-size:13pt;font-weight:700;color:#000000;margin:10pt 0 4pt 0;',
  h4: 'font-size:12pt;font-weight:700;color:#000000;margin:8pt 0 4pt 0;',
  p: 'margin:0 0 8pt 0;color:#000000;',
  ul: 'margin:4pt 0 8pt 18pt;padding:0;color:#000000;',
  ol: 'margin:4pt 0 8pt 18pt;padding:0;color:#000000;',
  li: 'margin:2pt 0;color:#000000;',
  strong: 'font-weight:700;color:#000000;',
  em: 'font-style:italic;',
  blockquote:
    'margin:6pt 0 8pt 0;padding:4pt 0 4pt 10pt;border-left:3px solid #94a3b8;color:#374151;',
  table: 'border-collapse:collapse;width:100%;margin:8pt 0;font-size:11pt;',
  th: 'border:1px solid #cbd5e1;background-color:#f1f5f9;color:#000000;font-weight:700;padding:5pt 8pt;text-align:left;',
  td: 'border:1px solid #cbd5e1;color:#000000;padding:5pt 8pt;vertical-align:top;',
  pre: 'background-color:#f8fafc;border:1px solid #e2e8f0;padding:8pt 10pt;margin:6pt 0 8pt 0;font-family:Consolas,"Courier New",monospace;font-size:10pt;color:#000000;white-space:pre-wrap;',
  code: 'font-family:Consolas,"Courier New",monospace;font-size:10.5pt;background-color:#f1f5f9;color:#000000;padding:1pt 3pt;',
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
  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
    `<!--StartFragment--><div style="${WORD_ROOT_STYLE}">${styled}</div><!--EndFragment-->` +
    '</body></html>'
  );
}

/**
 * Convert Markdown into light-themed, Word-ready inline-styled HTML matching
 * VoxMind's `.docx` export typography (`Calibri`, `12pt`, bold black headings).
 */
export function markdownToWordHtml(markdown: string): string {
  if (!markdown.trim()) {
    return (
      '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
      `<!--StartFragment--><div style="${WORD_ROOT_STYLE}"></div><!--EndFragment-->` +
      '</body></html>'
    );
  }
  const rawHtml = markdownToHtml(markdown);
  return styleHtmlFragmentForWord(rawHtml);
}

function rtfEscape(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    const ch = text[i]!;
    if (ch === '\\') out += '\\\\';
    else if (ch === '{') out += '\\{';
    else if (ch === '}') out += '\\}';
    else if (ch === '\n') out += '\\line ';
    else if (ch === '\t') out += '\\tab ';
    else if (code > 127) {
      const signed = code <= 32767 ? code : code - 65536;
      out += `\\u${signed}?`;
    } else {
      out += ch;
    }
  }
  return out;
}

function unescapeMd(text: string): string {
  return text.replace(/\\([\\`*_{}[\]()#+\-.!<>])/g, '$1');
}

function rtfInlineRuns(text: string, baseFs = 24): string {
  const inlineRegex =
    /(?<!\\)(?:\*\*\*(.+?)\*\*\*|\*\*(.+?)\*\*|__(.+?)__|\*([^*\n]+?)\*|_([^_\n]+?)_|`([^`]+?)`|\[([^\]]*)\]\([^)]*\))/g;
  let out = '';
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = inlineRegex.exec(text)) !== null) {
    if (m.index > lastIndex) {
      out += rtfEscape(unescapeMd(text.slice(lastIndex, m.index)));
    }
    if (m[1]) {
      out += `{\\b\\i ${rtfEscape(unescapeMd(m[1]))}}`;
    } else if (m[2] || m[3]) {
      out += `{\\b ${rtfEscape(unescapeMd(m[2] ?? m[3] ?? ''))}}`;
    } else if (m[4] || m[5]) {
      out += `{\\i ${rtfEscape(unescapeMd(m[4] ?? m[5] ?? ''))}}`;
    } else if (m[6]) {
      out += `{\\f1\\fs${Math.max(18, baseFs - 2)} ${rtfEscape(m[6])}}`;
    } else if (m[7] !== undefined) {
      out += rtfEscape(unescapeMd(m[7]));
    }
    lastIndex = m.index + m[0].length;
  }
  if (lastIndex < text.length) {
    out += rtfEscape(unescapeMd(text.slice(lastIndex)));
  }
  return out;
}

const HEADING_PT: Record<number, number> = { 1: 18, 2: 15, 3: 13, 4: 12 };

/**
 * Convert Markdown into Microsoft Word RTF (`CF_RTF`) with real Word heading
 * styles (`18/15/13/12pt`), bullet/numbered lists, quotes, code, and bordered tables.
 */
export function markdownToWordRtf(markdown: string): string {
  const header =
    '{\\rtf1\\ansi\\ansicpg1252\\deff0\\nouicompat\\uc1\n' +
    '{\\fonttbl{\\f0\\fswiss\\fcharset0 Calibri;}{\\f1\\fmodern\\fcharset0 Consolas;}}\n' +
    '{\\colortbl ;\\red0\\green0\\blue0;\\red75\\green85\\blue99;\\red241\\green245\\blue249;\\red203\\green213\\blue225;}\n' +
    '{\\stylesheet\n' +
    '{\\s0\\sa120\\f0\\fs24\\cf1 Normal;}\n' +
    '{\\s1\\sb180\\sa100\\b\\f0\\fs36\\cf1\\keepn\\outlinelevel0 Heading 1;}\n' +
    '{\\s2\\sb160\\sa80\\b\\f0\\fs30\\cf1\\keepn\\outlinelevel1 Heading 2;}\n' +
    '{\\s3\\sb120\\sa60\\b\\f0\\fs26\\cf1\\keepn\\outlinelevel2 Heading 3;}\n' +
    '{\\s4\\sb100\\sa40\\b\\f0\\fs24\\cf1\\keepn\\outlinelevel3 Heading 4;}\n' +
    '}\n';

  const bodyParts: string[] = [];
  const paragraphLines: string[] = [];
  let inFence = false;
  let tableRows: string[][] = [];
  let listCount = 0;

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    bodyParts.push(
      `\\pard\\s0\\sa120\\f0\\fs24\\cf1 ${rtfInlineRuns(paragraphLines.join(' '))}\\par`,
    );
    paragraphLines.length = 0;
  };

  const flushTable = () => {
    if (tableRows.length === 0) return;
    const cols = Math.max(...tableRows.map((r) => r.length));
    const colW = Math.max(900, Math.floor(9000 / Math.max(1, cols)));
    const borders =
      '\\clbrdrt\\brdrs\\brdrw10\\brdrcf4' +
      '\\clbrdrl\\brdrs\\brdrw10\\brdrcf4' +
      '\\clbrdrb\\brdrs\\brdrw10\\brdrcf4' +
      '\\clbrdrr\\brdrs\\brdrw10\\brdrcf4';
    tableRows.forEach((row, rIdx) => {
      let trow = '\\trowd\\trgaph108\\trleft0';
      const shade = rIdx === 0 ? '\\clcbpat3' : '';
      for (let c = 0; c < cols; c += 1) {
        trow += `${borders}${shade}\\cellx${(c + 1) * colW}`;
      }
      const cells = Array.from({ length: cols }, (_, c) => {
        const val = row[c] ?? '';
        const runs = rtfInlineRuns(val, 22);
        return `\\pard\\intbl\\sa40\\f0\\fs22\\cf1 ${rIdx === 0 ? `\\b ${runs}\\b0` : runs}\\cell`;
      }).join('');
      bodyParts.push(`${trow}${cells}\\row`);
    });
    tableRows = [];
  };

  for (const rawLine of (markdown || '').replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = rawLine.trim();
    if (/^\s*(?:```|~~~)/.test(rawLine)) {
      flushParagraph();
      flushTable();
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      bodyParts.push(`\\pard\\s0\\li240\\sa40\\f1\\fs20\\cf1 ${rtfEscape(rawLine)}\\par`);
      continue;
    }
    if (!trimmed) {
      flushParagraph();
      flushTable();
      listCount = 0;
      continue;
    }
    if (/^\|[\s:|-]+\|$/.test(trimmed)) {
      continue;
    }
    const tableMatch = /^\s*\|(.+)\|\s*$/.exec(rawLine);
    if (tableMatch) {
      flushParagraph();
      listCount = 0;
      tableRows.push(
        tableMatch[1]!.split('|').map((cell) => cell.trim().replace(/\\\|/g, '|')),
      );
      continue;
    }
    flushTable();

    const headingMatch = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*$/.exec(rawLine);
    if (headingMatch) {
      flushParagraph();
      listCount = 0;
      const lvl = Math.min(headingMatch[1]!.length, 4);
      const fs = (HEADING_PT[lvl] ?? 12) * 2;
      bodyParts.push(
        `\\pard\\s${lvl}\\sb160\\sa80\\b\\f0\\fs${fs}\\cf1\\keepn ${rtfEscape(
          unescapeMd(headingMatch[2]!),
        )}\\par`,
      );
      continue;
    }

    const ulMatch = /^([ \t]*)[-*+]\s+(.+)$/.exec(rawLine);
    if (ulMatch) {
      flushParagraph();
      listCount = 0;
      const depth = Math.min(2, Math.floor(ulMatch[1]!.replace(/\t/g, '    ').length / 2));
      const indent = 360 + depth * 360;
      bodyParts.push(
        `\\pard\\s0\\fi-220\\li${indent}\\sa60\\f0\\fs24\\cf1 \\u8226?\\tab ${rtfInlineRuns(
          ulMatch[2]!.trim(),
        )}\\par`,
      );
      continue;
    }

    const olMatch = /^([ \t]*)\d+[.)]\s+(.+)$/.exec(rawLine);
    if (olMatch) {
      flushParagraph();
      listCount += 1;
      const depth = Math.min(2, Math.floor(olMatch[1]!.replace(/\t/g, '    ').length / 2));
      const indent = 360 + depth * 360;
      bodyParts.push(
        `\\pard\\s0\\fi-260\\li${indent}\\sa60\\f0\\fs24\\cf1 ${listCount}.\\tab ${rtfInlineRuns(
          olMatch[2]!.trim(),
        )}\\par`,
      );
      continue;
    }

    const quoteMatch = /^\s*>\s?(.*)$/.exec(rawLine);
    if (quoteMatch) {
      flushParagraph();
      listCount = 0;
      bodyParts.push(
        `\\pard\\s0\\li480\\ri240\\sa100\\i\\f0\\fs24\\cf2 ${rtfInlineRuns(
          quoteMatch[1]!.trim(),
        )}\\par`,
      );
      continue;
    }

    listCount = 0;
    paragraphLines.push(trimmed);
  }

  flushParagraph();
  flushTable();

  return `${header}${bodyParts.join('\n')}\n}`;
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
    if (/^\|[\s:|-]+\|$/.test(trimmed)) {
      continue;
    }

    let line = rawLine;
    line = line.replace(/^\s{0,3}#{1,6}\s+/, '');
    line = line.replace(/^\s*>\s?/, '');
    if (/^\|.*\|$/.test(trimmed)) {
      line = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim())
        .join('\t');
    }
    line = line.replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1');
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

/**
 * Write RTF + HTML + plain text atomically through the native Electron desktop
 * clipboard when available, or browser `ClipboardItem` / `writeText` fallback.
 */
export async function writeRichClipboardPayload(
  payload: RichClipboardPayload,
): Promise<boolean> {
  const desktopBridge = getDesktopBridge();
  if (desktopBridge?.writeClipboard) {
    try {
      const ok = await desktopBridge.writeClipboard(payload);
      if (ok) return true;
    } catch {
      // Fall through to web Clipboard API fallback.
    }
  }

  if (typeof navigator === 'undefined' || !navigator.clipboard) return false;

  if (
    payload.html &&
    typeof ClipboardItem !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof navigator.clipboard.write === 'function'
  ) {
    try {
      const item = new ClipboardItem({
        'text/html': new Blob([payload.html], { type: 'text/html' }),
        'text/plain': new Blob([payload.text], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
      return true;
    } catch {
      // Fall through to plain-text clipboard write.
    }
  }

  if (typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(payload.text);
    return true;
  }
  return false;
}

/**
 * Copy Markdown content to the clipboard with Word-exact RTF + HTML formatting
 * alongside clean plain-text fallback.
 */
export async function copyFormattedForWord(markdown: string): Promise<boolean> {
  return writeRichClipboardPayload({
    rtf: markdownToWordRtf(markdown),
    html: markdownToWordHtml(markdown),
    text: markdownToPlainText(markdown),
  });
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
        `background-color:${WORD_HL_BG[hlColor]};color:#000000;padding:0 2px;`,
      );
    }
  });

  const html =
    '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
    `<!--StartFragment--><div style="${WORD_ROOT_STYLE}">${reflowSoftLineWrapsInHtml(
      wrapper.innerHTML,
    )}</div><!--EndFragment-->` +
    '</body></html>';
  const plain = fallbackPlainText.trim() || (wrapper.textContent ?? '').trim();
  return writeRichClipboardPayload({ html, text: plain });
}
