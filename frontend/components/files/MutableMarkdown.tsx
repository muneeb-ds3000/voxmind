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

import { CheckSquare, ImageIcon, Volume2, VolumeX, X } from 'lucide-react';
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
import { cn } from '@/lib/utils/cn';
import {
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
  selectedIds: Set<string>;
  onToggle: (lines: string[], mute: boolean) => void;
  onBlockClick: (e: ReactMouseEvent<HTMLDivElement>, range: BlockRange) => void;
  source: string;
  inlineImagesByEndLine: Map<number, ParsedImage[]>;
}

const MuteContext = createContext<MuteState>({
  muted: new Set(),
  selectedIds: new Set(),
  onToggle: () => {},
  onBlockClick: () => {},
  source: '',
  inlineImagesByEndLine: new Map(),
});

/**
 * Deterministically match analyzed embedded images to their natural lead-in
 * paragraphs in the document body so diagrams appear inline where they belong
 * in the reading flow (as well as in the bottom reference gallery).
 */
export function computeInlineImagePlacements(
  source: string,
  images?: ParsedImage[],
): Map<number, ParsedImage[]> {
  const placements = new Map<number, ParsedImage[]>();
  if (!source || !images || images.length === 0) return placements;

  const rawLines = source.split('\n');
  interface CandidateBlock {
    startLine: number;
    endLine: number;
    text: string;
    isHeading: boolean;
  }

  const blocks: CandidateBlock[] = [];
  let inFence = false;
  let i = 0;

  while (i < rawLines.length) {
    const line = rawLines[i] ?? '';
    const trimmed = line.trim();

    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      i += 1;
      continue;
    }
    if (inFence || !trimmed) {
      i += 1;
      continue;
    }
    // Skip list items and markdown table rows — diagrams sit between prose blocks
    if (/^(?:[-*+]\s|\d+\.\s|\|)/.test(trimmed)) {
      i += 1;
      continue;
    }

    if (/^#{1,4}\s+/.test(trimmed)) {
      blocks.push({
        startLine: i + 1,
        endLine: i + 1,
        text: trimmed,
        isHeading: true,
      });
      i += 1;
      continue;
    }

    const startLine = i + 1;
    const textParts: string[] = [trimmed];
    while (i + 1 < rawLines.length) {
      const nextTrimmed = (rawLines[i + 1] ?? '').trim();
      if (
        !nextTrimmed ||
        /^```/.test(nextTrimmed) ||
        /^#{1,4}\s+/.test(nextTrimmed) ||
        /^(?:[-*+]\s|\d+\.\s|\|)/.test(nextTrimmed)
      ) {
        break;
      }
      textParts.push(nextTrimmed);
      i += 1;
    }
    const endLine = i + 1;
    blocks.push({
      startLine,
      endLine,
      text: textParts.join(' '),
      isHeading: false,
    });
    i += 1;
  }

  if (blocks.length === 0) return placements;

  const scored: { endLine: number; score: number }[] = [];
  for (let idx = 0; idx < blocks.length; idx++) {
    const b = blocks[idx]!;
    if (b.isHeading) continue;

    const prev = idx > 0 ? blocks[idx - 1] : undefined;
    const prevIsStructureHeading =
      prev?.isHeading &&
      /\b(?:structure|architecture|diagram|figure|overview|workflow|visual)\b/i.test(
        prev.text,
      );

    let score = 1;
    if (
      /\b(?:diagram|figure|illustration|flowchart|shown\s+below|image\s+below|pictured\s+below)\b/i.test(
        b.text,
      )
    ) {
      score = 3;
    } else if (
      prevIsStructureHeading ||
      (/\b(?:structure|components|architecture|consists\s+of|illustrated|following\s+example)\b/i.test(
        b.text,
      ) &&
        b.text.endsWith(':'))
    ) {
      score = 2;
    }
    scored.push({ endLine: b.endLine, score });
  }

  if (scored.length === 0) return placements;

  const chosenLines: number[] = [];
  const tryPick = (endLine: number) => {
    if (chosenLines.length >= images.length) return;
    if (chosenLines.some((l) => Math.abs(l - endLine) < 3)) return;
    chosenLines.push(endLine);
  };

  for (const item of scored.filter((s) => s.score === 3)) {
    tryPick(item.endLine);
  }
  for (const item of scored.filter((s) => s.score === 2)) {
    tryPick(item.endLine);
  }

  // For documents with up to 6 images, distribute any remaining images across prose blocks
  if (chosenLines.length < images.length && images.length <= 6) {
    const remaining = scored.filter((s) => !chosenLines.includes(s.endLine));
    const needed = images.length - chosenLines.length;
    for (let k = 0; k < needed && remaining.length > 0; k++) {
      const pickIdx = Math.min(
        remaining.length - 1,
        Math.floor(((k + 1) * remaining.length) / (needed + 1)),
      );
      const candidate = remaining[pickIdx];
      if (candidate && !chosenLines.includes(candidate.endLine)) {
        chosenLines.push(candidate.endLine);
      }
    }
  }

  chosenLines.sort((a, b) => a - b);

  chosenLines.forEach((endLine, idx) => {
    const img = images[idx];
    if (!img) return;
    const existing = placements.get(endLine) ?? [];
    existing.push(img);
    placements.set(endLine, existing);
  });

  return placements;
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
 * Called at module scope, so each returned component has one identity for the
 * lifetime of the page.
 */
function mutable(render: (kids: ReactNode) => ReactNode, allowInlineImages = false) {
  return function Block({ children, node }: { children?: ReactNode; node?: unknown }) {
    const {
      muted,
      selectedIds,
      onToggle,
      onBlockClick,
      source,
      inlineImagesByEndLine,
    } = useContext(MuteContext);
    const range = getBlockRange(node, source);

    if (!range) return <>{render(children)}</>;

    const { id, startLine, endLine, lines } = range;
    const isMuted = lines.every((l) => muted.has(narrationKey(l)));
    const isSelected = selectedIds.has(id);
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
            'group relative -mx-2 rounded-md px-2 py-0.5 transition-colors duration-150',
            isSelected && 'bg-blue-wash/55 ring-2 ring-blue/45',
            !isSelected && 'hover:bg-paper-alt/60',
          )}
        >
          <div
            className={cn(
              'transition-opacity duration-150 pr-8',
              isMuted && 'opacity-45 line-through decoration-muted/60',
            )}
          >
            {render(children)}
          </div>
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
              'absolute right-1.5 top-1.5 z-10 flex size-7 items-center justify-center rounded-md border text-muted transition-all duration-150',
              'border-line/70 bg-paper shadow-2xs hover:border-line hover:bg-paper-alt hover:text-ink hover:scale-105',
              'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
              (isMuted || isSelected) && 'opacity-100 border-blue/40 bg-blue-wash text-blue-ink font-semibold',
            )}
          >
            {isMuted ? (
              <VolumeX className="size-3.5" aria-hidden="true" />
            ) : (
              <Volume2 className="size-3.5" aria-hidden="true" />
            )}
          </button>
        </div>

        {attachedImages &&
          attachedImages.map((img) => {
            const { prose, imageText } = splitImageText(img.description);
            return (
              <aside
                key={`inline-image-${img.index}`}
                aria-label={`Embedded image ${img.index} description`}
                className="my-4 rounded-xl border-[1.5px] border-blue/30 bg-blue-wash/25 p-4 shadow-2xs"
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
  h1: mutable((k) => (
    <h2 className="mt-6 mb-2 text-lg font-semibold text-ink first:mt-0">{k}</h2>
  )),
  h2: mutable((k) => (
    <h2 className="mt-6 mb-2 text-lg font-semibold text-ink first:mt-0">{k}</h2>
  )),
  h3: mutable((k) => (
    <h3 className="mt-5 mb-2 text-base font-semibold text-ink first:mt-0">{k}</h3>
  )),
  h4: mutable((k) => (
    <h4 className="mt-4 mb-1 text-base font-medium text-ink first:mt-0">{k}</h4>
  )),
  p: mutable((k) => <p className="mt-3 first:mt-0">{k}</p>, true),
  ul: ({ children }: { children?: ReactNode }) => (
    <ul className="mt-3 list-disc space-y-1.5 pl-5 first:mt-0">{children}</ul>
  ),
  ol: ({ children }: { children?: ReactNode }) => (
    <ol className="mt-3 list-decimal space-y-1.5 pl-5 first:mt-0">{children}</ol>
  ),
  li: mutable((k) => <li className="pl-1">{k}</li>),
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
  onToggle,
  images,
}: {
  children: string;
  muted: Set<string>;
  /** Given the block's source lines and whether they should now be muted. */
  onToggle: (lines: string[], mute: boolean) => void;
  /** Optional parsed embedded images to display inline where diagrams appear. */
  images?: ParsedImage[];
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const lastClickedLineRef = useRef<number | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Escape raw HTML tag examples while preserving exact 1-to-1 line numbering.
  const safeMarkdown = useMemo(() => escapeRawHtmlTags(children), [children]);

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

  // Also allow native mouse drag / text selection across multiple lines to select
  // the intersected blocks for 1-click batch muting.
  const handleMouseUp = useCallback(() => {
    if (typeof window === 'undefined' || !containerRef.current) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
    if (sel.rangeCount === 0) return;

    const domRange = sel.getRangeAt(0);
    if (!containerRef.current.contains(domRange.commonAncestorContainer)) return;

    const nodes = containerRef.current.querySelectorAll<HTMLElement>(
      '[data-mutable-block]',
    );
    const matched: string[] = [];
    nodes.forEach((el) => {
      // Avoid double-counting a parent <li> if a nested block inside it is already matched
      if (el.querySelector('[data-mutable-block]')) return;
      const id = el.dataset.mutableBlock;
      if (id && domRange.intersectsNode(el)) {
        matched.push(id);
      }
    });

    if (matched.length >= 1) {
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
      selectedIds,
      onToggle,
      onBlockClick,
      source: children,
      inlineImagesByEndLine,
    }),
    [muted, selectedIds, onToggle, onBlockClick, children, inlineImagesByEndLine],
  );

  return (
    <MuteContext.Provider value={value}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-paper-alt/70 px-3.5 py-2 text-caption text-muted">
        <span className="flex items-center gap-2">
          <CheckSquare className="size-3.5 text-blue-ink" aria-hidden="true" />
          <span>
            <strong className="font-semibold text-ink">Audio muting:</strong> Hover any line for its speaker icon, or{' '}
            <kbd className="rounded border border-line bg-paper px-1.5 py-0.5 text-[11px] font-medium text-ink">
              Ctrl + Click
            </kbd>{' '}
            / highlight multiple lines to mute them together.
          </span>
        </span>
        {muted.size > 0 && (
          <span className="inline-flex items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-blue-wash px-2.5 py-0.5 font-semibold text-blue-ink">
              <VolumeX className="size-3" aria-hidden="true" />
              {muted.size} {muted.size === 1 ? 'line' : 'lines'} muted
            </span>
            <button
              type="button"
              onClick={() => onToggle(Array.from(muted), false)}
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
        className="reading-column pl-2"
      >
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
