'use client';

/**
 * The document, with each block mutable for narration — individually via the
 * hover speaker icon, or in bulk via Ctrl/Cmd+Click (non-contiguous),
 * Shift+Click (range), or mouse text highlight selection.
 *
 * Muting changes the audio and nothing else. The text on screen stays whole,
 * the Word download stays whole, and un-muting restores the passage instantly —
 * because it was never removed, only marked.
 *
 * Blocks map back to their source lines through `node.position`, which
 * remark-parse records for every node. The components are built ONCE, at module
 * level, and read what they need from context so React updates them in-place.
 */

import { ExternalLink, ImageIcon, Pencil, Play, Sparkles, Volume2, VolumeX, X } from 'lucide-react';
import {
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { escapeRawHtmlTags } from '@/components/files/MarkdownView';
import dynamic from 'next/dynamic';

const MermaidDiagram = dynamic(
  () => import('@/components/files/MermaidDiagram').then((mod) => mod.MermaidDiagram),
  { ssr: false }
);
import { applyBionicReading } from '@/lib/utils/bionicReading';
import { CodeStudyBlock } from '@/components/files/CodeStudyBlock';
import { usePrefs } from '@/lib/stores/prefs';
import { toast } from 'sonner';
import { useAudioStore } from '@/lib/stores/audio';
import { cn } from '@/lib/utils/cn';
import { audioApi, filesApi } from '@/lib/api/endpoints';
import type { AudioTimingSpan, OutputMode } from '@/types/api';
import {
  computeInlineImagePlacements,
  splitImageText,
  type ParsedImage,
} from '@/lib/utils/parseExtractedText';

/** Matches the backend's `normalise`: compare by words, ignore case and spacing. */
export function narrationKey(line: string): string {
  return line.trim().split(/\s+/).join(' ').toLowerCase();
}

/** Split a text block into sentences ending with punctuation [.!?] while keeping punctuation. */
export function splitIntoSentences(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/[^.!?]+(?:[.!?]+["')\]]?(?=\s+|$)|$)/g);
  if (!matches) return [text];
  return matches.map((s) => s.trim()).filter(Boolean);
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
      items.push({
        id: `prose-${startL}-${endL}-${idx}`,
        type: 'sentence',
        startLine: startL,
        endLine: endL,
        text: plain,
        cleanText: narrationKey(plain),
        weight: isMuted ? 0 : Math.max(15, plain.length + 10),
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
          weight: isMuted ? 0 : 140,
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
          weight: isMuted ? 0 : Math.max(20, hText.length + 16),
        });
      }
      continue;
    }

    if (/^[-*+]\s+|\d+\.\s+/.test(trimmed)) {
      flushProse();
      const liText = trimmed.replace(/^[-*+]\s+|\d+\.\s+/, '').trim();
      const isMuted = muted.has(narrationKey(trimmed)) || muted.has(narrationKey(liText));
      const sents = splitIntoSentences(liText);
      sents.forEach((s, idx) => {
        const plain = stripMarkdownSyntax(s);
        items.push({
          id: `li-${lineNum}-${idx}`,
          type: 'list_item',
          startLine: lineNum,
          endLine: lineNum,
          text: plain,
          cleanText: narrationKey(plain),
          weight: isMuted ? 0 : Math.max(15, plain.length + 12),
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

  const totalWeight = items.reduce((sum, it) => sum + it.weight, 0);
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

function alignSentencesWithTimings(
  sentences: SpokenSentence[],
  timings: AudioTimingSpan[] | null,
): SpokenSentence[] {
  if (!timings || timings.length === 0 || sentences.length === 0) return sentences;

  const normSpans = timings.map((t) => ({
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
        if (clean.includes(sub.norm) || timingSimilarity(sub.norm, clean) >= 0.45 && sub.norm.length <= clean.length) {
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
    const gapEndIdx = i; // first matched after gap (or out.length)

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

interface BlockRange {
  id: string;
  startLine: number;
  endLine: number;
  lines: string[];
}

interface MuteState {
  muted: Set<string>;
  mutedPhrases: Set<string>;
  selectedIds: Set<string>;
  onToggle: (lines: string[], mute: boolean) => void;
  onTogglePhrase?: (phrase: string, mute: boolean) => void;
  onBlockClick: (e: ReactMouseEvent<HTMLDivElement>, range: BlockRange) => void;
  source: string;
  inlineImagesByEndLine: Map<number, ParsedImage[]>;
  activeSentenceClean?: string | null;
  activeSentenceStartLine?: number | null;
  activeSentenceEndLine?: number | null;
  onSeekToBlock?: (range: BlockRange) => void;
  onEditSectionAtLine?: (line: number) => void;
  hasAudio?: boolean;
  fileId?: number;
  canUseAi?: boolean;
}

const MuteContext = createContext<MuteState>({
  muted: new Set(),
  mutedPhrases: new Set(),
  selectedIds: new Set(),
  onToggle: () => {},
  onTogglePhrase: () => {},
  onBlockClick: () => {},
  source: '',
  inlineImagesByEndLine: new Map(),
  activeSentenceClean: null,
  activeSentenceStartLine: null,
  activeSentenceEndLine: null,
  hasAudio: false,
  canUseAi: true,
});

function CodeFenceRenderer({
  className,
  children,
}: {
  className?: string;
  children?: ReactNode;
}) {
  const { fileId, canUseAi } = useContext(MuteContext);
  return (
    <CodeStudyBlock fileId={fileId} className={className} canUseAi={canUseAi}>
      {children}
    </CodeStudyBlock>
  );
}

/**
 * Recursively walk React children and wrap any muted phrase occurrences in an
 * inline interactive muted span with strikethrough and unmute button.
 */
function renderWithMutedPhrases(
  children: ReactNode,
  mutedPhrases: Set<string>,
  onTogglePhrase?: (phrase: string, mute: boolean) => void,
): ReactNode {
  if (!children || mutedPhrases.size === 0) return children;

  if (typeof children === 'string') {
    const text = children;
    const phrases = Array.from(mutedPhrases).filter((p) => p && p.trim().length > 0);
    if (!phrases.length) return children;

    phrases.sort((a, b) => b.length - a.length);
    const escaped = phrases.map((p) => {
      const words = p.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      return words.join('\\s+');
    });
    const regex = new RegExp(`(${escaped.join('|')})`, 'gi');

    const parts = text.split(regex);
    if (parts.length <= 1) return children;

    return parts.map((part, idx) => {
      if (idx % 2 === 1) {
        return (
          <span
            key={idx}
            title="Muted phrase — click to include in audio"
            onClick={(e) => {
              e.stopPropagation();
              onTogglePhrase?.(part, false);
            }}
            className="group/phrase inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-medium text-amber-ink/80 opacity-55 line-through decoration-amber-ink/70 bg-amber-wash/40 cursor-pointer transition-all hover:opacity-100 hover:bg-amber-wash"
          >
            <span>{part}</span>
            <VolumeX className="size-3 text-amber-ink inline-block" aria-hidden="true" />
          </span>
        );
      }
      return part;
    });
  }

  if (Array.isArray(children)) {
    return children.map((child, i) => (
      <span key={i}>
        {renderWithMutedPhrases(child, mutedPhrases, onTogglePhrase)}
      </span>
    ));
  }

  return children;
}

/**
 * Render block contents with soft inline sentence read-along highlighting and
 * phrase muting. Only the currently spoken sentence receives an inline text highlight
 * (no outer border box around the paragraph).
 */
function renderWithMutedPhrasesAndHighlight(
  children: ReactNode,
  mutedPhrases: Set<string>,
  onTogglePhrase: ((phrase: string, mute: boolean) => void) | undefined,
  activeSentenceClean: string | null | undefined,
  isBlockActive: boolean,
): ReactNode {
  if (!children) return children;

  if (typeof children === 'string') {
    const text = children;
    if (isBlockActive && activeSentenceClean) {
      const regex = /([^.!?]+(?:[.!?]+["')\]]?(?=\s+|$)|$))(\s*)/g;
      const chunks: { sentence: string; space: string }[] = [];
      let m: RegExpExecArray | null;
      while ((m = regex.exec(text)) !== null) {
        if (!m[1] && !m[2]) break;
        if (m[1]) {
          chunks.push({ sentence: m[1], space: m[2] || '' });
        }
      }

      if (chunks.length > 0) {
        let hasActiveMatch = false;
        const renderedChunks = chunks.map((chunk, idx) => {
          const chunkClean = narrationKey(chunk.sentence);
          const isMatch =
            chunkClean.length > 3 &&
            (chunkClean === activeSentenceClean ||
              activeSentenceClean.includes(chunkClean) ||
              chunkClean.includes(activeSentenceClean));

          if (isMatch) {
            hasActiveMatch = true;
            return (
              <span key={idx}>
                <mark
                  data-active-sentence="true"
                  className="rounded-xs font-normal transition-all duration-150"
                >
                  {renderWithMutedPhrases(chunk.sentence, mutedPhrases, onTogglePhrase)}
                </mark>
                {chunk.space}
              </span>
            );
          }

          return (
            <span key={idx}>
              {renderWithMutedPhrases(chunk.sentence, mutedPhrases, onTogglePhrase)}
              {chunk.space}
            </span>
          );
        });

        if (hasActiveMatch) {
          return renderedChunks;
        }
      }
    }

    return renderWithMutedPhrases(text, mutedPhrases, onTogglePhrase);
  }

  if (Array.isArray(children)) {
    return children.map((child, i) => (
      <span key={i}>
        {renderWithMutedPhrasesAndHighlight(
          child,
          mutedPhrases,
          onTogglePhrase,
          activeSentenceClean,
          isBlockActive,
        )}
      </span>
    ));
  }

  if (isValidElement<{ children?: ReactNode }>(children)) {
    if (children.type === 'button' || children.type === 'mark') return children;
    const childKids = children.props?.children;
    if (childKids !== undefined) {
      return cloneElement(
        children,
        undefined,
        renderWithMutedPhrasesAndHighlight(
          childKids,
          mutedPhrases,
          onTogglePhrase,
          activeSentenceClean,
          isBlockActive,
        ),
      );
    }
  }

  return children;
}

/** Extract the block range and source lines a rendered AST node came from. */
function getBlockRange(node: unknown, source: string): BlockRange | null {
  const position = (
    node as { position?: { start: { line: number }; end: { line: number } } }
  )?.position;
  if (!position) return null;
  const startLine = position.start.line;
  const endLine = position.end.line;
  const lines = source
    .split('\n')
    .slice(startLine - 1, endLine)
    .filter((l) => l.trim());
  if (!lines.length) return null;
  return {
    id: `${startLine}:${endLine}`,
    startLine,
    endLine,
    lines,
  };
}

function linesFromBlockId(blockId: string, source: string): string[] {
  const [startStr, endStr] = blockId.split(':');
  const start = Number.parseInt(startStr ?? '', 10);
  const end = Number.parseInt(endStr ?? '', 10);
  if (Number.isNaN(start) || Number.isNaN(end)) return [];
  return source
    .split('\n')
    .slice(start - 1, end)
    .filter((l) => l.trim());
}

/**
 * Wrap a block so it can be muted (via hover speaker icon or multi-select),
 * keeping its own element and styling.
 *
 * Notice: We deliberately do NOT put border boxes around blocks during audio playback.
 * Audio read-along highlighting is performed at the sentence level inline.
 */
function mutable(render: (kids: ReactNode) => ReactNode, allowInlineImages = false) {
  return function Block({ children, node }: { children?: ReactNode; node?: unknown }) {
    const {
      muted,
      mutedPhrases,
      selectedIds,
      onToggle,
      onTogglePhrase,
      onBlockClick,
      source,
      inlineImagesByEndLine,
      activeSentenceClean,
      activeSentenceStartLine,
      activeSentenceEndLine,
      onSeekToBlock,
      onEditSectionAtLine,
      hasAudio,
      fileId,
    } = useContext(MuteContext);
    const range = getBlockRange(node, source);

    if (!range) return <>{render(children)}</>;

    const { id, startLine, endLine, lines } = range;
    const isMuted = lines.every((l) => muted.has(narrationKey(l)));
    const isSelected = selectedIds.has(id);
    const isBlockActive = Boolean(
      activeSentenceStartLine !== null &&
        activeSentenceStartLine !== undefined &&
        startLine <= (activeSentenceEndLine ?? activeSentenceStartLine) &&
        endLine >= activeSentenceStartLine,
    );
    const attachedImages = allowInlineImages
      ? inlineImagesByEndLine.get(endLine)
      : undefined;

    const renderedContent = renderWithMutedPhrasesAndHighlight(
      children,
      mutedPhrases,
      onTogglePhrase,
      activeSentenceClean,
      isBlockActive,
    );

    return (
      <>
        <div
          data-mutable-block={id}
          data-start-line={startLine}
          onClick={(e) => onBlockClick(e, range)}
          className={cn(
            'group relative -mx-2 rounded-md px-2 py-0.5 transition-all duration-200',
            isSelected && 'bg-blue-wash/55 ring-2 ring-blue/45',
            !isSelected && 'hover:bg-paper-alt/40',
          )}
        >
          <div
            className={cn(
              'transition-opacity duration-150 pr-14',
              isMuted && 'opacity-45 line-through decoration-muted/60',
            )}
          >
            {render(renderedContent)}
          </div>
          <div className="absolute right-1.5 top-1.5 z-10 flex items-center gap-1">
            {hasAudio && onSeekToBlock && !isMuted && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSeekToBlock(range);
                }}
                aria-label="Listen from here"
                title="Listen from here (Click to seek audio)"
                className={cn(
                  'flex size-7 items-center justify-center rounded-md border text-muted transition-all duration-150',
                  'border-line/70 bg-paper shadow-2xs hover:border-amber-400 hover:bg-amber-50 hover:text-amber-700 hover:scale-105',
                  isBlockActive
                    ? 'opacity-100 border-amber-500/50 bg-amber-100/70 text-amber-700 font-bold'
                    : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                )}
              >
                <Play className="size-3 fill-current" aria-hidden="true" />
              </button>
            )}
            {onEditSectionAtLine && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onEditSectionAtLine(startLine);
                }}
                aria-label="Quick edit this section"
                title="Quick edit this section in place"
                className={cn(
                  'flex size-7 items-center justify-center rounded-md border text-muted transition-all duration-150',
                  'border-line/70 bg-paper shadow-2xs hover:border-blue hover:bg-blue-wash hover:text-blue-ink hover:scale-105',
                  'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                )}
              >
                <Pencil className="size-3" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggle(lines, !isMuted);
              }}
              aria-pressed={isMuted}
              aria-label={
                isMuted ? 'Include this when reading aloud' : 'Skip this when reading aloud'
              }
              title={
                isMuted
                  ? 'Muted for audio — click to include (or Ctrl+Click to multi-select)'
                  : 'Click to skip when reading aloud (or Ctrl+Click to multi-select)'
              }
              className={cn(
                'flex size-7 items-center justify-center rounded-md border text-muted transition-all duration-150',
                'border-line/70 bg-paper shadow-2xs hover:border-line hover:bg-paper-alt hover:text-ink hover:scale-105',
                'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                (isMuted || isSelected) &&
                  'opacity-100 border-blue/40 bg-blue-wash text-blue-ink font-semibold',
              )}
            >
              {isMuted ? (
                <VolumeX className="size-3.5" aria-hidden="true" />
              ) : (
                <Volume2 className="size-3.5" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
        {attachedImages && (
          <div className="my-5 flex flex-col gap-4">
            {attachedImages.map((img) => (
              <InlineDiagramCard key={img.index} image={img} fileId={fileId} />
            ))}
          </div>
        )}
      </>
    );
  };
}

/**
 * Interactive inline visual diagram card placed directly beneath the paragraph
 * that introduces it. Renders both the authentic high-resolution image and the
 * AI visual analysis in an integrated, responsive study container.
 */
function InlineDiagramCard({
  image,
  fileId,
}: {
  image: ParsedImage;
  fileId?: number;
}) {
  const { prose, imageText } = splitImageText(image.description);
  const [collapsed, setCollapsed] = useState(false);

  return (
    <div
      id={`diagram-inline-${image.index}`}
      data-visual-card="true"
      className="w-full rounded-xl border-[1.5px] border-blue/25 bg-blue-wash/15 p-4 text-xs text-ink shadow-xs transition-all hover:border-blue/40 scroll-mt-28"
    >
      <div className="flex items-center justify-between border-b border-line pb-2.5">
        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1.5 font-bold text-ink">
            <ImageIcon className="size-4 text-blue" aria-hidden="true" />
            <span>Diagram / Image {image.index}</span>
          </span>
          <span className="rounded-full bg-blue-wash px-2 py-0.5 text-[10px] font-semibold text-blue-ink border border-blue/20">
            Inline Visual &amp; Analysis
          </span>
        </div>
        <div className="flex items-center gap-2">
          {fileId && (
            <a
              href={filesApi.embeddedImageUrl(fileId, `img_${image.index}.png`)}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden sm:inline-flex items-center gap-1 text-[11px] font-semibold text-blue hover:underline"
              title="Open full size image in new tab"
            >
              <ExternalLink className="size-3" />
              <span>Full Size</span>
            </a>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            className="text-caption font-semibold text-muted hover:text-ink transition-colors"
          >
            {collapsed ? 'Show' : 'Hide'}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="mt-3.5 grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
          {/* Authentic Extracted Diagram Image */}
          {fileId ? (
            <div className="group relative flex min-h-[180px] max-h-[340px] items-center justify-center overflow-hidden rounded-lg border border-line bg-card p-3 shadow-2xs">
              <img
                src={filesApi.embeddedImageUrl(fileId, `img_${image.index}.png`)}
                alt={`Extracted visual ${image.index}`}
                className="h-auto max-h-[310px] w-auto max-w-full rounded object-contain transition-transform group-hover:scale-[1.02]"
                onError={(e) => {
                  const target = e.currentTarget;
                  if (!target.dataset.triedJpeg) {
                    target.dataset.triedJpeg = 'true';
                    target.src = filesApi.embeddedImageUrl(fileId, `img_${image.index}.jpeg`);
                  } else if (!target.dataset.triedJpg) {
                    target.dataset.triedJpg = 'true';
                    target.src = filesApi.embeddedImageUrl(fileId, `img_${image.index}.jpg`);
                  }
                }}
              />
              <a
                href={filesApi.embeddedImageUrl(fileId, `img_${image.index}.png`)}
                target="_blank"
                rel="noopener noreferrer"
                className="absolute bottom-2 right-2 flex items-center gap-1 rounded bg-ink/75 px-2 py-1 text-[10px] font-medium text-white opacity-0 backdrop-blur transition-opacity group-hover:opacity-100 shadow-sm"
                title="Open full size in new tab"
              >
                <ExternalLink className="size-3" />
                <span>View full</span>
              </a>
            </div>
          ) : (
            <div className="flex h-36 items-center justify-center rounded-lg border border-line bg-paper text-muted">
              <span className="text-[11px]">Visual source mapped</span>
            </div>
          )}

          {/* AI Visual Analysis & Diagram Text */}
          <div className="flex flex-col justify-center space-y-2.5">
            {prose && (
              <div className="rounded-lg border border-line/60 bg-card p-3.5 shadow-2xs">
                <span className="text-[10px] font-bold uppercase tracking-wider text-muted flex items-center gap-1">
                  <Sparkles className="size-3 text-sunny" />
                  <span>AI Visual Analysis:</span>
                </span>
                <p className="mt-1.5 text-xs leading-relaxed text-ink/90">
                  {prose}
                </p>
              </div>
            )}

            {imageText && (
              <div className="rounded-lg border border-line/60 bg-card p-3 shadow-2xs">
                <span className="text-[10px] font-bold uppercase tracking-wider text-muted">
                  Text Inside Diagram:
                </span>
                <p className="mt-1 font-mono text-[11px] text-muted">
                  “{imageText}”
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// Built once at module scope.
const COMPONENTS = {
  h1: mutable(
    (k) => (
      <h2 className="mt-6 mb-2 text-lg font-semibold text-ink first:mt-0">{k}</h2>
    ),
    true,
  ),
  h2: mutable(
    (k) => (
      <h2 className="mt-6 mb-2 text-lg font-semibold text-ink first:mt-0">{k}</h2>
    ),
    true,
  ),
  h3: mutable(
    (k) => (
      <h3 className="mt-5 mb-2 text-base font-semibold text-ink first:mt-0">{k}</h3>
    ),
    true,
  ),
  h4: mutable(
    (k) => (
      <h4 className="mt-4 mb-1 text-base font-medium text-ink first:mt-0">{k}</h4>
    ),
    true,
  ),
  p: mutable((k) => <p className="mt-3 first:mt-0">{k}</p>, true),
  ul: ({ children }: { children?: ReactNode }) => (
    <ul className="mt-3 list-disc space-y-1.5 pl-5 first:mt-0">{children}</ul>
  ),
  ol: ({ children }: { children?: ReactNode }) => (
    <ol className="mt-3 list-decimal space-y-1.5 pl-5 first:mt-0">{children}</ol>
  ),
  li: mutable((k) => <li className="pl-1">{k}</li>, true),
  blockquote: mutable((k) => (
    <blockquote className="mt-3 border-l-2 border-line pl-4 text-muted">{k}</blockquote>
  )),
  strong: ({ children }: { children?: ReactNode }) => (
    <strong className="font-semibold text-ink">{children}</strong>
  ),
  em: ({ children }: { children?: ReactNode }) => <em className="italic">{children}</em>,
  pre: mutable((k) => (
    <div className="mt-3 rounded-lg border border-line bg-paper-alt/80 p-3.5 text-xs leading-relaxed text-ink shadow-sm whitespace-normal">
      {k}
    </div>
  )),
  code: ({ className, children }: { className?: string; children?: ReactNode }) => {
    const isBlock = Boolean(className) || (typeof children === 'string' && children.includes('\n'));
    const isMermaid = className === 'language-mermaid' || (typeof children === 'string' && children.trim().startsWith('graph ') || children?.toString().trim().startsWith('flowchart '));
    
    if (isMermaid && typeof children === 'string') {
      return (
        <div className="my-5">
          <MermaidDiagram code={children.trim()} />
        </div>
      );
    }

    if (isBlock) {
      return <CodeFenceRenderer className={className}>{children}</CodeFenceRenderer>;
    }
    return (
      <code className="rounded bg-paper-alt px-1.5 py-0.5 font-mono text-[0.88em] text-ink">
        {children}
      </code>
    );
  },
  hr: () => <hr className="my-6 border-line" />,
  a: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  table: ({ children }: { children?: ReactNode }) => (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  th: ({ children }: { children?: ReactNode }) => (
    <th className="border border-line bg-paper-alt px-3 py-1.5 text-left font-semibold">
      {children}
    </th>
  ),
  td: ({ children }: { children?: ReactNode }) => (
    <td className="border border-line px-3 py-1.5 align-top">{children}</td>
  ),
};

export function MutableMarkdown({
  children,
  muted,
  mutedPhrases = new Set(),
  onToggle,
  onTogglePhrase,
  images,
  fileId,
  activeMode,
  hasAudio = false,
  canUseAi = true,
  onEditSectionAtLine,
}: {
  children: string;
  muted: Set<string>;
  mutedPhrases?: Set<string>;
  /** Given the block's source lines and whether they should now be muted. */
  onToggle: (lines: string[], mute: boolean) => void;
  /** Given a specific sub-sentence phrase and whether it should now be muted. */
  onTogglePhrase?: (phrase: string, mute: boolean) => void;
  /** Optional parsed embedded images to display inline where diagrams appear. */
  images?: ParsedImage[];
  fileId?: number;
  /** Current document tab mode, used to scope audio read-along highlighting. */
  activeMode?: OutputMode;
  hasAudio?: boolean;
  /** Whether Tier A/B AI study actions (code explain/flowchart) are enabled. */
  canUseAi?: boolean;
  /** Trigger in-place Per-Section Quick Edit for the section containing `line`. */
  onEditSectionAtLine?: (line: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const { readingMode } = usePrefs();
  const { track, isPlaying, currentTime, duration, seekTo, setPlaying } = useAudioStore();

  const isCurrentTrack = Boolean(
    track &&
      (fileId === undefined || track.fileId === fileId) &&
      (!activeMode || track.mode === activeMode),
  );
  const activeDuration = duration > 0 ? duration : (track?.durationSeconds ?? 0);
  const timingKey = isCurrentTrack && fileId && track?.mode ? `${fileId}:${track.mode}` : null;
  const [timingState, setTimingState] = useState<{
    key: string;
    timings: AudioTimingSpan[];
  } | null>(null);
  const serverTimings = timingState && timingState.key === timingKey ? timingState.timings : null;

  useEffect(() => {
    if (!timingKey || !fileId || !track?.mode) {
      return;
    }
    let active = true;
    audioApi
      .timings(fileId, track.mode)
      .then((res) => {
        if (active && res.timings?.length) {
          setTimingState({ key: timingKey, timings: res.timings });
        } else if (active) {
          setTimingState(null);
        }
      })
      .catch(() => {
        if (active) setTimingState(null);
      });
    return () => {
      active = false;
    };
  }, [timingKey, fileId, track?.mode]);

  // High-precision sentence index aligned with Kokoro frame timings when available
  const spokenSentences = useMemo(() => {
    const base = buildSpokenSentenceIndex(children, muted, activeDuration);
    return alignSentencesWithTimings(base, serverTimings);
  }, [children, muted, activeDuration, serverTimings]);

  const activeSentence = useMemo<SpokenSentence | null>(() => {
    if (!isCurrentTrack || !isPlaying || activeDuration <= 0 || spokenSentences.length === 0) {
      return null;
    }
    return (
      spokenSentences.find(
        (s) => currentTime >= s.startTime && currentTime < s.endTime,
      ) ?? (currentTime >= activeDuration ? spokenSentences[spokenSentences.length - 1] : null)
    );
  }, [isCurrentTrack, isPlaying, activeDuration, spokenSentences, currentTime]);

  const lastScrolledIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeSentence) {
      lastScrolledIdRef.current = null;
      return;
    }
    if (activeSentence.id === lastScrolledIdRef.current || !containerRef.current) return;
    lastScrolledIdRef.current = activeSentence.id;
    const rafId = requestAnimationFrame(() => {
      const mark = containerRef.current?.querySelector<HTMLElement>(
        '[data-active-sentence="true"]',
      );
      if (mark) {
        mark.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } else {
        const blockEl = containerRef.current?.querySelector<HTMLElement>(
          `[data-start-line="${activeSentence.startLine}"]`,
        );
        if (blockEl) {
          blockEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [activeSentence]);

  const onSeekToBlock = useCallback(
    (range: BlockRange) => {
      if (
        track &&
        (fileId === undefined || track.fileId === fileId) &&
        (!activeMode || track.mode === activeMode)
      ) {
        const target = spokenSentences.find(
          (s) => s.startLine >= range.startLine || s.endLine >= range.startLine,
        );
        if (target) {
          seekTo(target.startTime);
          if (!isPlaying) setPlaying(true);
        }
        return;
      }

      // If full neural audio is not loaded, provide instant spoken audio preview of this passage:
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        const activeLines = range.lines.filter((l) => !muted.has(narrationKey(l))).join(' ');
        if (activeLines.trim()) {
          window.speechSynthesis.cancel();
          const utterance = new SpeechSynthesisUtterance(activeLines);
          utterance.rate = 1.0;
          utterance.pitch = 1.0;
          window.speechSynthesis.speak(utterance);
          toast.info(
            'Playing section preview. Click "Listen" in the top bar to generate full neural audio for the entire document.',
            { duration: 4000 },
          );
          return;
        }
      }

      toast.info('Click "Listen" in the top bar to generate full audio narration for this document.');
    },
    [track, fileId, activeMode, spokenSentences, seekTo, isPlaying, setPlaying, muted],
  );

  const lastClickedLineRef = useRef<number | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Escape raw HTML tag examples while preserving exact 1-to-1 line numbering.
  const safeMarkdown = useMemo(() => {
    const text = escapeRawHtmlTags(children);
    return readingMode === 'bionic' ? applyBionicReading(text) : text;
  }, [children, readingMode]);

  const inlineImagesByEndLine = useMemo(
    () => computeInlineImagePlacements(children, images),
    [children, images],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && selectedIds.size > 0) {
        setSelectedIds(new Set());
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedIds.size]);

  const onBlockClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>, range: BlockRange) => {
      // Ctrl+Click or Cmd+Click toggles non-contiguous block selection
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        lastClickedLineRef.current = range.startLine;
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(range.id)) next.delete(range.id);
          else next.add(range.id);
          return next;
        });
        return;
      }

      // Shift+Click selects a contiguous range of blocks from the last clicked block
      if (e.shiftKey && lastClickedLineRef.current !== null && containerRef.current) {
        e.preventDefault();
        e.stopPropagation();
        const low = Math.min(lastClickedLineRef.current, range.startLine);
        const high = Math.max(lastClickedLineRef.current, range.startLine);
        const nodes = containerRef.current.querySelectorAll<HTMLElement>(
          '[data-mutable-block]',
        );
        setSelectedIds((prev) => {
          const next = new Set(prev);
          nodes.forEach((el) => {
            const id = el.dataset.mutableBlock;
            const line = Number.parseInt(el.dataset.startLine ?? '', 10);
            if (id && !Number.isNaN(line) && line >= low && line <= high) {
              next.add(id);
            }
          });
          return next;
        });
      }
    },
    [],
  );

  const [selectedPhrase, setSelectedPhrase] = useState<string | null>(null);
  const [floatingPos, setFloatingPos] = useState<{ top: number; left: number } | null>(null);

  // Mouse text selection: supports selecting phrases within a line or multiple blocks
  const handleMouseUp = useCallback(() => {
    if (typeof window === 'undefined' || !containerRef.current) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) {
      setSelectedPhrase(null);
      setFloatingPos(null);
      return;
    }
    if (sel.rangeCount === 0) return;

    const domRange = sel.getRangeAt(0);
    if (!containerRef.current.contains(domRange.commonAncestorContainer)) {
      setSelectedPhrase(null);
      setFloatingPos(null);
      return;
    }

    const phrase = sel.toString().trim();
    const nodes = containerRef.current.querySelectorAll<HTMLElement>(
      '[data-mutable-block]',
    );
    const matched: string[] = [];
    nodes.forEach((el) => {
      if (el.querySelector('[data-mutable-block]')) return;
      const id = el.dataset.mutableBlock;
      if (id && domRange.intersectsNode(el)) {
        matched.push(id);
      }
    });

    if (matched.length <= 1 && phrase.length > 0 && phrase.length < 300) {
      setSelectedPhrase(phrase);
      const rect = domRange.getBoundingClientRect();
      const containerRect = containerRef.current.getBoundingClientRect();
      setFloatingPos({
        top: Math.max(0, rect.top - containerRect.top - 40),
        left: Math.max(20, rect.left - containerRect.left + rect.width / 2),
      });
    } else if (matched.length > 1) {
      setSelectedPhrase(null);
      setFloatingPos(null);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of matched) next.add(id);
        return next;
      });
    }
  }, []);

  const selectedStats = useMemo(() => {
    const allLines: string[] = [];
    let mutedBlocks = 0;
    let unmutedBlocks = 0;
    for (const id of selectedIds) {
      const bLines = linesFromBlockId(id, children);
      if (!bLines.length) continue;
      for (const l of bLines) allLines.push(l);
      const blockMuted = bLines.every((l) => muted.has(narrationKey(l)));
      if (blockMuted) mutedBlocks += 1;
      else unmutedBlocks += 1;
    }
    return {
      lines: allLines,
      count: selectedIds.size,
      hasMuted: mutedBlocks > 0,
      hasUnmuted: unmutedBlocks > 0,
    };
  }, [selectedIds, children, muted]);

  const handleBatchMute = useCallback(
    (mute: boolean) => {
      if (!selectedStats.lines.length) return;
      onToggle(selectedStats.lines, mute);
      setSelectedIds(new Set());
      if (typeof window !== 'undefined') {
        window.getSelection()?.removeAllRanges();
      }
    },
    [onToggle, selectedStats.lines],
  );

  const value = useMemo(
    () => ({
      muted,
      mutedPhrases,
      selectedIds,
      onToggle,
      onTogglePhrase,
      onBlockClick,
      source: children,
      inlineImagesByEndLine,
      activeSentenceClean: activeSentence?.cleanText ?? null,
      activeSentenceStartLine: activeSentence?.startLine ?? null,
      activeSentenceEndLine: activeSentence?.endLine ?? null,
      onSeekToBlock,
      onEditSectionAtLine,
      hasAudio: Boolean(hasAudio || (track && (fileId === undefined || track.fileId === fileId))),
      fileId,
      canUseAi,
    }),
    [
      muted,
      mutedPhrases,
      selectedIds,
      onToggle,
      onTogglePhrase,
      onBlockClick,
      children,
      inlineImagesByEndLine,
      activeSentence,
      onSeekToBlock,
      onEditSectionAtLine,
      hasAudio,
      track,
      fileId,
      canUseAi,
    ],
  );

  return (
    <MuteContext.Provider value={value}>
      {(muted.size > 0 || mutedPhrases.size > 0) && (
        <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-line bg-paper-alt px-3 py-1 text-caption text-muted animate-rise">
          {muted.size > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-blue-wash px-2.5 py-0.5 font-semibold text-blue-ink">
              <VolumeX className="size-3" aria-hidden="true" />
              {muted.size} {muted.size === 1 ? 'line' : 'lines'}
            </span>
          )}
          {mutedPhrases.size > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-wash px-2.5 py-0.5 font-semibold text-amber-ink">
              <VolumeX className="size-3" aria-hidden="true" />
              {mutedPhrases.size} {mutedPhrases.size === 1 ? 'phrase' : 'phrases'}
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              if (muted.size > 0) onToggle(Array.from(muted), false);
              if (mutedPhrases.size > 0 && onTogglePhrase) {
                for (const p of mutedPhrases) onTogglePhrase(p, false);
              }
            }}
            className="ml-1 font-semibold text-blue-ink underline-offset-2 hover:underline"
          >
            Unmute all
          </button>
        </div>
      )}

      <div
        ref={containerRef}
        onMouseUp={handleMouseUp}
        className="relative reading-column w-full max-w-none pl-2"
      >
        {selectedPhrase && floatingPos && (
          <div
            style={{ top: `${floatingPos.top}px`, left: `${floatingPos.left}px` }}
            className="absolute -translate-x-1/2 z-30 flex items-center gap-1.5 rounded-full border border-line bg-paper/95 px-3 py-1 shadow-md backdrop-blur-xs animate-rise"
          >
            <span className="text-caption font-semibold text-muted max-w-[140px] truncate">
              “{selectedPhrase}”
            </span>
            <button
              type="button"
              onClick={() => {
                if (onTogglePhrase) onTogglePhrase(selectedPhrase, true);
                setSelectedPhrase(null);
                setFloatingPos(null);
                if (typeof window !== 'undefined') {
                  window.getSelection()?.removeAllRanges();
                }
              }}
              className="inline-flex items-center gap-1 rounded-full bg-amber-wash px-2 py-0.5 text-[11px] font-semibold text-amber-ink hover:brightness-95 transition-all"
            >
              <VolumeX className="size-3" aria-hidden="true" />
              Mute phrase
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedPhrase(null);
                setFloatingPos(null);
              }}
              className="text-muted hover:text-ink p-0.5"
              aria-label="Dismiss"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </div>
        )}

        <Markdown
          remarkPlugins={[remarkGfm]}
          components={COMPONENTS}
        >
          {safeMarkdown}
        </Markdown>

        {selectedIds.size > 0 && (
          <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 rounded-full border border-line bg-paper/95 px-4 py-2 shadow-lg backdrop-blur-sm animate-rise">
            <span className="text-caption font-semibold text-ink">
              {selectedIds.size} {selectedIds.size === 1 ? 'block' : 'blocks'} selected
            </span>
            <div className="h-4 w-px bg-line" aria-hidden="true" />
            {selectedStats.hasUnmuted && (
              <button
                type="button"
                onClick={() => handleBatchMute(true)}
                className="inline-flex items-center gap-1.5 rounded-full bg-blue-wash px-3 py-1 text-caption font-semibold text-blue-ink hover:brightness-95 transition-all"
              >
                <VolumeX className="size-3.5" aria-hidden="true" />
                Mute selected
              </button>
            )}
            {selectedStats.hasMuted && (
              <button
                type="button"
                onClick={() => handleBatchMute(false)}
                className="inline-flex items-center gap-1.5 rounded-full bg-paper-alt px-3 py-1 text-caption font-semibold text-ink hover:bg-paper transition-all border border-line"
              >
                <Volume2 className="size-3.5" aria-hidden="true" />
                Unmute selected
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="text-caption text-muted hover:text-ink"
              aria-label="Clear selection"
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </MuteContext.Provider>
  );
}
