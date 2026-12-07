/**
 * Document link & contact detection, Ctrl+Click opening, and Markdown autolinking.
 *
 * Scans prose outside code fences, inline code, and existing Markdown links so
 * bare domains/paths (`infobooks.org/free-pdf-books/`), `www.` URLs, emails,
 * and `tel:`/`mailto:` links become clickable without colliding with code or
 * filenames (`app.py`, `Node.js`, `e.g.`).
 */

const WEB_TLDS =
  'com|org|net|edu|gov|io|co|ai|dev|app|info|biz|me|tv|gg|xyz|pk|uk|de|fr|es|pt|br|ca|au|in|nl|se|ch|it|jp|kr|cn|eu|ac|mil';

const AUTOLINK_PATTERN = new RegExp(
  [
    // 1. Existing Markdown links / images — leave untouched.
    String.raw`(!?\[[^\]\n]*\]\([^)\n]*\))`,
    // 2. Explicit protocol links (`https://...`, `http://...`, `mailto:...`, `tel:...`).
    String.raw`\b((?:https?:\/\/|mailto:|tel:)[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*)`,
    // 3. `www.` URLs without protocol.
    String.raw`\b(www\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:\/[^\s<>]*)?)`,
    // 4. Email addresses.
    String.raw`\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b`,
    // 5. Bare web domains (and optional paths) limited to curated web TLDs.
    String.raw`\b([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:${WEB_TLDS})(?::\d{2,5})?(?:\/[^\s<>]*)?)`,
  ].join('|'),
  'gi',
);

const EMBEDDED_IMAGE_RE = /^\[Embedded image \d+:/;

export function normalizeExternalHref(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('http://') || lower.startsWith('https://')) {
    return trimmed;
  }
  if (lower.startsWith('mailto:') || lower.startsWith('tel:')) {
    return trimmed;
  }
  if (/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/i.test(trimmed)) {
    return `mailto:${trimmed}`;
  }
  if (lower.startsWith('www.') || /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return null;
}

export function formatLinkTooltip(href: string): string {
  const lower = href.toLowerCase();
  if (lower.startsWith('mailto:')) {
    return `Ctrl+Click to email ${href.slice(7)}`;
  }
  if (lower.startsWith('tel:')) {
    return `Ctrl+Click to call ${href.slice(4)}`;
  }
  return `Ctrl+Click to open ${href}`;
}

export function openExternalLink(href: string): void {
  const safe = normalizeExternalHref(href);
  if (!safe || typeof window === 'undefined') return;

  const bridge = (
    window as Window & {
      voxmindDesktop?: { openExternal?: (url: string) => Promise<void> | void };
    }
  ).voxmindDesktop;

  if (bridge?.openExternal) {
    void bridge.openExternal(safe);
    return;
  }

  if (safe.toLowerCase().startsWith('mailto:') || safe.toLowerCase().startsWith('tel:')) {
    window.location.href = safe;
    return;
  }
  window.open(safe, '_blank', 'noopener,noreferrer');
}

function splitTrailingPunctuation(token: string): { core: string; trailing: string } {
  let core = token;
  let trailing = '';

  while (core.length > 0) {
    const last = core[core.length - 1];
    if (last === '.' || last === ',' || last === ';' || last === ':' || last === '!' || last === '?') {
      trailing = last + trailing;
      core = core.slice(0, -1);
      continue;
    }
    if (last === ')' || last === ']') {
      const opener = last === ')' ? '(' : '[';
      const openCount = core.split(opener).length - 1;
      const closeCount = core.split(last).length - 1;
      if (closeCount > openCount) {
        trailing = last + trailing;
        core = core.slice(0, -1);
        continue;
      }
    }
    break;
  }

  return { core, trailing };
}

function linkifyPlainProseSegment(segment: string): string {
  if (!segment) return segment;
  AUTOLINK_PATTERN.lastIndex = 0;
  return segment.replace(
    AUTOLINK_PATTERN,
    (full, existingMd, proto, wwwUrl, email, bareDomain, offset, source) => {
      if (existingMd) return existingMd;

      const rawToken = proto || wwwUrl || email || bareDomain || full;
      // Don't match dotted tokens immediately preceded by '/' or '@'.
      if (offset > 0 && (source[offset - 1] === '/' || source[offset - 1] === '@')) {
        return full;
      }

      const { core, trailing } = splitTrailingPunctuation(rawToken);
      if (!core) return full;

      const href = normalizeExternalHref(core);
      if (!href) return full;
      return `[${core}](${href})${trailing}`;
    },
  );
}

function linkifyLineOutsideInlineCode(line: string): string {
  if (!line || EMBEDDED_IMAGE_RE.test(line.trimStart())) return line;

  // Split by inline code spans (`...`) so code tokens remain untouched.
  const parts: string[] = [];
  let i = 0;
  let textStart = 0;
  while (i < line.length) {
    if (line[i] === '`') {
      let tickEnd = i;
      while (tickEnd < line.length && line[tickEnd] === '`') tickEnd += 1;
      const fence = line.slice(i, tickEnd);
      const closeIdx = line.indexOf(fence, tickEnd);
      if (closeIdx !== -1) {
        if (i > textStart) {
          parts.push(linkifyPlainProseSegment(line.slice(textStart, i)));
        }
        const spanEnd = closeIdx + fence.length;
        parts.push(line.slice(i, spanEnd));
        i = spanEnd;
        textStart = spanEnd;
        continue;
      }
    }
    i += 1;
  }
  if (textStart < line.length) {
    parts.push(linkifyPlainProseSegment(line.slice(textStart)));
  }
  return parts.join('');
}

/**
 * Autolink bare URLs, `www.` domains, emails, and protocol URLs in Markdown prose
 * without changing line counts (preserving 1-to-1 line attribution in MutableMarkdown).
 */
export function linkifyDocumentMarkdown(markdown: string): string {
  if (!markdown) return '';
  const lines = markdown.split('\n');
  let activeFence: '```' | '~~~' | null = null;

  return lines
    .map((line) => {
      const trimmed = line.trimStart();
      if (trimmed.startsWith('```')) {
        if (activeFence === null) activeFence = '```';
        else if (activeFence === '```') activeFence = null;
        return line;
      }
      if (trimmed.startsWith('~~~')) {
        if (activeFence === null) activeFence = '~~~';
        else if (activeFence === '~~~') activeFence = null;
        return line;
      }
      if (activeFence !== null) return line;
      return linkifyLineOutsideInlineCode(line);
    })
    .join('\n');
}
