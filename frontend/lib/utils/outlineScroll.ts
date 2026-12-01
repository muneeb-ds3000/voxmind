import type { OutlineItem } from '@/lib/stores/documentOutline';

export interface OutlineHeadingEntry {
  element: HTMLElement;
  title: string;
}

export interface HeadingPositionEntry {
  title: string;
  top: number;
}

export function normalizeHeadingText(raw: string): string {
  return raw.replace(/\s+/g, ' ').replace(/:\s*$/, '').trim().toLowerCase();
}

/**
 * Match a rendered heading element's text against extracted OutlineItems.
 * Exact normalized match wins first; partial matches require high length
 * overlap (>= 72%) so inline bold words never hijack an earlier heading.
 */
export function matchOutlineItemTitle(
  headingText: string,
  items: OutlineItem[],
): string | null {
  const norm = normalizeHeadingText(headingText);
  if (!norm) return null;

  for (const item of items) {
    if (normalizeHeadingText(item.title) === norm) {
      return item.title;
    }
  }

  if (norm.length < 4) return null;

  for (const item of items) {
    const itemNorm = normalizeHeadingText(item.title);
    if (itemNorm.length < 4) continue;
    const minLen = Math.min(norm.length, itemNorm.length);
    const maxLen = Math.max(norm.length, itemNorm.length);
    if (minLen / maxLen < 0.72) continue;
    if (itemNorm.includes(norm) || norm.includes(itemNorm)) {
      return item.title;
    }
  }

  return null;
}

function isStandaloneBoldParagraphHeading(el: HTMLElement): boolean {
  if (el.tagName !== 'STRONG') return true;
  if (el.closest('h1, h2, h3, h4')) return false;
  const parent = el.parentElement;
  if (!parent || parent.tagName !== 'P') return false;
  const parentNorm = normalizeHeadingText(parent.textContent || '');
  const selfNorm = normalizeHeadingText(el.textContent || '');
  return Boolean(selfNorm) && parentNorm === selfNorm;
}

/**
 * Collect ordered heading elements inside the document reading card that
 * correspond to items in the sidebar outline.
 */
export function collectDocumentHeadings(
  container: HTMLElement,
  items: OutlineItem[],
): OutlineHeadingEntry[] {
  if (items.length === 0) return [];
  const candidates = container.querySelectorAll<HTMLElement>(
    'h1, h2, h3, h4, p > strong:only-child',
  );
  const results: OutlineHeadingEntry[] = [];

  for (const el of Array.from(candidates)) {
    if (el.closest('[data-find-ignore="true"], [data-visual-card="true"], pre, code')) {
      continue;
    }
    if (!isStandaloneBoldParagraphHeading(el)) {
      continue;
    }
    const text = el.textContent || '';
    const title = matchOutlineItemTitle(text, items);
    if (title) {
      results.push({ element: el, title });
    }
  }

  return results;
}

/**
 * Pick the active outline heading cleanly based on viewport-relative heading
 * positions and current scroll offset.
 */
export function pickActiveHeadingByScroll(
  entries: HeadingPositionEntry[],
  opts: {
    anchorY: number;
    scrollY: number;
    atBottom: boolean;
    viewportHeight: number;
  },
): string | null {
  if (entries.length === 0) return null;

  if (opts.scrollY <= 32) {
    return entries[0].title;
  }

  if (opts.atBottom) {
    let lastVisible: string | null = null;
    const limitY = opts.viewportHeight * 0.9;
    for (const entry of entries) {
      if (entry.top <= limitY) {
        lastVisible = entry.title;
      }
    }
    return lastVisible ?? entries[entries.length - 1].title;
  }

  let active = entries[0].title;
  for (const entry of entries) {
    if (entry.top <= opts.anchorY) {
      active = entry.title;
    } else {
      break;
    }
  }
  return active;
}
