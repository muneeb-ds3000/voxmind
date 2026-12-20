/**
 * Allowlist-based SVG sanitizer for Diagram Studio custom shapes and imported
 * `.voxdiagram` files.
 *
 * Strips active/scripted elements (`<script>`, `<foreignObject>`, `<iframe>`,
 * `<object>`, `<embed>`, `<image>`, `<use>`, `<style>`, `<animate*>`, HTML tags),
 * inline `on*` event handlers, and dangerous URLs (`javascript:`, `vbscript:`,
 * `data:text/html`, external `url(...)`), while preserving geometric SVG tags
 * and presentation attributes used by freehand paths and custom stencils.
 */

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'defs',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'marker',
  'pattern',
  'title',
  'desc',
]);

const TEXT_BEARING_TAGS = new Set(['text', 'tspan', 'title', 'desc']);

const ALLOWED_SVG_ATTRS = new Set([
  'd',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'fx',
  'fy',
  'fr',
  'dx',
  'dy',
  'width',
  'height',
  'points',
  'transform',
  'viewbox',
  'preserveaspectratio',
  'orient',
  'refx',
  'refy',
  'markerwidth',
  'markerheight',
  'markerunits',
  'gradientunits',
  'gradienttransform',
  'patternunits',
  'patterntransform',
  'clippathunits',
  'maskunits',
  'spreadmethod',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-opacity',
  'opacity',
  'color',
  'stop-color',
  'stop-opacity',
  'offset',
  'clip-path',
  'clip-rule',
  'mask',
  'marker-start',
  'marker-mid',
  'marker-end',
  'vector-effect',
  'shape-rendering',
  'paint-order',
  'display',
  'visibility',
  'text-anchor',
  'dominant-baseline',
  'alignment-baseline',
  'font-size',
  'font-weight',
  'font-family',
  'font-style',
  'letter-spacing',
  'word-spacing',
  'text-decoration',
  'id',
  'class',
  'xmlns',
  'role',
  'aria-label',
  'aria-hidden',
  'style',
]);

const DANGEROUS_VALUE_RE =
  /(?:javascript|vbscript)\s*:|data\s*:\s*text\/html|expression\s*\(|@import|behavior\s*:/i;
const URL_FUNC_RE = /url\s*\(\s*(['"]?)(.*?)\1\s*\)/gi;
const CONTROL_RE = /[\u0000-\u001f\u007f]+/g;

function isSafeAttrValue(attrLower: string, rawVal: string): boolean {
  const cleaned = rawVal.replace(CONTROL_RE, '');
  if (DANGEROUS_VALUE_RE.test(cleaned)) {
    return false;
  }
  if (attrLower === 'xmlns') {
    return cleaned.trim() === 'http://www.w3.org/2000/svg';
  }
  URL_FUNC_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_FUNC_RE.exec(cleaned)) !== null) {
    const target = (match[2] ?? '').trim();
    if (!target.startsWith('#')) {
      return false;
    }
  }
  return true;
}

function sanitizeDomSubtree(root: Element): string {
  const walk = (parent: Element) => {
    const children = Array.from(parent.childNodes);
    for (const child of children) {
      if (child.nodeType === 1 /* ELEMENT_NODE */) {
        const el = child as Element;
        const tagLower = el.tagName.toLowerCase();
        if (!ALLOWED_SVG_TAGS.has(tagLower)) {
          parent.removeChild(el);
          continue;
        }
        for (const attr of Array.from(el.attributes)) {
          const attrLower = attr.name.toLowerCase();
          if (
            attrLower.startsWith('on') ||
            !ALLOWED_SVG_ATTRS.has(attrLower) ||
            !isSafeAttrValue(attrLower, attr.value)
          ) {
            el.removeAttribute(attr.name);
          }
        }
        walk(el);
      } else if (child.nodeType === 3 /* TEXT_NODE */) {
        const parentTag = parent.tagName.toLowerCase();
        if (!TEXT_BEARING_TAGS.has(parentTag)) {
          // Strip stray text outside text-bearing SVG nodes (e.g. stripped scripts).
          if ((child.textContent ?? '').trim().length > 0) {
            parent.removeChild(child);
          }
        }
      } else {
        // Strip comments, processing instructions, CDATA, etc.
        parent.removeChild(child);
      }
    }
  };
  walk(root);
  return root.innerHTML.trim();
}

/**
 * Sanitize an SVG fragment or full `<svg>` string using a DOM allowlist
 * (or conservative regex fallback when DOMParser is unavailable in SSR).
 */
export function sanitizeSvgMarkup(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  if (typeof DOMParser !== 'undefined') {
    try {
      // Parse as HTML inside an `<svg>` wrapper so malformed HTML payloads
      // (like `<img src=x onerror=alert(1)>`) are parsed identically to browser
      // `innerHTML` without failing strict XML parsing.
      const parser = new DOMParser();
      const doc = parser.parseFromString(
        `<svg xmlns="http://www.w3.org/2000/svg">${trimmed}</svg>`,
        'text/html',
      );
      const wrapper = doc.body.querySelector('svg');
      if (wrapper) {
        return sanitizeDomSubtree(wrapper);
      }
    } catch {
      // Fall through to regex fallback below.
    }
  }

  // SSR / non-DOM conservative fallback: strip dangerous tags and event handlers.
  return trimmed
    .replace(/<(script|style|foreignobject|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(
      /<\/?(script|style|foreignobject|iframe|object|embed|img|image|use|a|link|meta|base|form|input|button|animate\w*|set)\b[^>]*>/gi,
      '',
    )
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:javascript|vbscript)\s*:/gi, '')
    .trim();
}
