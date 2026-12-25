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

import {
  Check,
  Copy,
  ExternalLink,
  ImageIcon,
  Pencil,
  Play,
  Sparkles,
  StickyNote,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  cloneElement,
  createContext,
  Fragment,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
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
import { resolveDocumentArchetype } from '@/lib/utils/documentArchetype';
import {
  formatLinkTooltip,
  linkifyDocumentMarkdown,
  normalizeExternalHref,
  openExternalLink,
} from '@/lib/utils/documentLinks';
import { CodeStudyBlock } from '@/components/files/CodeStudyBlock';
import type { CodeBlockRange } from '@/lib/utils/codeBlockMerge';
import { usePrefs } from '@/lib/stores/prefs';
import { toast } from 'sonner';
import { useAudioStore } from '@/lib/stores/audio';
import { cn } from '@/lib/utils/cn';
import { audioApi, filesApi } from '@/lib/api/endpoints';
import { useMediaToken } from '@/lib/api/mediaToken';
import {
  findHighlightSpans,
  isSavedStudyNote,
  NOTE_COLOR_META,
  NOTE_COLORS,
  resolveAnchoredHighlightLines,
  selectHighlightsForBlock,
  type HighlightSpan,
} from '@/lib/utils/studyHighlights';
import {
  copyFormattedForWord,
  copySelectionForWord,
} from '@/lib/utils/wordClipboard';
import type { AudioTimingSpan, NoteColor, OutputMode, StudyNote } from '@/types/api';
import {
  computeInlineImagePlacements,
  splitImageText,
  type ImagePlacementAnchor,
  type ParsedImage,
} from '@/lib/utils/parseExtractedText';

import {
  alignSentencesWithTimings,
  buildSpokenSentenceIndex,
  narrationKey,
  splitSentenceChunksLossless,
  type SpokenSentence,
} from '@/lib/utils/readAlongSync';

export {
  alignSentencesWithTimings,
  buildSpokenSentenceIndex,
  narrationKey,
  splitIntoSentences,
  type SpokenSentence,
} from '@/lib/utils/readAlongSync';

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
  highlights: StudyNote[];
  anchoredHighlightIds: Set<string> | Map<string, number>;
  onSelectHighlightSpan?: (note: StudyNote, anchorEl: HTMLElement) => void;
  onToggle: (lines: string[], mute: boolean) => void;
  onTogglePhrase?: (phrase: string, mute: boolean) => void;
  onBlockClick: (e: ReactMouseEvent<HTMLElement>, range: BlockRange) => void;
  source: string;
  inlineImagesByEndLine: Map<number, ParsedImage[]>;
  imageNameByIndex?: Map<number, string>;
  activeSentenceClean?: string | null;
  activeSentenceStartLine?: number | null;
  activeSentenceEndLine?: number | null;
  onSeekToBlock?: (range: BlockRange) => void;
  onEditSectionAtLine?: (line: number) => void;
  hasAudio?: boolean;
  fileId?: number;
  canUseAi?: boolean;
  onMergeCodeBlocks?: (
    source: CodeBlockRange,
    target: CodeBlockRange,
    position: 'before' | 'after',
  ) => Promise<void> | void;
}

const CurrentBlockRangeContext = createContext<CodeBlockRange | null>(null);

interface ActiveSentenceSnapshot {
  cleanText: string;
  startLine: number;
  endLine: number;
}

/**
 * Isolated external subscription bus for audio read-along highlighting (A4).
 * Decouples per-tick `currentTime` updates from `MuteContext` so only the 2
 * blocks whose active highlight changes re-render instead of all 1,200+ blocks.
 */
class ReadAlongHighlightBus {
  private snap: ActiveSentenceSnapshot | null = null;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  setSnapshot(next: ActiveSentenceSnapshot | null): void {
    const prev = this.snap;
    if (
      prev === next ||
      (prev &&
        next &&
        prev.cleanText === next.cleanText &&
        prev.startLine === next.startLine &&
        prev.endLine === next.endLine)
    ) {
      return;
    }
    this.snap = next;
    for (const l of this.listeners) l();
  }

  getForRange(startLine: number, endLine: number): string | null {
    const s = this.snap;
    if (!s) return null;
    if (startLine <= s.endLine && endLine >= s.startLine) {
      return s.cleanText;
    }
    return null;
  }

  getStartLine(): number | null {
    return this.snap?.startLine ?? null;
  }

  getSnapshot(): ActiveSentenceSnapshot | null {
    return this.snap;
  }
}

const DEFAULT_READ_ALONG_BUS = new ReadAlongHighlightBus();
const ReadAlongBusContext = createContext<ReadAlongHighlightBus>(DEFAULT_READ_ALONG_BUS);

/**
 * Headless tracker that subscribes to `useAudioStore(s => s.currentTime)` in
 * isolation so `MutableMarkdown` never re-renders on audio playback ticks (A4).
 */
function ReadAlongTracker({
  bus,
  isCurrentTrack,
  activeDuration,
  spokenSentences,
  fileId,
  mode,
}: {
  bus: ReadAlongHighlightBus;
  isCurrentTrack: boolean;
  activeDuration: number;
  spokenSentences: SpokenSentence[];
  fileId?: number;
  mode?: OutputMode;
}) {
  const currentTime = useAudioStore((s) => s.currentTime);
  const setActiveSentence = useAudioStore((s) => s.setActiveSentence);

  const currentTrackSentence = useMemo<SpokenSentence | null>(() => {
    if (!isCurrentTrack || activeDuration <= 0 || spokenSentences.length === 0) {
      return null;
    }
    return (
      spokenSentences.find(
        (s) => currentTime >= s.startTime && currentTime < s.endTime,
      ) ??
      (currentTime >= activeDuration
        ? spokenSentences[spokenSentences.length - 1]
        : (spokenSentences[0] ?? null))
    );
  }, [isCurrentTrack, activeDuration, spokenSentences, currentTime]);

  useEffect(() => {
    if (!currentTrackSentence) {
      bus.setSnapshot(null);
      return;
    }
    bus.setSnapshot({
      cleanText: currentTrackSentence.cleanText,
      startLine: currentTrackSentence.startLine,
      endLine: currentTrackSentence.endLine,
    });
    if (isCurrentTrack && fileId !== undefined && mode) {
      setActiveSentence({
        fileId,
        mode,
        text: currentTrackSentence.text,
        startTime: currentTrackSentence.startTime,
        endTime: currentTrackSentence.endTime,
        startLine: currentTrackSentence.startLine,
      });
    }
  }, [bus, currentTrackSentence, isCurrentTrack, fileId, mode, setActiveSentence]);

  return null;
}

const MemoizedMarkdown = memo(function MemoizedMarkdown({
  markdown,
}: {
  markdown: string;
}) {
  return (
    <Markdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
      {markdown}
    </Markdown>
  );
});

