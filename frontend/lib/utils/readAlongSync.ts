import type { AudioTimingSpan } from '../../types/api';
import type { ParsedImage } from './parseExtractedText';

/** Matches the backend's `normalise`: compare by words, ignore case and spacing. */
export function narrationKey(line: string): string {
  return line.trim().split(/\s+/).join(' ').toLowerCase();
}

const SENTENCE_BOUNDARY_RE = /[.!?]+["'”’»)\]]*(?=\s+|$)/g;

const NON_TERMINAL_ABBREVS = new Set([
  'mr', 'mrs', 'ms', 'mx', 'dr', 'prof', 'rev', 'fr', 'sr', 'jr', 'st', 'mt', 'ft',
  'gen', 'col', 'maj', 'capt', 'lt', 'sgt', 'cpl', 'pvt', 'gov', 'sen', 'rep', 'hon', 'pres',
  'vs', 'etc', 'al', 'fig', 'eq', 'no', 'vol', 'ch', 'sec', 'ref', 'p', 'pp', 'ed', 'eds',
  'inc', 'ltd', 'corp', 'co', 'bros',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
]);

function isAbbreviationDot(text: string, dotIndex: number, matchText: string): boolean {
  // Ellipses (...), ?/!, or closing quotes after a period are real sentence ends.
  if (matchText !== '.') return false;
  const before = text.slice(Math.max(0, dotIndex - 16), dotIndex + 1);
  // Dotted multi-letter abbreviations like e.g., i.e., U.S., U.S.A., Ph.D., a.m.
  if (/(?:^|[\s(["“‘])(?:[A-Za-z]{1,2}\.){2,}$/.test(before)) {
    return true;
  }
  const wordMatch = /(?:^|[\s(["“‘—–-])([A-Za-z]{1,6})\.$/.exec(before);
  if (!wordMatch) return false;
  const token = wordMatch[1];
  if (NON_TERMINAL_ABBREVS.has(token.toLowerCase())) {
    return true;
  }
  // Single-letter middle/first initial followed by another capitalized name (`F. Kafka`, `J. K.`)
  if (token.length === 1 && token >= 'A' && token <= 'Z') {
    const after = text.slice(dotIndex + 1).replace(/^\s+/, '');
    if (after.length > 0 && after[0] >= 'A' && after[0] <= 'Z') {
      return true;
    }
  }
  return false;
}

function splitLongSemicolonChunk(
  sentence: string,
  trailingSpace: string,
): Array<{ sentence: string; space: string }> {
  // Only break on `;` inside long compound sentences where both clauses are substantial,
  // preserving short inline semicolon lists (`apples; oranges; pears`) untouched.
  if (sentence.length < 120 || !sentence.includes(';')) {
    return [{ sentence, space: trailingSpace }];
  }
  const parts: Array<{ sentence: string; space: string }> = [];
  let cursor = 0;
  const semiRe = /;["'”’»)\]]*(?=\s+)/g;
  let m: RegExpExecArray | null;
  while ((m = semiRe.exec(sentence)) !== null) {
    const end = m.index + m[0].length;
    let spaceEnd = end;
    while (spaceEnd < sentence.length && /\s/.test(sentence[spaceEnd])) {
      spaceEnd += 1;
    }
    const leftLen = sentence.slice(cursor, end).trim().length;
    const rightLen = sentence.slice(spaceEnd).trim().length;
    if (leftLen >= 35 && rightLen >= 35) {
      parts.push({
        sentence: sentence.slice(cursor, end),
        space: sentence.slice(end, spaceEnd),
      });
      cursor = spaceEnd;
      semiRe.lastIndex = spaceEnd;
    }
  }
  if (parts.length === 0) {
    return [{ sentence, space: trailingSpace }];
  }
  parts.push({ sentence: sentence.slice(cursor), space: trailingSpace });
  return parts;
}

/**
 * Losslessly split a text block into `{ sentence, space }` chunks while
 * supporting straight & curly quotes (`"`, `'`, `”`, `’`, `»`), preserving
 * abbreviations (`Mr.`, `Mrs.`, `Dr.`, `e.g.`, `Fig.`), and cleanly dividing
 * long compound semicolon clauses.
 * Invariant: `chunks.map((c) => c.sentence + c.space).join('') === text`.
 */
export function splitSentenceChunksLossless(
  text: string,
): Array<{ sentence: string; space: string }> {
  if (!text) return [];
  const rawChunks: Array<{ sentence: string; space: string }> = [];
  let cursor = 0;
  SENTENCE_BOUNDARY_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SENTENCE_BOUNDARY_RE.exec(text)) !== null) {
    if (isAbbreviationDot(text, m.index, m[0])) {
      continue;
    }
    const end = m.index + m[0].length;
    const sentence = text.slice(cursor, end);
    let spaceEnd = end;
    while (spaceEnd < text.length && /\s/.test(text[spaceEnd])) {
      spaceEnd += 1;
    }
    const space = text.slice(end, spaceEnd);
    if (sentence || space) {
      rawChunks.push({ sentence, space });
    }
    cursor = spaceEnd;
    SENTENCE_BOUNDARY_RE.lastIndex = spaceEnd;
  }
  if (cursor < text.length) {
    rawChunks.push({ sentence: text.slice(cursor), space: '' });
  }

  const out: Array<{ sentence: string; space: string }> = [];
  for (const ch of rawChunks) {
    out.push(...splitLongSemicolonChunk(ch.sentence, ch.space));
  }
  return out;
}

/** Split a text block into sentences ending with punctuation [.!?] while keeping punctuation. */
export function splitIntoSentences(text: string): string[] {
  if (!text) return [];
  return splitSentenceChunksLossless(text)
    .map((c) => c.sentence.trim())
    .filter(Boolean);
}

export interface SpokenSentence {
  id: string;
  type: 'heading' | 'sentence' | 'list_item' | 'code';
  startLine: number;
  endLine: number;
  text: string;
  cleanText: string;
  weight: number;
  startTime: number;
  endTime: number;
}

function stripMarkdownSyntax(raw: string): string {
  return raw
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/(\*{1,3}|_{1,3})(.+?)\1/g, '$2')
    .replace(/[*_`\\]/g, '')
    .trim();
}

export function buildSpokenSentenceIndex(
  markdownText: string,
  muted: Set<string>,
  duration: number,
  images?: ParsedImage[],
  codeSummaryExpected = true,
): SpokenSentence[] {
  if (!markdownText) return [];
  const lines = markdownText.split('\n');
  const items: Omit<SpokenSentence, 'startTime' | 'endTime'>[] = [];

  let inCode = false;
  let codeBuffer: string[] = [];
  let codeStart = 1;

  let proseBuffer: string[] = [];
  let proseStart = 1;

  const flushProse = () => {
    if (!proseBuffer.length) return;
    const combined = proseBuffer.join(' ').trim();
    const startL = proseStart;
    const endL = proseStart + proseBuffer.length - 1;
    const bufferLines = proseBuffer.slice();
    proseBuffer = [];

    if (!combined) return;
    const isMuted = bufferLines.some((l) => muted.has(narrationKey(l)));
    const sents = splitIntoSentences(combined);
    sents.forEach((s, idx) => {
      const plain = stripMarkdownSyntax(s);
      if (!plain) return;
      items.push({
        id: `prose-${startL}-${endL}-${idx}`,
        type: 'sentence',
        startLine: startL,
        endLine: endL,
        text: plain,
        cleanText: narrationKey(plain),
        weight: isMuted ? 0 : Math.max(8, plain.length + 4),
      });
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (trimmed.startsWith('```')) {
      flushProse();
      if (!inCode) {
        inCode = true;
        codeStart = lineNum;
        codeBuffer = [rawLine];
      } else {
        inCode = false;
        codeBuffer.push(rawLine);
        const codeLines = codeBuffer.slice();
        codeBuffer = [];
        const isMuted = codeLines.some((l) => muted.has(narrationKey(l)));
        items.push({
          id: `code-${codeStart}-${lineNum}`,
          type: 'code',
          startLine: codeStart,
          endLine: lineNum,
          text: codeLines.join('\n'),
          cleanText: '',
          weight: isMuted ? 0 : codeSummaryExpected ? 175 : 52,
        });
      }
      continue;
    }

    if (inCode) {
      codeBuffer.push(rawLine);
      continue;
    }

    if (!trimmed) {
      flushProse();
      continue;
    }

    if (trimmed.startsWith('#')) {
      flushProse();
      const hText = stripMarkdownSyntax(trimmed.replace(/^#+\s*/, '').trim());
      if (hText) {
        const isMuted = muted.has(narrationKey(trimmed)) || muted.has(narrationKey(hText));
        items.push({
          id: `heading-${lineNum}`,
          type: 'heading',
          startLine: lineNum,
          endLine: lineNum,
          text: hText,
          cleanText: narrationKey(hText),
          weight: isMuted ? 0 : Math.max(12, hText.length + 6),
        });
      }
      continue;
    }

    if (/^[-*+]\s+|\d+\.\s+/.test(trimmed)) {
      flushProse();
      const liStart = lineNum;
      let liEnd = lineNum;
      const firstPart = trimmed.replace(/^[-*+]\s+|\d+\.\s+/, '').trim();
      const rawParts = [trimmed];
      const textParts = firstPart ? [firstPart] : [];
      // Keep indented continuation lines attached to their list item
      while (i + 1 < lines.length) {
        const nextRaw = lines[i + 1];
        const nextTrim = nextRaw.trim();
        if (
          !nextTrim ||
          nextTrim.startsWith('```') ||
          nextTrim.startsWith('#') ||
          /^[-*+]\s+|\d+\.\s+/.test(nextTrim) ||
          !/^[ \t]+\S/.test(nextRaw)
        ) {
          break;
        }
        i += 1;
        liEnd = i + 1;
        rawParts.push(nextTrim);
        textParts.push(nextTrim);
      }
      const liText = textParts.join(' ').trim();
      const fullRaw = rawParts.join(' ').trim();
      const isMuted =
        muted.has(narrationKey(fullRaw)) ||
        muted.has(narrationKey(liText)) ||
        rawParts.some((p) => muted.has(narrationKey(p)));
      const sents = splitIntoSentences(liText);
      sents.forEach((s, idx) => {
        const plain = stripMarkdownSyntax(s);
        if (!plain) return;
        items.push({
          id: `li-${liStart}-${liEnd}-${idx}`,
          type: 'list_item',
          startLine: liStart,
          endLine: liEnd,
          text: plain,
          cleanText: narrationKey(plain),
          weight: isMuted ? 0 : Math.max(8, plain.length + 4),
        });
      });
      continue;
    }

    if (proseBuffer.length === 0) {
      proseStart = lineNum;
    }
    proseBuffer.push(trimmed);
  }

  flushProse();

  // ExtractedTextView strips trailing [Embedded image N: ...] blocks from body,
  // while TTS still speaks them unless muted — reserve their spoken weight at the tail.
  let trailingWeight = 0;
  if (images && images.length > 0) {
    for (const img of images) {
      const markerText = `[Embedded image ${img.index}: ${img.description}]`;
      const isMuted =
        muted.has(narrationKey(markerText)) ||
        muted.has(narrationKey(img.description));
      if (!isMuted) {
        trailingWeight += Math.max(20, img.description.length + 22);
      }
    }
  }

  const totalWeight = items.reduce((sum, it) => sum + it.weight, 0) + trailingWeight;
  let accum = 0;
  return items.map((it) => {
    let start = 0;
    let end = 0;
    if (totalWeight > 0 && duration > 0 && it.weight > 0) {
      start = (accum / totalWeight) * duration;
      accum += it.weight;
      end = (accum / totalWeight) * duration;
    }
    return {
      ...it,
      startTime: start,
      endTime: end,
    };
  });
}

function normalizeTimingText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function timingSimilarity(sentenceNorm: string, spanNorm: string): number {
  if (!sentenceNorm || !spanNorm) return 0;
  if (sentenceNorm === spanNorm) return 1;
  const wordsA = sentenceNorm.split(/\s+/).filter((w) => w.length > 1);
  const wordsB = spanNorm.split(/\s+/).filter((w) => w.length > 1);
  if (wordsA.length === 0 || wordsB.length === 0) return sentenceNorm === spanNorm ? 1 : 0;

  const setB = new Set(wordsB);
  let shared = 0;
  for (const w of wordsA) {
    if (setB.has(w)) shared += 1;
  }
  const minLen = Math.min(wordsA.length, wordsB.length);
  const maxLen = Math.max(wordsA.length, wordsB.length);
  const jaccard = shared / maxLen;
  const ratio = maxLen / Math.max(1, minLen);
  const smallerCov = shared / Math.max(1, minLen);

  // Prevent short headings (e.g. 3 words) from hijacking long sentences (>= 10 words).
  if (ratio <= 2.2 && smallerCov >= 0.72 && shared >= 3) {
    return Math.max(jaccard, 0.72);
  }
  if (sentenceNorm.length >= 16 && spanNorm.length >= 16 && ratio <= 2.0) {
    if (spanNorm.startsWith(sentenceNorm.slice(0, 24)) || sentenceNorm.startsWith(spanNorm.slice(0, 24))) {
      return Math.max(jaccard, 0.75);
    }
  }
  return jaccard;
}

export function expandMultiSentenceTimings(timings: AudioTimingSpan[]): AudioTimingSpan[] {
  const expanded: AudioTimingSpan[] = [];
  for (const span of timings) {
    const raw = (span.text || '').trim();
    if (!raw) continue;
    const parts = splitIntoSentences(raw);
    if (parts.length <= 1) {
      expanded.push(span);
      continue;
    }
    const dur = Math.max(0, span.end - span.start);
    const weights = parts.map((p) => Math.max(6, p.length + 4));
    const totalW = weights.reduce((a, b) => a + b, 0);
    let pos = span.start;
    for (let i = 0; i < parts.length; i += 1) {
      const partEnd =
        i === parts.length - 1
          ? span.end
          : pos + dur * (weights[i] / totalW);
      expanded.push({
        text: parts[i],
        start: Number(pos.toFixed(3)),
        end: Number(partEnd.toFixed(3)),
      });
      pos = partEnd;
    }
  }
  return expanded;
}

export function alignSentencesWithTimings(
  sentences: SpokenSentence[],
  timings: AudioTimingSpan[] | null,
): SpokenSentence[] {
  if (!timings || timings.length === 0 || sentences.length === 0) return sentences;

  const normSpans = expandMultiSentenceTimings(timings).map((t) => ({
    ...t,
    norm: normalizeTimingText(t.text),
  }));

  const matched: Array<{ startTime: number; endTime: number } | null> = sentences.map(() => null);
  let cursor = 0;
  let matchCount = 0;

  for (let idx = 0; idx < sentences.length; idx += 1) {
    const sent = sentences[idx];
    const clean = normalizeTimingText(sent.cleanText);
    if (!clean || sent.weight === 0) continue;

    const limit = Math.min(normSpans.length, cursor + 12);
    let bestIdx = -1;
    let bestScore = 0;

    for (let j = cursor; j < limit; j += 1) {
      const span = normSpans[j];
      if (!span || !span.norm) continue;
      const score = timingSimilarity(clean, span.norm);
      if (score >= 0.55 && score > bestScore) {
        bestScore = score;
        bestIdx = j;
        if (score >= 0.95) break;
      }
    }

    if (bestIdx !== -1) {
      const span = normSpans[bestIdx];
      let endT = span.end;
      let nextCursor = bestIdx + 1;
      // Merge consecutive short Kokoro chunks belonging to this same sentence
      while (nextCursor < Math.min(normSpans.length, bestIdx + 6)) {
        const sub = normSpans[nextCursor];
        if (!sub || !sub.norm || sub.norm.length < 4) break;
        if (clean.includes(sub.norm) || (timingSimilarity(sub.norm, clean) >= 0.45 && sub.norm.length <= clean.length)) {
          endT = Math.max(endT, sub.end);
          nextCursor += 1;
        } else {
          break;
        }
      }
      matched[idx] = { startTime: span.start, endTime: Math.max(span.start, endT) };
      cursor = nextCursor;
      matchCount += 1;
    }
  }

  if (matchCount === 0) return sentences;

  const totalDuration = Math.max(
    sentences[sentences.length - 1]?.endTime ?? 0,
    normSpans[normSpans.length - 1]?.end ?? 0,
  );

  // Fill unmatched intervals monotonically between matched neighbors so skipped
  // headings or muted lines never retain stale global linear overlapping ranges.
  const out = sentences.map((sent) => ({ ...sent, startTime: 0, endTime: 0 }));
  for (let i = 0; i < matched.length; i += 1) {
    const m = matched[i];
    if (m) {
      out[i].startTime = m.startTime;
      out[i].endTime = m.endTime;
    }
  }

  let i = 0;
  while (i < out.length) {
    if (matched[i]) {
      i += 1;
      continue;
    }
    const gapStartIdx = i;
    while (i < out.length && !matched[i]) i += 1;
    const gapEndIdx = i;

    const leftEnd = gapStartIdx > 0 ? out[gapStartIdx - 1].endTime : 0;
    const rightStart = gapEndIdx < out.length ? out[gapEndIdx].startTime : totalDuration;
    const available = Math.max(0, rightStart - leftEnd);
    if (available <= 0.15) continue;

    let gapWeight = 0;
    for (let k = gapStartIdx; k < gapEndIdx; k += 1) {
      if (sentences[k].type !== 'heading' && sentences[k].weight > 0) {
        gapWeight += sentences[k].weight;
      }
    }
    if (gapWeight <= 0) continue;

    let pos = leftEnd;
    for (let k = gapStartIdx; k < gapEndIdx; k += 1) {
      if (sentences[k].type === 'heading' || sentences[k].weight <= 0) continue;
      const slice = (sentences[k].weight / gapWeight) * available;
      out[k].startTime = pos;
      pos += slice;
      out[k].endTime = pos;
    }
  }

  return out;
}

/**
 * Returns the 0-based active word index within `text` based on elapsed playback
 * across `[startTime, endTime]`, clamped to `[0, words.length - 1]`.
 */
export function computeKaraokeWordIndex(
  text: string,
  currentTime: number,
  startTime: number,
  endTime: number,
): number {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return -1;
  const dur = Math.max(0.05, endTime - startTime);
  const progress = Math.max(0, Math.min(0.9999, (currentTime - startTime) / dur));
  return Math.min(words.length - 1, Math.max(0, Math.floor(progress * words.length)));
}

/**
 * Finds the active `SpokenSentence` for `currentTime` without ever snapping back
 * to sentence 0 during inter-sentence / paragraph / chapter silence pauses.
 * Ignores unmatched/muted zero-duration entries (`endTime <= startTime`).
 */
export function findActiveSpokenSentence(
  sentences: SpokenSentence[],
  currentTime: number,
): SpokenSentence | null {
  if (!sentences.length) return null;

  let firstTimed: SpokenSentence | null = null;
  let lastTimed: SpokenSentence | null = null;
  let lastStarted: SpokenSentence | null = null;

  for (let i = 0; i < sentences.length; i += 1) {
    const s = sentences[i]!;
    if (s.endTime <= s.startTime) continue;
    if (!firstTimed) firstTimed = s;
    lastTimed = s;
    if (currentTime >= s.startTime && currentTime < s.endTime) {
      return s;
    }
    if (currentTime >= s.startTime) {
      lastStarted = s;
    }
  }

  if (lastStarted) return lastStarted;
  if (lastTimed && currentTime >= lastTimed.endTime) return lastTimed;
  return firstTimed ?? sentences[0] ?? null;
}

/**
 * Finds the active timing span for `currentTime`, expanding any multi-sentence
 * timing chunks so the floating AudioDock ticker works cleanly outside the reader page.
 */
export function findActiveTimingSpan(
  timings: AudioTimingSpan[] | null | undefined,
  currentTime: number,
): AudioTimingSpan | null {
  if (!timings || timings.length === 0) return null;
  const spans = expandMultiSentenceTimings(timings);
  if (spans.length === 0) return null;

  const exact = spans.find(
    (span) => currentTime >= span.start && currentTime < span.end,
  );
  if (exact) return exact;

  if (currentTime >= spans[spans.length - 1]!.end) {
    return spans[spans.length - 1]!;
  }

  for (let i = spans.length - 1; i >= 0; i -= 1) {
    if (currentTime >= spans[i]!.start) {
      return spans[i]!;
    }
  }

  return spans[0] ?? null;
}
