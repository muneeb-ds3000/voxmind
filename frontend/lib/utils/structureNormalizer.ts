/**
 * Deterministic client-side mirror of `backend/app/services/extraction/structure_normalizer.py`.
 *
 * Allows existing documents uploaded before `v3.34` (which do not yet have a
 * `raw_extracted.md` sidecar) to toggle seamlessly between **Unified** (clean
 * structured Markdown) and **Original** (exact raw extract) in < 5 ms with zero
 * backend/LLM calls, while preserving math, science, Greek, and currency glyphs.
 */

const DECORATIVE_GLYPH_RE =
  /[\u{1F000}-\u{1FAFF}\u2600-\u27BF\uE000-\uF8FF\uFE0E\uFE0F\u200D]+/gu;
const LEADING_BULLET_RE =
  /^([ \t]*)[•●○◦▪▫▸▹►▻◆◇■□❖➢➤➔➜➝➞⇒⇨→]\s+/u;
const ADJACENT_BOLD_RE = /\*\*([^*]+?)\*\*([ \t]+)\*\*([^*]+?)\*\*/g;
const ADJACENT_ITALIC_RE = /(?<!\*)\*([^*\n]+?)\*([ \t]+)\*([^*\n]+?)\*(?!\*)/g;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/;
const NUMBERED_H2_RE = /^##\s+(?:Chapter\s+)?\d+(?:\.\d+)?[.:)\-\s–—]+/i;
const SLIDE_STUB_RE = /^##\s+Slide\s+\d+\s*$/i;
const WHOLE_BOLD_LINE_RE = /^\*\*([^*\n]{4,140})\*\*$/;
const ORDERED_ITEM_RE = /^([ \t]*)(\d+)\.\s+(.*)$/;
const UNORDERED_ITEM_RE = /^([ \t]*)[-*+]\s+(.*)$/;
const FENCE_RE = /^\s*(```|~~~)/;

const VISUAL_SLIDE_NOTE =
  '*Visual slide — run Analyze images to extract text and descriptions from this slide.*';

function isTableLine(line: string): boolean {
  const s = line.trim();
  return s.startsWith('|') && s.endsWith('|') && s.split('|').length >= 3;
}

function stripDecorativeGlyphs(line: string): string {
  let out = line.replace(DECORATIVE_GLYPH_RE, '');
  out = out.replace(/[ \t]{2,}/g, ' ');
  out = out.replace(/^(#{1,6})\s+/, '$1 ');
  out = out.replace(/^([ \t]*[-*+])\s+/, '$1 ');
  out = out.replace(/^([ \t]*\d+\.)\s+/, '$1 ');
  return out.trimEnd();
}

function mergeAdjacentEmphasis(line: string): string {
  let prev = '';
  let out = line;
  while (out !== prev) {
    prev = out;
    out = out.replace(ADJACENT_BOLD_RE, '**$1$2$3**');
    out = out.replace(ADJACENT_ITALIC_RE, '*$1$2$3*');
  }
  return out;
}

function splitInlineNumberedRun(line: string): string[] {
  const stripped = line.trim();
  if (stripped.length < 40) return [line];

  const prefixStripped = stripped.replace(/^-\s+/, '');
  const m1 = /(?:^|(?<=\s)|(?<=[A-Za-z0-9)\]:]))1\.\s+(?=[A-Z"'(*])/.exec(prefixStripped);
  if (!m1) return [line];

  const positions: Array<[number, number]> = [[1, m1.index]];
  let cursor = m1.index + m1[0].length;
  let expected = 2;

  while (expected <= 50) {
    const pat = new RegExp(
      `(?:(?<=\\s)|(?<=[A-Za-z0-9)\\].,!?:]))(${expected})\\.\\s+(?=[A-Z"'(*])`,
      'g',
    );
    pat.lastIndex = cursor;
    const nextMatch = pat.exec(prefixStripped);
    if (!nextMatch) break;
    positions.push([expected, nextMatch.index]);
    cursor = nextMatch.index + nextMatch[0].length;
    expected += 1;
  }

  if (positions.length < 3) return [line];

  const out: string[] = [];
  const lead = prefixStripped.slice(0, positions[0][1]).trim();
  if (lead) {
    out.push(!lead.startsWith('#') && lead.length <= 120 ? `**${lead}**` : lead);
  }
  for (let i = 0; i < positions.length; i += 1) {
    const [num, start] = positions[i];
    const end = i + 1 < positions.length ? positions[i + 1][1] : prefixStripped.length;
    const chunk = prefixStripped.slice(start, end).trim();
    const body = chunk.replace(new RegExp(`^${num}\\.\\s*`), '').trim();
    if (body) out.push(`${num}. ${body}`);
  }
  return out.length >= 3 ? out : [line];
}