const MuteContext = createContext<MuteState>({
  muted: new Set(),
  mutedPhrases: new Set(),
  selectedIds: new Set(),
  highlights: [],
  anchoredHighlightIds: new Set(),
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
  const { fileId, canUseAi, onMergeCodeBlocks } = useContext(MuteContext);
  const blockRange = useContext(CurrentBlockRangeContext) ?? undefined;
  return (
    <CodeStudyBlock
      fileId={fileId}
      className={className}
      canUseAi={canUseAi}
      blockRange={blockRange}
      onMergeCodeBlocks={onMergeCodeBlocks}
    >
      {children}
    </CodeStudyBlock>
  );
}

function renderPlainWithMutedPhrases(
  text: string,
  mutedPhrases: Set<string>,
  onTogglePhrase?: (phrase: string, mute: boolean) => void,
): ReactNode {
  if (!text || mutedPhrases.size === 0) return text;
  const phrases = Array.from(mutedPhrases).filter((p) => p && p.trim().length > 0);
  if (!phrases.length) return text;

  phrases.sort((a, b) => b.length - a.length);
  const escaped = phrases.map((p) => {
    const words = p.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return words.join('\\s+');
  });
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');

  const parts = text.split(regex);
  if (parts.length <= 1) return text;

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

/**
 * Recursively walk React children and wrap any muted phrase occurrences.
 */
function renderWithMutedPhrases(
  children: ReactNode,
  mutedPhrases: Set<string>,
  onTogglePhrase?: (phrase: string, mute: boolean) => void,
): ReactNode {
  if (!children || mutedPhrases.size === 0) return children;

  if (typeof children === 'string') {
    return renderPlainWithMutedPhrases(children, mutedPhrases, onTogglePhrase);
  }

  if (Array.isArray(children)) {
    return children.map((child, i) => (
      <Fragment key={i}>
        {renderWithMutedPhrases(child, mutedPhrases, onTogglePhrase)}
      </Fragment>
    ));
  }

  if (isValidElement<{ children?: ReactNode }>(children)) {
    if (children.type === 'button' || children.type === CodeFenceRenderer || children.type === MermaidDiagram) {
      return children;
    }
    const childKids = children.props?.children;
    if (childKids !== undefined) {
      return cloneElement(
        children,
        undefined,
        renderWithMutedPhrases(childKids, mutedPhrases, onTogglePhrase),
      );
    }
  }

  return children;
}

function isOpaqueHighlightElement(node: ReactNode): boolean {
  if (!isValidElement<{ children?: ReactNode }>(node)) return false;
  const props = node.props as Record<string, unknown> | undefined;
  if (props && 'data-highlight-id' in props && props['data-highlight-id']) return true;
  if (node.type === 'button' || node.type === 'pre') return true;
  if (node.type === CodeFenceRenderer || node.type === MermaidDiagram) return true;
  if (
    typeof node.type === 'function' &&
    Boolean((node.type as { __isMutableBlock?: boolean }).__isMutableBlock)
  ) {
    return true;
  }
  return false;
}

/**
 * Walk an already-built block React tree (which may mix strings, <strong>, <em>,
 * <code>, and read-along <mark> elements) and apply saved study highlights across
 * element boundaries cleanly.
 */
function applyHighlightsToReactTree(
  node: ReactNode,
  highlights: StudyNote[],
  onSelectHighlightSpan?: (note: StudyNote, anchorEl: HTMLElement) => void,
  allowLineParts = false,
): ReactNode {
  if (!node || highlights.length === 0) return node;

  const chunks: string[] = [];
  const collectText = (curr: ReactNode): void => {
    if (curr === null || curr === undefined || typeof curr === 'boolean') return;
    if (typeof curr === 'string' || typeof curr === 'number') {
      chunks.push(String(curr));
      return;
    }
    if (Array.isArray(curr)) {
      for (const item of curr) collectText(item);
      return;
    }
    if (isValidElement<{ children?: ReactNode }>(curr)) {
      if (isOpaqueHighlightElement(curr)) {
        chunks.push('\u0000');
        return;
      }
      if (curr.props?.children !== undefined) {
        collectText(curr.props.children);
      }
    }
  };
  collectText(node);

  const fullText = chunks.join('');
  if (!fullText) return node;

  const spans: HighlightSpan<StudyNote>[] = findHighlightSpans(fullText, highlights, {
    allowLineParts,
  });
  if (spans.length === 0) return node;

  let offset = 0;
  let spanIdx = 0;
  let keyCounter = 0;

  const transformNode = (curr: ReactNode): ReactNode => {
    if (curr === null || curr === undefined || typeof curr === 'boolean') return curr;
    if (typeof curr === 'string' || typeof curr === 'number') {
      const text = String(curr);
      const nodeStart = offset;
      const nodeEnd = offset + text.length;
      offset = nodeEnd;

      while (spanIdx < spans.length && spans[spanIdx].end <= nodeStart) {
        spanIdx += 1;
      }
      if (spanIdx >= spans.length || spans[spanIdx].start >= nodeEnd) {
        return curr;
      }

      const parts: ReactNode[] = [];
      let localPos = 0;
      let tempIdx = spanIdx;
      while (tempIdx < spans.length && spans[tempIdx].start < nodeEnd) {
        const sp = spans[tempIdx];
        const ovStart = Math.max(nodeStart, sp.start) - nodeStart;
        const ovEnd = Math.min(nodeEnd, sp.end) - nodeStart;
        if (ovStart > localPos) {
          parts.push(text.slice(localPos, ovStart));
        }
        if (ovEnd > ovStart) {
          const hl = sp.highlight;
          const meta = NOTE_COLOR_META[hl.color] ?? NOTE_COLOR_META.sunny;
          const savedNote = isSavedStudyNote(hl);
          parts.push(
            <span
              key={`hl-${hl.id}-${keyCounter++}`}
              data-highlight-id={hl.id}
              data-highlight-color={hl.color}
              title={
                savedNote
                  ? `Note: ${hl.note}`
                  : 'Highlighted passage — click to recolor, add a note, or remove'
              }
              onClick={(e) => {
                if (typeof window !== 'undefined' && window.getSelection()?.toString().trim()) {
                  return;
                }
                e.stopPropagation();
                onSelectHighlightSpan?.(hl, e.currentTarget);
              }}
              className={cn('cursor-pointer', meta.markClass)}
            >
              {text.slice(ovStart, ovEnd)}
            </span>,
          );
        }
        localPos = Math.max(localPos, ovEnd);
        if (sp.end <= nodeEnd) {
          tempIdx += 1;
        } else {
          break;
        }
      }
      if (localPos < text.length) {
        parts.push(text.slice(localPos));
      }
      spanIdx = tempIdx;
      return <Fragment key={`hl-frag-${keyCounter++}`}>{parts}</Fragment>;
    }

    if (Array.isArray(curr)) {
      let changed = false;
      const next = curr.map((item) => {
        const out = transformNode(item);
        if (out !== item) changed = true;
        return out;
      });
      return changed ? next : curr;
    }

    if (isValidElement<{ children?: ReactNode }>(curr)) {
      if (isOpaqueHighlightElement(curr)) {
        offset += 1;
        return curr;
      }
      const childKids = curr.props?.children;
      if (childKids !== undefined) {
        const nextKids = transformNode(childKids);
        if (nextKids !== childKids) {
          return cloneElement(curr, undefined, nextKids);
        }
      }
    }

    return curr;
  };

  return transformNode(node);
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
      // Lossless sentence splitting preserving curly/straight quotes (`”`, `’`, `"`, `'`)
      // so highlighting never drops or hides any substring of the paragraph.
      const chunks = splitSentenceChunksLossless(text);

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
            const withMutes = renderWithMutedPhrases(
              chunk.sentence,
              mutedPhrases,
              onTogglePhrase,
            );
            return (
              <span key={idx}>
                <mark
                  data-active-sentence="true"
                  className="rounded-xs font-normal transition-all duration-150"
                >
                  {withMutes}
                </mark>
                {chunk.space}
              </span>
            );
          }

          return (
            <span key={idx}>
              {renderWithMutedPhrases(
                chunk.sentence,
                mutedPhrases,
                onTogglePhrase,
              )}
              {chunk.space}
            </span>
          );
        });

        if (hasActiveMatch) {
          return renderedChunks;
        }
      }
    }

    return renderWithMutedPhrases(
      text,
      mutedPhrases,
      onTogglePhrase,
    );
  }

  if (Array.isArray(children)) {
    return children.map((child, i) => (
      <Fragment key={i}>
        {renderWithMutedPhrasesAndHighlight(
          child,
          mutedPhrases,
          onTogglePhrase,
          activeSentenceClean,
          isBlockActive,
        )}
      </Fragment>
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

interface MutableBlockOptions {
  allowInlineImages?: boolean;
  blockClassName?: string;
  asListItem?: boolean;
}

/**
 * Wrap a block so it can be muted (via hover speaker icon or multi-select),
 * keeping its own element and styling.
 *
 * Notice: We deliberately do NOT put border boxes around blocks during audio playback.
 * Audio read-along highlighting is performed at the sentence level inline.
 */
function mutable(
  render: (kids: ReactNode) => ReactNode,
  options: boolean | MutableBlockOptions = false,
) {
  const opts: MutableBlockOptions =
    typeof options === 'boolean' ? { allowInlineImages: options } : options;
  const allowInlineImages = Boolean(opts.allowInlineImages);
  const blockClassName = opts.blockClassName ?? '';
  const asListItem = Boolean(opts.asListItem);

  function Block({ children, node }: { children?: ReactNode; node?: unknown }) {
    const {
      muted,
      mutedPhrases,
      selectedIds,
      highlights,
      anchoredHighlightIds,
      onSelectHighlightSpan,
      onToggle,
      onTogglePhrase,
      onBlockClick,
      source,
      inlineImagesByEndLine,
      onSeekToBlock,
      onEditSectionAtLine,
      hasAudio,
      fileId,
      imageNameByIndex,
    } = useContext(MuteContext);
    const readAlongBus = useContext(ReadAlongBusContext);
    const range = getBlockRange(node, source);
    const startLineForHook = range?.startLine ?? -1;
    const endLineForHook = range?.endLine ?? -1;
    const activeSentenceClean = useSyncExternalStore(
      readAlongBus.subscribe,
      () =>
        startLineForHook > 0
          ? readAlongBus.getForRange(startLineForHook, endLineForHook)
          : null,
      () => null,
    );

    if (!range) {
      return (
        <>
          {render(
            applyHighlightsToReactTree(children, highlights, onSelectHighlightSpan, true),
          )}
        </>
      );
    }

    const { id, startLine, endLine, lines } = range;
    const isMuted = lines.every((l) => muted.has(narrationKey(l)));
    const isSelected = selectedIds.has(id);
    const isBlockActive = activeSentenceClean !== null;
    const attachedImages = allowInlineImages
      ? inlineImagesByEndLine.get(endLine)
      : undefined;

    const blockHighlights = selectHighlightsForBlock(
      highlights,
      anchoredHighlightIds,
      startLine,
      endLine,
    );
    const renderedAudioAndMute = renderWithMutedPhrasesAndHighlight(
      children,
      mutedPhrases,
      onTogglePhrase,
      activeSentenceClean,
      isBlockActive,
    );
    const renderedContent = applyHighlightsToReactTree(
      renderedAudioAndMute,
      blockHighlights,
      onSelectHighlightSpan,
      true,
    );

    const actionButtons = (
      <div className={cn('absolute right-1.5 z-10 flex items-center gap-1', asListItem ? 'top-1' : 'top-1.5')}>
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
    );

    const inlineImageTray = attachedImages && (
      <div className="my-5 flex flex-col gap-4">
        {attachedImages.map((img) => (
          <InlineDiagramCard
            key={img.index}
            image={img}
            fileId={fileId}
            imageName={imageNameByIndex?.get(img.index)}
          />
        ))}
      </div>
    );

    if (asListItem) {
      return (
        <li
          data-mutable-block={id}
          data-start-line={startLine}
          onClick={(e) => {
            e.stopPropagation();
            onBlockClick(e, range);
          }}
          className={cn(
            'vm-mutable-li group relative rounded-md py-1 pl-1.5 transition-all duration-200',
            isSelected && 'bg-blue-wash/55 ring-2 ring-blue/45',
            !isSelected && 'hover:bg-paper-alt/40',
            blockClassName,
          )}
        >
          <div
            className={cn(
              'transition-opacity duration-150 pr-14',
              isMuted && 'opacity-45 line-through decoration-muted/60',
            )}
          >
            <CurrentBlockRangeContext.Provider value={{ startLine, endLine }}>
              {renderedContent}
            </CurrentBlockRangeContext.Provider>
          </div>
          {actionButtons}
          {inlineImageTray}
        </li>
      );
    }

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
            blockClassName,
          )}
        >
          <div
            className={cn(
              'transition-opacity duration-150 pr-14',
              isMuted && 'opacity-45 line-through decoration-muted/60',
            )}
          >
            <CurrentBlockRangeContext.Provider value={{ startLine, endLine }}>
              {render(renderedContent)}
            </CurrentBlockRangeContext.Provider>
          </div>
          {actionButtons}
        </div>
        {inlineImageTray}
      </>
    );
  }
  (Block as { __isMutableBlock?: boolean }).__isMutableBlock = true;
  return Block;
}

