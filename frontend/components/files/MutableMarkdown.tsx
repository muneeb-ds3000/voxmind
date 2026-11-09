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

import { CheckSquare, ImageIcon, Play, Volume2, VolumeX, X } from 'lucide-react';
import {
  createContext,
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
import { MermaidDiagram } from '@/components/files/MermaidDiagram';
import { applyBionicReading } from '@/lib/utils/bionicReading';
import { usePrefs, type ReadingMode } from '@/lib/stores/prefs';
import { toast } from 'sonner';
import { useAudioStore } from '@/lib/stores/audio';
import { cn } from '@/lib/utils/cn';
import {
  computeInlineImagePlacements,
  splitImageText,
  type ParsedImage,
} from '@/lib/utils/parseExtractedText';

/** Matches the backend's `normalise`: compare by words, ignore case and spacing. */
export function narrationKey(line: string): string {
  return line.trim().split(/\s+/).join(' ').toLowerCase();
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
  activeBlockId?: string | null;
  onSeekToBlock?: (range: BlockRange) => void;
  registerBlock?: (range: BlockRange) => void;
  unregisterBlock?: (id: string) => void;
  hasAudio?: boolean;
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
  activeBlockId: null,
  hasAudio: false,
});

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
 * Deterministically match analyzed embedded images to their natural lead-in
 * paragraphs in the document body so diagrams appear inline where they belong
 * in the reading flow (as well as in the bottom reference gallery).
 */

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
 * Called at module scope, so each returned component has one identity for the
 * lifetime of the page.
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
      activeBlockId,
      onSeekToBlock,
      registerBlock,
      unregisterBlock,
      hasAudio,
    } = useContext(MuteContext);
    const range = getBlockRange(node, source);

    useEffect(() => {
      if (range && registerBlock && unregisterBlock) {
        registerBlock(range);
        return () => unregisterBlock(range.id);
      }
    }, [range, registerBlock, unregisterBlock]);

    const renderedContent = renderWithMutedPhrases(children, mutedPhrases, onTogglePhrase);

    if (!range) return <>{render(renderedContent)}</>;

    const { id, startLine, endLine, lines } = range;
    const isMuted = lines.every((l) => muted.has(narrationKey(l)));
    const isSelected = selectedIds.has(id);
    const isActiveReading = activeBlockId === id;
    const attachedImages = allowInlineImages
      ? inlineImagesByEndLine.get(endLine)
      : undefined;

    return (
      <>
        <div
          data-mutable-block={id}
          data-start-line={startLine}
          onClick={(e) => onBlockClick(e, range)}
          className={cn(
            'group relative -mx-2 rounded-md px-2 py-0.5 transition-all duration-200',
            isSelected && 'bg-blue-wash/55 ring-2 ring-blue/45',
            isActiveReading &&
              'border-l-4 border-amber-500 bg-amber-500/10 ring-1 ring-amber-400/40 shadow-2xs',
            !isSelected && !isActiveReading && 'hover:bg-paper-alt/60',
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
                  isActiveReading
                    ? 'opacity-100 border-amber-500/50 bg-amber-100/70 text-amber-700 font-bold'
                    : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                )}
              >
                <Play className="size-3 fill-current" aria-hidden="true" />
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

        {attachedImages &&
          attachedImages.map((img) => {
            const { prose, imageText } = splitImageText(img.description);
            return (
              <aside
                key={`inline-image-${img.index}`}
                aria-label={`Embedded image ${img.index} description`}
                className="my-4 list-none rounded-xl border-[1.5px] border-blue/30 bg-blue-wash/25 p-4 shadow-2xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 text-caption font-semibold text-blue-ink">
                    <ImageIcon className="size-3.5" aria-hidden="true" />
                    Diagram / Image {img.index} (Inline visual analysis)
                  </p>
                  <a
                    href="#images-in-document"
                    className="text-caption font-medium text-muted underline-offset-2 hover:text-ink hover:underline"
                  >
                    All images
                  </a>
                </div>
                <p className="mt-2 text-body text-ink">
                  {prose || <span className="text-muted">No description.</span>}
                </p>
                {imageText && (
                  <p className="mt-2 border-t border-line/80 pt-2 text-caption text-muted">
                    <span className="font-semibold text-ink">Text in this image: </span>
                    “{imageText}”
                  </p>
                )}
              </aside>
            );
          })}
      </>
    );
  };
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
    <pre className="mt-3 overflow-x-auto rounded-lg border border-line bg-paper-alt/80 p-3.5 font-mono text-xs leading-relaxed text-ink shadow-sm">
      {k}
    </pre>
  )),
  code: ({ className, children }: { className?: string; children?: ReactNode }) => {
    const isBlock = Boolean(className) || (typeof children === 'string' && children.includes('\n'));
    if (isBlock) {
      return <code className="block font-mono text-xs">{children}</code>;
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
  hasAudio = false,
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
  hasAudio?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const { readingMode } = usePrefs();
  const { track, isPlaying, currentTime, duration, seekTo, setPlaying } = useAudioStore();

  const registeredBlocks = useRef<Map<string, BlockRange>>(new Map());
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);

  const registerBlock = useCallback((range: BlockRange) => {
    registeredBlocks.current.set(range.id, range);
  }, []);

  const unregisterBlock = useCallback((id: string) => {
    registeredBlocks.current.delete(id);
  }, []);

  const isCurrentTrack = track && (fileId === undefined || track.fileId === fileId);

  const blockTimings = useMemo(() => {
    const blocks = Array.from(registeredBlocks.current.values());
    blocks.sort((a, b) => a.startLine - b.startLine);

    const blockLengths = blocks.map((b) => {
      const activeText = b.lines.filter((l) => !muted.has(narrationKey(l))).join(' ');
      return Math.max(1, activeText.length);
    });

    const totalChars = blockLengths.reduce((acc, len) => acc + len, 0);
    const audioDur = duration > 0 ? duration : (track?.durationSeconds ?? 0);

    let accum = 0;
    const timings = new Map<string, { start: number; end: number }>();
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      const len = blockLengths[i];
      if (totalChars > 0 && audioDur > 0) {
        const start = (accum / totalChars) * audioDur;
        accum += len;
        const end = (accum / totalChars) * audioDur;
        timings.set(b.id, { start, end });
      } else {
        timings.set(b.id, { start: 0, end: 0 });
      }
    }
    return timings;
  }, [muted, duration, track?.durationSeconds]);

  useEffect(() => {
    if (!isCurrentTrack || !isPlaying || duration <= 0) {
      if (activeBlockId !== null) setActiveBlockId(null);
      return;
    }

    let foundId: string | null = null;
    for (const [id, timing] of blockTimings.entries()) {
      if (currentTime >= timing.start && currentTime < timing.end) {
        foundId = id;
        break;
      }
    }

    if (foundId !== activeBlockId) {
      setActiveBlockId(foundId);
      if (foundId && containerRef.current) {
        const el = containerRef.current.querySelector<HTMLElement>(`[data-mutable-block="${foundId}"]`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
    }
  }, [currentTime, duration, isPlaying, isCurrentTrack, blockTimings, activeBlockId]);

  const onSeekToBlock = useCallback(
    (range: BlockRange) => {
      // If full neural audio track is already loaded for this file:
      if (track && (fileId === undefined || track.fileId === fileId)) {
        const timing = blockTimings.get(range.id);
        if (timing) {
          seekTo(timing.start);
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
          setActiveBlockId(range.id);
          utterance.onend = () => setActiveBlockId(null);
          utterance.onerror = () => setActiveBlockId(null);
          toast.info(
            'Playing section preview. Click "Listen" in the top bar to generate full neural audio for the entire document.',
            { duration: 4000 },
          );
          return;
        }
      }

      toast.info('Click "Listen" in the top bar to generate full audio narration for this document.');
    },
    [track, fileId, blockTimings, seekTo, isPlaying, setPlaying, muted],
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
      // Sub-sentence selection within a single block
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
      activeBlockId,
      onSeekToBlock,
      registerBlock,
      unregisterBlock,
      hasAudio: Boolean(hasAudio || (track && (fileId === undefined || track.fileId === fileId))),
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
      activeBlockId,
      onSeekToBlock,
      registerBlock,
      unregisterBlock,
      hasAudio,
      track,
      fileId,
    ],
  );

  return (
    <MuteContext.Provider value={value}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-paper-alt/70 px-3.5 py-2 text-caption text-muted">
        <span className="flex items-center gap-2">
          <CheckSquare className="size-3.5 text-blue-ink" aria-hidden="true" />
          <span>
            <strong className="font-semibold text-ink">Audio muting:</strong> Hover right icon to mute line, highlight any words to <span className="font-semibold text-amber-ink">mute a specific phrase</span>, or <kbd className="rounded border border-line bg-paper px-1.5 py-0.5 text-[11px] font-medium text-ink">Ctrl + Click</kbd> for multi-line.
          </span>
        </span>
        {(muted.size > 0 || mutedPhrases.size > 0) && (
          <span className="inline-flex items-center gap-2">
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
              className="font-semibold text-blue-ink underline-offset-2 hover:underline"
            >
              Unmute all
            </button>
          </span>
        )}
      </div>

      <div
        ref={containerRef}
        onMouseUp={handleMouseUp}
        className="relative reading-column pl-2"
      >
        {selectedPhrase && floatingPos && (
          <div
            style={{ top: `${floatingPos.top}px`, left: `${floatingPos.left}px` }}
            className="absolute -translate-x-1/2 z-30 flex items-center gap-1.5 rounded-full border border-line bg-paper/95 px-3 py-1 shadow-md backdrop-blur-xs animate-rise"
          >
            <span className="text-caption font-semibold text-muted max-w-[140px] truncate">
              “{selectedPhrase}”
            </span>
            {mutedPhrases.has(narrationKey(selectedPhrase)) ? (
              <button
                type="button"
                onClick={() => {
                  onTogglePhrase?.(selectedPhrase, false);
                  setSelectedPhrase(null);
                  setFloatingPos(null);
                  window.getSelection()?.removeAllRanges();
                }}
                className="inline-flex items-center gap-1 rounded-full bg-paper-alt px-2.5 py-0.5 text-caption font-semibold text-ink hover:text-blue-ink cursor-pointer"
              >
                <Volume2 className="size-3 text-blue" />
                Unmute phrase
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onTogglePhrase?.(selectedPhrase, true);
                  setSelectedPhrase(null);
                  setFloatingPos(null);
                  window.getSelection()?.removeAllRanges();
                }}
                className="inline-flex items-center gap-1 rounded-full bg-amber-wash px-2.5 py-0.5 text-caption font-semibold text-amber-ink hover:bg-amber-wash/80 cursor-pointer"
              >
                <VolumeX className="size-3 text-amber-ink" />
                Mute phrase
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSelectedPhrase(null);
                setFloatingPos(null);
              }}
              className="text-muted hover:text-ink text-caption p-0.5 cursor-pointer"
              title="Dismiss"
            >
              <X className="size-3.5" />
            </button>
          </div>
        )}

        <Markdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
          {safeMarkdown}
        </Markdown>
      </div>

      {selectedStats.count > 0 && (
        <div
          role="region"
          aria-label="Selected passages narration actions"
          className="sticky bottom-4 z-20 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border-[1.5px] border-blue/35 bg-paper/95 px-4 py-2.5 shadow-lg backdrop-blur"
        >
          <div className="flex items-center gap-2 text-label font-semibold text-ink">
            <span className="inline-flex size-6 items-center justify-center rounded-full bg-blue text-caption font-bold text-white">
              {selectedStats.count}
            </span>
            <span>
              {selectedStats.count === 1 ? 'passage selected' : 'passages selected'} for audio control
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {selectedStats.hasUnmuted && (
              <button
                type="button"
                onClick={() => handleBatchMute(true)}
                className="inline-flex items-center gap-1.5 rounded-full bg-blue px-3.5 py-1.5 text-caption font-semibold text-white transition hover:bg-blue-ink"
              >
                <VolumeX className="size-3.5" aria-hidden="true" />
                Mute selected ({selectedStats.count})
              </button>
            )}
            {selectedStats.hasMuted && (
              <button
                type="button"
                onClick={() => handleBatchMute(false)}
                className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper-alt px-3.5 py-1.5 text-caption font-semibold text-ink transition hover:border-blue/40 hover:text-blue-ink"
              >
                <Volume2 className="size-3.5" aria-hidden="true" />
                Include in audio
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSelectedIds(new Set());
                if (typeof window !== 'undefined') {
                  window.getSelection()?.removeAllRanges();
                }
              }}
              title="Clear selection (Esc)"
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-caption font-medium text-muted transition hover:bg-paper-alt hover:text-ink"
            >
              <X className="size-3.5" aria-hidden="true" />
              Clear
            </button>
          </div>
        </div>
      )}
    </MuteContext.Provider>
  );
}