export function normalizeExtractedStructure(text: string): string {
  if (!text || !text.trim()) return text || '';

  const rawLines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');

  // Pass 1: Strip decorative icons, normalize bullets, merge bold runs, split smashed lists
  const cleanedLines: string[] = [];
  let inFence = false;
  for (const rawLine of rawLines) {
    if (FENCE_RE.test(rawLine)) {
      inFence = !inFence;
      cleanedLines.push(rawLine.trimEnd());
      continue;
    }
    if (inFence || isTableLine(rawLine)) {
      cleanedLines.push(rawLine.trimEnd());
      continue;
    }

    let line = rawLine.replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
    const mBul = LEADING_BULLET_RE.exec(line);
    if (mBul) {
      const indentSpaces = mBul[1].replace(/\t/g, '  ').length;
      const depth = Math.min(Math.floor(indentSpaces / 2), 2);
      line = `${'  '.repeat(depth)}- ${line.slice(mBul[0].length)}`;
    }

    line = stripDecorativeGlyphs(line);
    line = mergeAdjacentEmphasis(line);

    if (rawLine.trim() && !line.trim()) continue;

    const expanded = splitInlineNumberedRun(line);
    if (expanded.length > 1) {
      if (cleanedLines.length > 0 && cleanedLines[cleanedLines.length - 1].trim()) {
        cleanedLines.push('');
      }
      cleanedLines.push(expanded[0]);
      if (!ORDERED_ITEM_RE.test(expanded[0])) {
        cleanedLines.push('');
      }
      cleanedLines.push(...expanded.slice(1));
    } else {
      cleanedLines.push(line);
    }
  }

  // Pass 2: Repair broken mid-sentence continuations under list items
  const repairedLines: string[] = [];
  inFence = false;
  let i = 0;
  while (i < cleanedLines.length) {
    let line = cleanedLines[i];
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      repairedLines.push(line);
      i += 1;
      continue;
    }
    if (inFence || isTableLine(line)) {
      repairedLines.push(line);
      i += 1;
      continue;
    }

    if ((ORDERED_ITEM_RE.test(line) || UNORDERED_ITEM_RE.test(line)) && i + 2 < cleanedLines.length) {
      const nxt = cleanedLines[i + 1];
      const after = cleanedLines[i + 2];
      const afterTrim = after.trimStart();
      if (
        !nxt.trim() &&
        afterTrim &&
        !HEADING_RE.test(after) &&
        !ORDERED_ITEM_RE.test(after) &&
        !UNORDERED_ITEM_RE.test(after) &&
        !FENCE_RE.test(after) &&
        !isTableLine(after) &&
        !/[.!?:;]$/.test(line.trimEnd()) &&
        /^[a-z]/.test(afterTrim)
      ) {
        const merged = `${line.trimEnd()} ${afterTrim}`.replace(/\s+\d+\.\s*$/, '');
        repairedLines.push(merged);
        i += 3;
        continue;
      }
    }

    if (ORDERED_ITEM_RE.test(line) && /[.!?]\s+\d+\.\s*$/.test(line)) {
      line = line.replace(/\s+\d+\.\s*$/, '');
    }

    repairedLines.push(line);
    i += 1;
  }

  // Pass 3: Unified heading hierarchy + bare image-only slide notes
  let hasH1 = repairedLines.some((ln) => /^#\s+/.test(ln));
  const numberedH2Count = repairedLines.filter((ln) => NUMBERED_H2_RE.test(ln)).length;
  const nestUnnumberedH2 = numberedH2Count >= 2;

  const finalLines: string[] = [];
  inFence = false;
  let seenFirstContent = false;
  let seenNumberedH2 = false;

  for (let idx = 0; idx < repairedLines.length; idx += 1) {
    const line = repairedLines[idx];
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      finalLines.push(line);
      continue;
    }
    if (inFence || isTableLine(line)) {
      finalLines.push(line);
      continue;
    }

    const stripped = line.trim();
    if (!stripped) {
      finalLines.push('');
      continue;
    }

    if (!seenFirstContent) {
      seenFirstContent = true;
      if (!hasH1) {
        const mBold = WHOLE_BOLD_LINE_RE.exec(stripped);
        if (mBold) {
          const titleInner = mBold[1].trim();
          if (!/[.?!]$/.test(titleInner)) {
            finalLines.push(`# ${titleInner}`);
            hasH1 = true;
            continue;
          }
        }
      }
    }

    if (NUMBERED_H2_RE.test(stripped)) {
      seenNumberedH2 = true;
      finalLines.push(stripped);
      continue;
    }

    if (
      nestUnnumberedH2 &&
      seenNumberedH2 &&
      stripped.startsWith('## ') &&
      !SLIDE_STUB_RE.test(stripped) &&
      !NUMBERED_H2_RE.test(stripped)
    ) {
      finalLines.push(`#${stripped}`);
      continue;
    }

    finalLines.push(line);

    if (SLIDE_STUB_RE.test(stripped)) {
      let nextNonEmpty = '';
      for (let j = idx + 1; j < repairedLines.length; j += 1) {
        const cand = repairedLines[j].trim();
        if (cand) {
          nextNonEmpty = cand;
          break;
        }
      }
      if (!nextNonEmpty || nextNonEmpty.startsWith('#')) {
        finalLines.push('');
        finalLines.push(VISUAL_SLIDE_NOTE);
      }
    }
  }

  // Pass 4: Collapse 3+ blank lines & strip empty headings
  const compact: string[] = [];
  let blankRun = 0;
  inFence = false;
  for (const line of finalLines) {
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      blankRun = 0;
      compact.push(line);
      continue;
    }
    if (inFence) {
      compact.push(line);
      continue;
    }
    if (/^#{1,6}\s*$/.test(line)) continue;
    if (!line.trim()) {
      blankRun += 1;
      if (blankRun <= 1 && compact.length > 0) {
        compact.push('');
      }
    } else {
      blankRun = 0;
      compact.push(line);
    }
  }

  return compact.join('\n').trim();
}