/**
 * Interactive inline visual diagram card placed directly beneath the paragraph
 * that introduces it. Renders both the authentic high-resolution image and the
 * AI visual analysis in an integrated, responsive study container.
 */
function InlineDiagramCard({
  image,
  fileId,
  imageName,
}: {
  image: ParsedImage;
  fileId?: number;
  imageName?: string;
}) {
  const mediaToken = useMediaToken();
  const { prose, imageText } = splitImageText(image.description);
  const [collapsed, setCollapsed] = useState(false);
  const resolvedName = imageName || `img_${image.index}.png`;
  const primaryImageUrl = fileId
    ? filesApi.embeddedImageUrl(fileId, resolvedName, mediaToken)
    : undefined;

  return (
    <div
      id={`diagram-inline-${image.index}`}
      data-visual-card="true"
      data-find-ignore="true"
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
          {primaryImageUrl && (
            <a
              href={primaryImageUrl}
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
          {fileId && primaryImageUrl ? (
            <div className="group relative flex min-h-[180px] max-h-[340px] items-center justify-center overflow-hidden rounded-lg border border-line bg-card p-3 shadow-2xs">
              <img
                src={primaryImageUrl}
                alt={`Extracted visual ${image.index}`}
                className="h-auto max-h-[310px] w-auto max-w-full rounded object-contain transition-transform group-hover:scale-[1.02]"
                onError={(e) => {
                  const target = e.currentTarget;
                  if (!target.dataset.triedJpeg) {
                    target.dataset.triedJpeg = 'true';
                    target.src = filesApi.embeddedImageUrl(fileId, `img_${image.index}.jpeg`, mediaToken);
                  } else if (!target.dataset.triedJpg) {
                    target.dataset.triedJpg = 'true';
                    target.src = filesApi.embeddedImageUrl(fileId, `img_${image.index}.jpg`, mediaToken);
                  }
                }}
              />
              <a
                href={primaryImageUrl}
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

function HighlightedTableHeader({ children }: { children?: ReactNode }) {
  const { highlights, onSelectHighlightSpan } = useContext(MuteContext);
  return (
    <th className="border border-line bg-paper-alt px-3 py-1.5 text-left font-semibold">
      {applyHighlightsToReactTree(children, highlights, onSelectHighlightSpan, true)}
    </th>
  );
}

function HighlightedTableCell({ children }: { children?: ReactNode }) {
  const { highlights, onSelectHighlightSpan } = useContext(MuteContext);
  return (
    <td className="border border-line px-3 py-1.5 align-top">
      {applyHighlightsToReactTree(children, highlights, onSelectHighlightSpan, true)}
    </td>
  );
}
const COMPONENTS = {
  h1: mutable(
    (k) => (
      <h1 className="text-[1.35rem] font-bold leading-snug tracking-tight text-ink">{k}</h1>
    ),
    { allowInlineImages: true, blockClassName: 'vm-block-h1 mt-2 mb-3 first:mt-0' },
  ),
  h2: mutable(
    (k) => (
      <h2 className="text-lg font-semibold leading-snug tracking-tight text-ink">{k}</h2>
    ),
    { allowInlineImages: true, blockClassName: 'vm-block-h2 mt-7 mb-2 first:mt-0' },
  ),
  h3: mutable(
    (k) => (
      <h3 className="text-[1.03rem] font-semibold leading-snug text-ink">{k}</h3>
    ),
    { allowInlineImages: true, blockClassName: 'vm-block-h3 mt-5 mb-1.5 first:mt-0' },
  ),
  h4: mutable(
    (k) => (
      <h4 className="text-[0.98rem] font-semibold text-ink/90">{k}</h4>
    ),
    { allowInlineImages: true, blockClassName: 'vm-block-h4 mt-4 mb-1 first:mt-0' },
  ),
  h5: mutable(
    (k) => (
      <h5 className="text-sm font-semibold text-ink">{k}</h5>
    ),
    { allowInlineImages: true, blockClassName: 'vm-block-h5 mt-3.5 mb-1 first:mt-0' },
  ),
  h6: mutable(
    (k) => (
      <h6 className="text-sm font-medium text-muted">{k}</h6>
    ),
    { allowInlineImages: true, blockClassName: 'vm-block-h6 mt-3 mb-1 first:mt-0' },
  ),
  p: mutable((k) => <p className="m-0">{k}</p>, {
    allowInlineImages: true,
    blockClassName: 'vm-block-p mt-3.5 first:mt-0',
  }),
  ul: ({ children }: { children?: ReactNode }) => (
    <ul className="vm-md-ul mt-3 space-y-1.5 pl-6 first:mt-0">{children}</ul>
  ),
  ol: ({ children }: { children?: ReactNode }) => (
    <ol className="vm-md-ol mt-3.5 space-y-2.5 pl-6 first:mt-0">{children}</ol>
  ),
  li: mutable((k) => <li className="pl-1.5">{k}</li>, {
    allowInlineImages: true,
    asListItem: true,
  }),
  blockquote: mutable(
    (k) => (
      <blockquote className="rounded-r-lg border-l-[3px] border-blue/55 bg-blue-wash/25 px-4 py-2.5 text-ink/95">
        {k}
      </blockquote>
    ),
    { blockClassName: 'vm-block-quote my-4 first:mt-0' },
  ),
  strong: ({ children }: { children?: ReactNode }) => (
    <strong className="font-semibold text-ink">{children}</strong>
  ),
  em: ({ children }: { children?: ReactNode }) => <em className="italic">{children}</em>,
  pre: mutable(
    (k) => (
      <div className="rounded-lg border border-line bg-paper-alt/80 p-3.5 text-xs leading-relaxed text-ink shadow-sm whitespace-normal">
        {k}
      </div>
    ),
    { blockClassName: 'vm-block-pre mt-3.5 first:mt-0' },
  ),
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
  hr: () => <hr className="vm-md-hr my-6 border-line/85" />,
  a: ({ href, children }: { href?: string; children?: ReactNode }) => {
    const safeHref = normalizeExternalHref(href);
    if (!safeHref) return <span>{children}</span>;
    return (
      <a
        href={safeHref}
        title={formatLinkTooltip(safeHref)}
        onClick={(e) => {
          e.preventDefault();
          if (e.ctrlKey || e.metaKey) {
            e.stopPropagation();
            openExternalLink(safeHref);
          }
        }}
        className="cursor-pointer text-blue-ink underline decoration-blue/45 underline-offset-2 transition-colors hover:decoration-blue"
      >
        {children}
      </a>
    );
  },
  table: ({ children }: { children?: ReactNode }) => (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  th: ({ children }: { children?: ReactNode }) => (
    <HighlightedTableHeader>{children}</HighlightedTableHeader>
  ),
  td: ({ children }: { children?: ReactNode }) => (
    <HighlightedTableCell>{children}</HighlightedTableCell>
  ),
};

function getSelectedTextInElement(domRange: Range, el: HTMLElement): string {
  if (typeof document === 'undefined') return '';
  try {
    const elRange = document.createRange();
    elRange.selectNodeContents(el);
    if (
      domRange.compareBoundaryPoints(Range.END_TO_START, elRange) <= 0 ||
      domRange.compareBoundaryPoints(Range.START_TO_END, elRange) >= 0
    ) {
      return '';
    }
    const inter = elRange.cloneRange();
    if (domRange.compareBoundaryPoints(Range.START_TO_START, elRange) > 0) {
      inter.setStart(domRange.startContainer, domRange.startOffset);
    }
    if (domRange.compareBoundaryPoints(Range.END_TO_END, elRange) < 0) {
      inter.setEnd(domRange.endContainer, domRange.endOffset);
    }
    return inter.toString();
  } catch {
    return '';
  }
}

export function MutableMarkdown({
  children,
  muted,
  mutedPhrases = new Set(),
  onToggle,
  onTogglePhrase,
  images,
  fileId,
  fileType,
  activeMode,
  hasAudio = false,
  canUseAi = true,
  onEditSectionAtLine,
  highlights,
  onAddHighlight,
  onUpdateHighlight,
  onDeleteHighlight,
  onClickHighlight,
  onMergeCodeBlocks,
  imageAnchors,
  pageCount,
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
  imageAnchors?: ImagePlacementAnchor[];
  pageCount?: number | null;
  fileId?: number;
  fileType?: string | null;
  /** Current document tab mode, used to scope audio read-along highlighting. */
  activeMode?: OutputMode;
  hasAudio?: boolean;
  /** Whether Tier A/B AI study actions (code explain/flowchart) are enabled. */
  canUseAi?: boolean;
  /** Trigger in-place Per-Section Quick Edit for the section containing `line`. */
  onEditSectionAtLine?: (line: number) => void;
  highlights?: StudyNote[];
  onAddHighlight?: (payload: {
    quote: string;
    note: string;
    color: NoteColor;
    blockLine?: number;
  }) => Promise<void> | void;
  onUpdateHighlight?: (
    noteId: string,
    payload: { note?: string; color?: NoteColor },
  ) => Promise<void> | void;
  onDeleteHighlight?: (noteId: string) => Promise<void> | void;
  onClickHighlight?: (note: StudyNote) => void;
  onMergeCodeBlocks?: (
    source: CodeBlockRange,
    target: CodeBlockRange,
    position: 'before' | 'after',
  ) => Promise<void> | void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const highlightPopoverRef = useRef<HTMLDivElement>(null);
  const { readingMode, readingLayoutPreset } = usePrefs();
  const { archetype: docArchetype } = useMemo(
    () => resolveDocumentArchetype(readingLayoutPreset, children, fileType),
    [readingLayoutPreset, children, fileType],
  );
  const modeHighlights = useMemo(
    () => (highlights ?? []).filter((h) => !activeMode || h.mode === activeMode),
    [highlights, activeMode],
  );
  const anchoredHighlightIds = useMemo(
    () => resolveAnchoredHighlightLines(children, modeHighlights),
    [children, modeHighlights],
  );
  const track = useAudioStore((s) => s.track);
  const isPlaying = useAudioStore((s) => s.isPlaying);
  const duration = useAudioStore((s) => s.duration);
  const seekTo = useAudioStore((s) => s.seekTo);
  const setPlaying = useAudioStore((s) => s.setPlaying);
  const jumpRequest = useAudioStore((s) => s.jumpRequest);
  const clearJumpRequest = useAudioStore((s) => s.clearJumpRequest);
  const [readAlongBus] = useState(() => new ReadAlongHighlightBus());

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
  const liveTrackTimings = isCurrentTrack && track?.live?.timings?.length ? track.live.timings : null;
  const serverTimings =
    liveTrackTimings ??
    (timingState && timingState.key === timingKey ? timingState.timings : null);

  useEffect(() => {
    if (!timingKey || !fileId || !track?.mode || track?.live) {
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
  }, [timingKey, fileId, track?.mode, track?.live]);

  // High-precision sentence index aligned with Kokoro frame timings when available
  const spokenSentences = useMemo(() => {
    const base = buildSpokenSentenceIndex(
      children,
      muted,
      activeDuration,
      images,
      canUseAi,
    );
    return alignSentencesWithTimings(base, serverTimings);
  }, [children, muted, activeDuration, images, canUseAi, serverTimings]);

  // Smart yield-on-scroll auto-follow refs:
  // - Follows playback automatically when the user hits Play or Jump to line.
  // - Yields IMMEDIATELY if the user scrolls manually (wheel, touch, scrollbar,
  //   or PageUp/PageDown/Arrow keys) so VoxMind never fights manual reading.
  const autoFollowRef = useRef(true);
  const pendingInitialJumpRef = useRef(false);
  const programmaticScrollUntilRef = useRef(0);
  const lastFollowedKeyRef = useRef<string | null>(null);
  const wasPlayingCurrentTrackRef = useRef(false);

  const scrollActiveIntoView = useCallback(
    (forceCenter: boolean, fallbackLine?: number | null): boolean => {
      const container = containerRef.current;
      if (!container || typeof window === 'undefined') return false;
      const mark = container.querySelector<HTMLElement>(
        '[data-active-sentence="true"]',
      );
      const targetLine = fallbackLine ?? readAlongBus.getStartLine();
      const blockEl = targetLine
        ? container.querySelector<HTMLElement>(
            `[data-start-line="${targetLine}"]`,
          )
        : null;
      const targetEl = mark ?? blockEl;
      if (!targetEl) return false;

      if (!forceCenter) {
        const rect = targetEl.getBoundingClientRect();
        const topComfort = 112;
        const bottomComfort = Math.max(topComfort + 120, window.innerHeight - 168);
        if (rect.top >= topComfort && rect.bottom <= bottomComfort) {
          return true;
        }
      }
      programmaticScrollUntilRef.current = performance.now() + 950;
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return true;
    },
    [readAlongBus],
  );

  // Honor explicit "Jump to line" requests triggered from the floating AudioDock
  // and re-engage gentle auto-follow until the user scrolls manually again.
  useEffect(() => {
    if (
      !jumpRequest ||
      fileId === undefined ||
      jumpRequest.fileId !== fileId ||
      (activeMode && jumpRequest.mode !== activeMode)
    ) {
      return;
    }
    autoFollowRef.current = true;
    pendingInitialJumpRef.current = false;
    const rafId = requestAnimationFrame(() => {
      if (scrollActiveIntoView(true, jumpRequest.line)) {
        clearJumpRequest();
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [
    jumpRequest,
    fileId,
    activeMode,
    scrollActiveIntoView,
    clearJumpRequest,
  ]);

  // When playback starts or resumes on this document, jump to the active passage
  // and follow it gently until the user manually scrolls away.
  useEffect(() => {
    const playingNow = Boolean(isPlaying && isCurrentTrack);
    const justStarted = playingNow && !wasPlayingCurrentTrackRef.current;
    wasPlayingCurrentTrackRef.current = playingNow;

    if (!playingNow) {
      pendingInitialJumpRef.current = false;
      return;
    }

    let rafId: number | null = null;
    if (justStarted) {
      autoFollowRef.current = true;
      pendingInitialJumpRef.current = true;
      lastFollowedKeyRef.current = null;
      rafId = requestAnimationFrame(() => {
        if (!autoFollowRef.current) return;
        const snap = readAlongBus.getSnapshot();
        if (snap && scrollActiveIntoView(true, snap.startLine)) {
          lastFollowedKeyRef.current = `${snap.startLine}:${snap.cleanText}`;
          pendingInitialJumpRef.current = false;
        }
      });
    }

    const yieldToUserScroll = () => {
      autoFollowRef.current = false;
      pendingInitialJumpRef.current = false;
    };

    const onWheel = () => yieldToUserScroll();
    const onTouchMove = () => yieldToUserScroll();
    const onWindowScroll = () => {
      if (performance.now() > programmaticScrollUntilRef.current) {
        yieldToUserScroll();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key !== 'PageDown' &&
        e.key !== 'PageUp' &&
        e.key !== 'Home' &&
        e.key !== 'End' &&
        e.key !== 'ArrowDown' &&
        e.key !== 'ArrowUp'
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      yieldToUserScroll();
    };

    window.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('scroll', onWindowScroll, { passive: true });
    window.addEventListener('keydown', onKeyDown, { passive: true });

    let followRafId: number | null = null;
    const unsubscribe = readAlongBus.subscribe(() => {
      if (!autoFollowRef.current) return;
      const snap = readAlongBus.getSnapshot();
      if (!snap) return;
      const key = `${snap.startLine}:${snap.cleanText}`;
      const forceCenter = pendingInitialJumpRef.current;
      if (!forceCenter && key === lastFollowedKeyRef.current) return;
      if (followRafId !== null) cancelAnimationFrame(followRafId);
      followRafId = requestAnimationFrame(() => {
        followRafId = null;
        if (!autoFollowRef.current) return;
        if (scrollActiveIntoView(forceCenter, snap.startLine)) {
          lastFollowedKeyRef.current = key;
          pendingInitialJumpRef.current = false;
        }
      });
    });

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (followRafId !== null) cancelAnimationFrame(followRafId);
      unsubscribe();
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('scroll', onWindowScroll);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isPlaying, isCurrentTrack, readAlongBus, scrollActiveIntoView]);

  const onSeekToBlock = useCallback(
    (range: BlockRange) => {
      autoFollowRef.current = true;
      if (
        track &&
        (fileId === undefined || track.fileId === fileId) &&
        (!activeMode || track.mode === activeMode)
      ) {
        const target = spokenSentences.find(
          (s) => s.startLine >= range.startLine || s.endLine >= range.startLine,
        );
        // Seek-First (A2): if progressive live generation is still running and this
        // paragraph lies beyond ready chunks, request priority synthesis without
        // erroneously clamping the playhead onto an earlier chunk.
        if (track.live && !track.live.done && fileId !== undefined) {
          const readyEnd = track.live.chunks.reduce(
            (acc, c) => Math.max(acc, c.start_offset + c.duration_seconds),
            0,
          );
          if (!target || target.startTime > readyEnd) {
            const totalLines = Math.max(1, children.split('\n').length);
            const charRatio = Math.max(0, Math.min(1, (range.startLine - 1) / totalLines));
            void audioApi
              .seekPriority(fileId, { mode: track.mode, char_ratio: charRatio })
              .then((res) => {
                if (!res?.accepted) return;
                if (res.ready) {
                  void useAudioStore
                    .getState()
                    .playPrioritySegment(fileId, track.mode, res.target_segment);
                } else {
                  useAudioStore.getState().setPendingPrioritySegment({
                    fileId,
                    mode: track.mode,
                    segmentIndex: res.target_segment,
                  });
                  toast.info(
                    'Prioritizing this section — playback will jump in as soon as it is ready.',
                    { duration: 3000 },
                  );
                }
              })
              .catch(() => undefined);
            return;
          }
        }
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
    [track, fileId, activeMode, children, spokenSentences, seekTo, isPlaying, setPlaying, muted],
  );

  const lastClickedLineRef = useRef<number | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Escape raw HTML tag examples while preserving exact 1-to-1 line numbering.
  const safeMarkdown = useMemo(() => {
    const escaped = escapeRawHtmlTags(children);
    const bionic = readingMode === 'bionic' ? applyBionicReading(escaped) : escaped;
    return linkifyDocumentMarkdown(bionic);
  }, [children, readingMode]);

  const inlineImagesByEndLine = useMemo(
    () => computeInlineImagePlacements(children, images, imageAnchors, pageCount),
    [children, images, imageAnchors, pageCount],
  );
  const imageNameByIndex = useMemo(() => {
    const map = new Map<number, string>();
    for (const anchor of imageAnchors ?? []) {
      if (anchor.name) map.set(anchor.index, anchor.name);
    }
    return map;
  }, [imageAnchors]);
  const leadingImages = inlineImagesByEndLine.get(0);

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
    (e: ReactMouseEvent<HTMLElement>, range: BlockRange) => {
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

  const [selectedText, setSelectedText] = useState<string | null>(null);
  const [selectedHighlightQuote, setSelectedHighlightQuote] = useState<string | null>(null);
  const [selectedPhrase, setSelectedPhrase] = useState<string | null>(null);
  const [selectedBlockIdsFromDrag, setSelectedBlockIdsFromDrag] = useState<string[]>([]);
  const [selectedBlockLine, setSelectedBlockLine] = useState<number | null>(null);
  const [floatingPos, setFloatingPos] = useState<{ top: number; left: number } | null>(null);
  const [highlightColor, setHighlightColor] = useState<NoteColor>('sunny');
  const [noteComposerOpen, setNoteComposerOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [savingHighlight, setSavingHighlight] = useState(false);

  const [activeHighlightPopover, setActiveHighlightPopover] = useState<{
    highlightId: string;
    top: number;
    left: number;
  } | null>(null);
  const [popoverNoteOpen, setPopoverNoteOpen] = useState(false);
  const [popoverNoteDraft, setPopoverNoteDraft] = useState('');
  const [popoverBusy, setPopoverBusy] = useState(false);

  const activeHighlight = useMemo(
    () =>
      activeHighlightPopover
        ? modeHighlights.find((h) => h.id === activeHighlightPopover.highlightId) ?? null
        : null,
    [activeHighlightPopover, modeHighlights],
  );

  useEffect(() => {
    if (!activeHighlightPopover) return;
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (highlightPopoverRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('[data-highlight-id]')) return;
      setActiveHighlightPopover(null);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setActiveHighlightPopover(null);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeHighlightPopover]);

  const dismissSelectionToolbar = useCallback((clearDomSelection = false) => {
    setSelectedText(null);
    setSelectedHighlightQuote(null);
    setSelectedPhrase(null);
    setSelectedBlockIdsFromDrag([]);
    setSelectedBlockLine(null);
    setFloatingPos(null);
    setNoteComposerOpen(false);
    setNoteDraft('');
    if (clearDomSelection && typeof window !== 'undefined') {
      window.getSelection()?.removeAllRanges();
    }
  }, []);

  const handleSelectHighlightSpan = useCallback(
    (note: StudyNote, anchorEl: HTMLElement) => {
      if (!containerRef.current) return;
      dismissSelectionToolbar(false);
      const rect = anchorEl.getBoundingClientRect();
      const containerRect = containerRef.current.getBoundingClientRect();
      const top = Math.min(
        Math.max(8, rect.bottom - containerRect.top + 8),
        Math.max(8, containerRect.height - 8),
      );
      const left = Math.max(
        130,
        Math.min(
          Math.max(130, containerRect.width - 130),
          rect.left - containerRect.left + rect.width / 2,
        ),
      );
      setPopoverNoteOpen(false);
      setPopoverNoteDraft(note.note);
      setActiveHighlightPopover({ highlightId: note.id, top, left });
    },
    [dismissSelectionToolbar],
  );

  const handlePopoverColorChange = useCallback(
    async (color: NoteColor) => {
      if (!activeHighlight || !onUpdateHighlight || popoverBusy) return;
      setPopoverBusy(true);
      try {
        await onUpdateHighlight(activeHighlight.id, { color });
      } finally {
        setPopoverBusy(false);
      }
    },
    [activeHighlight, onUpdateHighlight, popoverBusy],
  );

  const handlePopoverSaveNote = useCallback(async () => {
    const trimmedNote = popoverNoteDraft.trim();
    if (!activeHighlight || !onUpdateHighlight || !trimmedNote || popoverBusy) return;
    setPopoverBusy(true);
    try {
      await onUpdateHighlight(activeHighlight.id, {
        note: trimmedNote,
        color: activeHighlight.color,
      });
      setPopoverNoteOpen(false);
      setActiveHighlightPopover(null);
    } finally {
      setPopoverBusy(false);
    }
  }, [activeHighlight, onUpdateHighlight, popoverBusy, popoverNoteDraft]);

  const handlePopoverDelete = useCallback(async () => {
    if (!activeHighlight || !onDeleteHighlight || popoverBusy) return;
    setPopoverBusy(true);
    try {
      await onDeleteHighlight(activeHighlight.id);
      setActiveHighlightPopover(null);
    } finally {
      setPopoverBusy(false);
    }
  }, [activeHighlight, onDeleteHighlight, popoverBusy]);

  const handleCopySelection = useCallback(async () => {
    const sel = typeof window !== 'undefined' ? window.getSelection() : null;
    const liveSel = sel?.toString() ?? '';
    const textToCopy = (liveSel && liveSel.trim() ? liveSel : selectedText) ?? '';
    if (!textToCopy) return;
    try {
      if (sel && sel.rangeCount > 0 && containerRef.current?.contains(sel.getRangeAt(0).commonAncestorContainer)) {
        await copySelectionForWord(sel.getRangeAt(0), textToCopy);
      } else {
        await copyFormattedForWord(textToCopy);
      }
      toast.success('Copied — ready to paste into Word.');
      dismissSelectionToolbar(true);
    } catch {
      toast.error('Could not copy automatically — press Ctrl+C.');
    }
  }, [dismissSelectionToolbar, selectedText]);

  const handleSaveHighlight = useCallback(
    async (color: NoteColor, noteText: string) => {
      if (!selectedHighlightQuote || !onAddHighlight || savingHighlight) return;
      setSavingHighlight(true);
      try {
        await onAddHighlight({
          quote: selectedHighlightQuote,
          note: noteText.trim(),
          color,
          blockLine: selectedBlockLine ?? undefined,
        });
        dismissSelectionToolbar(true);
      } finally {
        setSavingHighlight(false);
      }
    },
    [
      dismissSelectionToolbar,
      onAddHighlight,
      savingHighlight,
      selectedBlockLine,
      selectedHighlightQuote,
    ],
  );

  // Mouse text selection: keeps native drag-selection intact for copying, and surfaces
  // contextual Copy / Highlight / Note / Mute actions cleanly without stealing browser selection.
  const handleMouseUp = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (
        toolbarRef.current?.contains(e.target as Node) ||
        highlightPopoverRef.current?.contains(e.target as Node)
      ) {
        return;
      }
      if (typeof window === 'undefined' || !containerRef.current) return;
      const sel = window.getSelection();
      const rawText = sel?.toString() ?? '';
      const trimmed = rawText.trim();
      if (!sel || sel.isCollapsed || !trimmed) {
        dismissSelectionToolbar(false);
        return;
      }
      if (sel.rangeCount === 0) return;

      const domRange = sel.getRangeAt(0);
      if (!containerRef.current.contains(domRange.commonAncestorContainer)) {
        dismissSelectionToolbar(false);
        return;
      }

      setActiveHighlightPopover(null);

      const nodes = containerRef.current.querySelectorAll<HTMLElement>(
        '[data-mutable-block]',
      );
      const matched: string[] = [];
      const matchedLines: number[] = [];
      const matchedSlices: string[] = [];
      nodes.forEach((el) => {
        if (el.querySelector('[data-mutable-block]')) return;
        const id = el.dataset.mutableBlock;
        if (!id) return;
        const slice = getSelectedTextInElement(domRange, el).trim();
        if (slice.length > 0) {
          matched.push(id);
          matchedSlices.push(slice);
          const ln = Number.parseInt(el.dataset.startLine ?? '', 10);
          if (!Number.isNaN(ln)) matchedLines.push(ln);
        }
      });

      const quoteCandidate =
        matchedSlices.length > 1 ? matchedSlices.join('\n') : trimmed;
      const rect = domRange.getBoundingClientRect();
      const containerRect = containerRef.current.getBoundingClientRect();
      setSelectedText(rawText);
      setSelectedBlockIdsFromDrag(matched);
      setSelectedBlockLine(matchedLines[0] ?? null);
      setNoteComposerOpen(false);
      setNoteDraft('');
      setSelectedHighlightQuote(
        quoteCandidate.length >= 2 && quoteCandidate.length <= 1500
          ? quoteCandidate
          : null,
      );
      setSelectedPhrase(
        matched.length <= 1 && trimmed.length >= 2 && trimmed.length < 300
          ? trimmed
          : null,
      );
      setFloatingPos({
        top: Math.max(0, rect.top - containerRect.top - 42),
        left: Math.max(
          80,
          Math.min(
            containerRect.width - 80,
            rect.left - containerRect.left + rect.width / 2,
          ),
        ),
      });
    },
    [dismissSelectionToolbar],
  );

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
      highlights: modeHighlights,
      anchoredHighlightIds,
      onSelectHighlightSpan: handleSelectHighlightSpan,
      onToggle,
      onTogglePhrase,
      onBlockClick,
      source: children,
      inlineImagesByEndLine,
      onSeekToBlock,
      onEditSectionAtLine,
      hasAudio: Boolean(hasAudio || (track && (fileId === undefined || track.fileId === fileId))),
      fileId,
      canUseAi,
      onMergeCodeBlocks,
      imageNameByIndex,
    }),
    [
      muted,
      mutedPhrases,
      selectedIds,
      modeHighlights,
      anchoredHighlightIds,
      handleSelectHighlightSpan,
      onToggle,
      onTogglePhrase,
      onBlockClick,
      children,
      inlineImagesByEndLine,
      onSeekToBlock,
      onEditSectionAtLine,
      hasAudio,
      track,
      fileId,
      canUseAi,
      onMergeCodeBlocks,
      imageNameByIndex,
    ],
  );

  return (
    <ReadAlongBusContext.Provider value={readAlongBus}>
      <ReadAlongTracker
        bus={readAlongBus}
        isCurrentTrack={isCurrentTrack}
        activeDuration={activeDuration}
        spokenSentences={spokenSentences}
        fileId={fileId}
        mode={track?.mode}
      />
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
        data-doc-archetype={docArchetype}
        onMouseUp={handleMouseUp}
        className="relative reading-column w-full pl-2"
      >
        {selectedText && floatingPos && (
          <div
            ref={toolbarRef}
            onMouseDown={(e) => {
              const target = e.target as HTMLElement;
              if (target.tagName !== 'INPUT') {
                e.preventDefault();
              }
            }}
            style={{ top: `${floatingPos.top}px`, left: `${floatingPos.left}px` }}
            className="absolute -translate-x-1/2 z-30 flex flex-col gap-1.5 rounded-2xl border border-line bg-paper/95 px-3 py-1.5 shadow-md backdrop-blur-xs animate-rise"
          >
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleCopySelection()}
                className="inline-flex items-center gap-1 rounded-full bg-paper-alt px-2.5 py-0.5 text-[11px] font-semibold text-ink border border-line hover:border-blue/40 hover:bg-blue-wash/40 transition-all"
                title="Copy selected text (Ctrl+C)"
              >
                <Copy className="size-3" aria-hidden="true" />
                Copy
              </button>
              {selectedHighlightQuote && onAddHighlight && (
                <>
                  <div className="h-3.5 w-px bg-line" aria-hidden="true" />
                  <div className="flex items-center gap-1" title="Highlight passage">
                    {NOTE_COLORS.map((c) => {
                      const meta = NOTE_COLOR_META[c];
                      return (
                        <button
                          key={c}
                          type="button"
                          disabled={savingHighlight}
                          onClick={() => {
                            setHighlightColor(c);
                            void handleSaveHighlight(c, '');
                          }}
                          title={`Highlight: ${meta.label}`}
                          aria-label={`Highlight as ${meta.label}`}
                          className={cn(
                            'size-4 rounded-full border border-paper ring-1 ring-line transition-transform hover:scale-115',
                            meta.dotClass,
                          )}
                        />
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={() => setNoteComposerOpen((v) => !v)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold transition-all',
                      noteComposerOpen
                        ? 'bg-sunny-wash text-amber-ink ring-1 ring-sunny/50'
                        : 'bg-blue-wash text-blue-ink hover:brightness-95',
                    )}
                  >
                    <StickyNote className="size-3" aria-hidden="true" />
                    + Note
                  </button>
                </>
              )}
              {selectedPhrase && onTogglePhrase && (
                <button
                  type="button"
                  onClick={() => {
                    onTogglePhrase(selectedPhrase, true);
                    dismissSelectionToolbar(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-full bg-amber-wash px-2 py-0.5 text-[11px] font-semibold text-amber-ink hover:brightness-95 transition-all"
                >
                  <VolumeX className="size-3" aria-hidden="true" />
                  Mute phrase
                </button>
              )}
              {!selectedPhrase && selectedBlockIdsFromDrag.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    const ids = [...selectedBlockIdsFromDrag];
                    dismissSelectionToolbar(true);
                    setSelectedIds((prev) => {
                      const next = new Set(prev);
                      for (const id of ids) next.add(id);
                      return next;
                    });
                  }}
                  className="inline-flex items-center gap-1 rounded-full bg-blue-wash px-2 py-0.5 text-[11px] font-semibold text-blue-ink hover:brightness-95 transition-all"
                >
                  <VolumeX className="size-3" aria-hidden="true" />
                  Select {selectedBlockIdsFromDrag.length} blocks to mute
                </button>
              )}
              <button
                type="button"
                onClick={() => dismissSelectionToolbar(false)}
                className="text-muted hover:text-ink p-0.5"
                aria-label="Dismiss"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </div>

            {selectedHighlightQuote && onAddHighlight && noteComposerOpen && (
              <div className="flex items-center gap-1.5 border-t border-line/70 pt-1.5">
                <div className="flex items-center gap-1">
                  {NOTE_COLORS.map((c) => {
                    const meta = NOTE_COLOR_META[c];
                    const active = highlightColor === c;
                    return (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setHighlightColor(c)}
                        title={meta.label}
                        aria-label={`Select color ${meta.label}`}
                        className={cn(
                          'size-3.5 rounded-full border transition-transform',
                          meta.dotClass,
                          active ? 'border-ink scale-115' : 'border-paper opacity-65 hover:opacity-100',
                        )}
                      />
                    );
                  })}
                </div>
                <input
                  type="text"
                  autoFocus
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (noteDraft.trim()) {
                        void handleSaveHighlight(highlightColor, noteDraft);
                      }
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      dismissSelectionToolbar(false);
                    }
                  }}
                  placeholder="Write a study note to save…"
                  maxLength={500}
                  className="h-7 min-w-[180px] flex-1 rounded-md border border-line bg-card px-2 text-[12px] text-ink placeholder:text-muted/60 focus:border-blue focus:outline-none"
                />
                <button
                  type="button"
                  disabled={savingHighlight || !noteDraft.trim()}
                  onClick={() => void handleSaveHighlight(highlightColor, noteDraft)}
                  className="inline-flex h-7 items-center gap-1 rounded-md bg-ink px-2.5 text-[11px] font-semibold text-paper hover:opacity-90 disabled:opacity-45"
                >
                  <Check className="size-3" aria-hidden="true" />
                  Save Note
                </button>
                <button
                  type="button"
                  onClick={() => setNoteComposerOpen(false)}
                  className="rounded px-1.5 py-0.5 text-[11px] text-muted hover:text-ink"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}

        {activeHighlight && activeHighlightPopover && (
          <div
            ref={highlightPopoverRef}
            onMouseDown={(e) => {
              const target = e.target as HTMLElement;
              if (target.tagName !== 'INPUT') {
                e.preventDefault();
              }
            }}
            style={{
              top: `${activeHighlightPopover.top}px`,
              left: `${activeHighlightPopover.left}px`,
            }}
            className="absolute -translate-x-1/2 z-30 flex min-w-[230px] max-w-[340px] flex-col gap-1.5 rounded-2xl border border-line bg-paper/95 px-3 py-2 shadow-md backdrop-blur-xs animate-rise"
          >
            <div className="flex items-center gap-1.5">
              <div className="flex items-center gap-1" title="Change highlight color">
                {NOTE_COLORS.map((c) => {
                  const meta = NOTE_COLOR_META[c];
                  const isCurrent = activeHighlight.color === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      disabled={popoverBusy || !onUpdateHighlight}
                      onClick={() => void handlePopoverColorChange(c)}
                      title={meta.label}
                      aria-label={`Change highlight to ${meta.label}`}
                      className={cn(
                        'size-4 rounded-full border transition-transform hover:scale-115',
                        meta.dotClass,
                        isCurrent ? 'border-ink ring-2 ring-ink/30 scale-110' : 'border-paper ring-1 ring-line opacity-80 hover:opacity-100',
                      )}
                    />
                  );
                })}
              </div>

              <div className="h-3.5 w-px bg-line" aria-hidden="true" />

              {!isSavedStudyNote(activeHighlight) ? (
                <button
                  type="button"
                  onClick={() => {
                    setPopoverNoteDraft('');
                    setPopoverNoteOpen((v) => !v);
                  }}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold transition-all',
                    popoverNoteOpen
                      ? 'bg-sunny-wash text-amber-ink ring-1 ring-sunny/50'
                      : 'bg-blue-wash text-blue-ink hover:brightness-95',
                  )}
                >
                  <StickyNote className="size-3" aria-hidden="true" />
                  + Add Note
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    const target = activeHighlight;
                    setActiveHighlightPopover(null);
                    onClickHighlight?.(target);
                  }}
                  className="inline-flex items-center gap-1 rounded-full bg-sunny-wash px-2 py-0.5 text-[11px] font-semibold text-amber-ink hover:brightness-95"
                >
                  <StickyNote className="size-3" aria-hidden="true" />
                  Open in Notes
                </button>
              )}

              {onDeleteHighlight && (
                <button
                  type="button"
                  disabled={popoverBusy}
                  onClick={() => void handlePopoverDelete()}
                  title="Remove highlight"
                  aria-label="Remove highlight"
                  className="ml-auto rounded-full p-1 text-muted hover:bg-coral-wash hover:text-coral-ink transition-colors"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </button>
              )}

              <button
                type="button"
                onClick={() => setActiveHighlightPopover(null)}
                className="rounded-full p-0.5 text-muted hover:text-ink"
                aria-label="Close highlight options"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </div>

            {isSavedStudyNote(activeHighlight) && (
              <p className="line-clamp-3 rounded-lg border border-line/70 bg-card px-2.5 py-1.5 text-[12px] leading-snug text-ink">
                {activeHighlight.note}
              </p>
            )}

            {!isSavedStudyNote(activeHighlight) && popoverNoteOpen && (
              <div className="flex items-center gap-1.5 border-t border-line/70 pt-1.5">
                <input
                  type="text"
                  autoFocus
                  value={popoverNoteDraft}
                  onChange={(e) => setPopoverNoteDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (popoverNoteDraft.trim()) {
                        void handlePopoverSaveNote();
                      }
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setPopoverNoteOpen(false);
                    }
                  }}
                  placeholder="Write a study note…"
                  maxLength={500}
                  className="h-7 min-w-[160px] flex-1 rounded-md border border-line bg-card px-2 text-[12px] text-ink placeholder:text-muted/60 focus:border-blue focus:outline-none"
                />
                <button
                  type="button"
                  disabled={popoverBusy || !popoverNoteDraft.trim()}
                  onClick={() => void handlePopoverSaveNote()}
                  className="inline-flex h-7 items-center gap-1 rounded-md bg-ink px-2.5 text-[11px] font-semibold text-paper hover:opacity-90 disabled:opacity-45"
                >
                  <Check className="size-3" aria-hidden="true" />
                  Save
                </button>
              </div>
            )}
          </div>
        )}

        {leadingImages && leadingImages.length > 0 && (
          <div className="mb-5 flex flex-col gap-4">
            {leadingImages.map((img) => (
              <InlineDiagramCard
                key={img.index}
                image={img}
                fileId={fileId}
                imageName={imageNameByIndex.get(img.index)}
              />
            ))}
          </div>
        )}

        <MemoizedMarkdown markdown={safeMarkdown} />

        {selectedIds.size > 0 && (
          <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 rounded-full border border-line bg-paper/95 px-4 py-2 shadow-lg backdrop-blur-sm animate-rise">
            <span className="text-caption font-semibold text-ink">
              {selectedIds.size} {selectedIds.size === 1 ? 'block' : 'blocks'} selected
            </span>
            <div className="h-4 w-px bg-line" aria-hidden="true" />
            <button
              type="button"
              onClick={async () => {
                if (!selectedStats.lines.length) return;
                try {
                  await copyFormattedForWord(selectedStats.lines.join('\n\n'));
                  toast.success('Selected blocks copied — ready to paste into Word.');
                } catch {
                  toast.error('Could not copy automatically.');
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-line bg-card px-3 py-1 text-caption font-semibold text-ink hover:border-blue/40 transition-all"
            >
              <Copy className="size-3.5" aria-hidden="true" />
              Copy
            </button>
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
    </ReadAlongBusContext.Provider>
  );
}
