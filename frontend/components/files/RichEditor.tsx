'use client';

/**
 * Editing the document the way a word processor does — with direct Markdown
 * source escape, Find & Replace, Visual Diagram Analysis editing, and inline
 * local Gemma AI Selection Rewrite.
 *
 * Markdown remains the single source of truth across viewer, narrator, and
 * Word export (`markdownHtml` + `parseExtractedText`).
 */

import {
  Bold,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Code,
  Code2,
  FileCode2,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Italic,
  List,
  ListOrdered,
  Maximize2,
  Minimize2,
  Minus,
  Quote,
  Redo2,
  Replace,
  RotateCcw,
  Search,
  Sparkles,
  Strikethrough,
  Table as TableIcon,
  Undo2,
  X,
} from 'lucide-react';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import type { Node as PmNode } from '@tiptap/pm/model';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import { EmbeddedDiagramExtension } from '@/components/files/EmbeddedDiagramExtension';
import { Button } from '@/components/ui/Button';
import { filesApi } from '@/lib/api/endpoints';
import { cn } from '@/lib/utils/cn';
import {
  buildEditorHtmlWithDiagrams,
  stripDiagramPlaceholders,
} from '@/lib/utils/editorDiagrams';
import {
  EDITOR_PARSE_OPTIONS,
  htmlToMarkdown,
  isMeaningfullyDifferent,
  markdownToHtml,
} from '@/lib/utils/markdownHtml';
import type { ParsedImage } from '@/lib/utils/parseExtractedText';
import { computeTextDiff } from '@/lib/utils/textDiff';
import type { OutputMode } from '@/types/api';

export interface AiRewriteParams {
  selection: string;
  instruction: string;
  contextBefore: string;
  contextAfter: string;
}

export interface RichEditorProps {
  initialText: string;
  saving: boolean;
  onSave: (text: string, updatedImages?: ParsedImage[]) => void;
  onCancel: () => void;
  /**
   * Reported upward because navigation exits (tab switch, Edit toggle,
   * browser close) live outside this component.
   */
  onDirtyChange?: (dirty: boolean) => void;
  /** Optional embedded diagram descriptions when editing `full_text`. */
  embeddedImages?: ParsedImage[];
  /** File ID used to render embedded diagram thumbnails inside the editor. */
  fileId?: number;
  /** Output mode context for telemetry labels and AI rewrite grounding. */
  mode?: OutputMode;
  /** When non-null, indicates an in-place Per-Section Quick Edit session. */
  sectionLabel?: string | null;
  /** Compact height preset for inline section editing. */
  compact?: boolean;
  /** Whether local Ollama Gemma selection rewrite is available on this tier. */
  canAiRewrite?: boolean;
  /** Callback invoking `/api/files/{id}/rewrite-selection`. */
  onAiRewrite?: (params: AiRewriteParams) => Promise<string>;
}

interface TextMatch {
  from: number;
  to: number;
}

interface CapturedSelection {
  from: number;
  to: number;
  text: string;
  contextBefore: string;
  contextAfter: string;
  viewMode: 'visual' | 'markdown';
  isInlineSlice: boolean;
}

const AI_PRESETS: { id: string; label: string; instruction: string }[] = [
  {
    id: 'fix-ocr',
    label: 'Fix OCR',
    instruction:
      'Fix any OCR typos, broken hyphenation, or weird spacing errors while preserving exact facts and wording.',
  },
  {
    id: 'clarify',
    label: 'Clarify',
    instruction:
      'Rewrite clearly in smooth, plain English while keeping every technical fact accurate.',
  },
  {
    id: 'shorten',
    label: 'Shorten',
    instruction: 'Condense concisely into fewer words without losing key facts.',
  },
  {
    id: 'expand',
    label: 'Expand',
    instruction: 'Elaborate slightly for clarity with smooth explanatory prose.',
  },
  {
    id: 'bullets',
    label: 'Bullets',
    instruction: 'Convert this passage into crisp Markdown bullet points.',
  },
];

function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).length;
}

function formatAudioEstimate(words: number): string {
  if (words <= 0) return '0s';
  const totalSeconds = Math.max(1, Math.round((words / 150) * 60));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  if (mins === 0) return `${secs}s`;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

/**
 * Walk every ProseMirror textblock and map character offsets inside that block's
 * concatenated text back to exact ProseMirror document positions so Find & Replace
 * works accurately even across bold/italic/code mark boundaries.
 */
function collectVisualMatches(
  doc: PmNode,
  query: string,
  caseSensitive: boolean,
): TextMatch[] {
  if (!query) return [];
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: TextMatch[] = [];

  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;

    let buf = '';
    const segments: { textStart: number; textEnd: number; pmStart: number }[] = [];

    node.descendants((child, childOffset) => {
      if (child.isText && child.text) {
        const textStart = buf.length;
        buf += child.text;
        segments.push({
          textStart,
          textEnd: buf.length,
          pmStart: pos + 1 + childOffset,
        });
      }
      return false;
    });

    if (!buf) return false;
    const haystack = caseSensitive ? buf : buf.toLowerCase();
    let idx = 0;

    while (idx <= haystack.length - needle.length) {
      const found = haystack.indexOf(needle, idx);
      if (found === -1) break;
      const endOffset = found + needle.length;

      const startSeg = segments.find(
        (s) => found >= s.textStart && found < s.textEnd,
      );
      const endSeg = segments.find(
        (s) => endOffset > s.textStart && endOffset <= s.textEnd,
      );

      if (startSeg && endSeg) {
        matches.push({
          from: startSeg.pmStart + (found - startSeg.textStart),
          to: endSeg.pmStart + (endOffset - endSeg.textStart),
        });
      }
      idx = found + Math.max(1, needle.length);
    }

    return false;
  });

  return matches;
}

function syncImagesFromDoc(doc: PmNode, current: ParsedImage[]): ParsedImage[] {
  if (current.length === 0) return current;
  const byIndex = new Map<number, string>();
  doc.descendants((node) => {
    if (node.type.name === 'embeddedDiagram') {
      const idx = Number(node.attrs.index);
      if (Number.isFinite(idx)) {
        byIndex.set(idx, String(node.attrs.description ?? ''));
      }
    }
    return true;
  });
  if (byIndex.size === 0) return current;
  let changed = false;
  const next = current.map((img) => {
    const updated = byIndex.get(img.index);
    if (updated !== undefined && updated !== img.description) {
      changed = true;
      return { ...img, description: updated };
    }
    return img;
  });
  return changed ? next : current;
}

function collectSourceMatches(
  text: string,
  query: string,
  caseSensitive: boolean,
): TextMatch[] {
  if (!query) return [];
  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: TextMatch[] = [];
  let idx = 0;
  while (idx <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, idx);
    if (found === -1) break;
    matches.push({ from: found, to: found + needle.length });
    idx = found + Math.max(1, needle.length);
  }
  return matches;
}

export function RichEditor({
  initialText,
  saving,
  onSave,
  onCancel,
  onDirtyChange,
  embeddedImages,
  fileId,
  mode = 'full_text',
  sectionLabel = null,
  compact = false,
  canAiRewrite = false,
  onAiRewrite,
}: RichEditorProps) {
  const baselineRef = useRef(initialText);
  const [initialWords, setInitialWords] = useState(() => countWords(initialText));
  const initialImages = useMemo(
    () => embeddedImages?.map((img) => ({ ...img })) ?? [],
    [embeddedImages],
  );
  const initialHtml = useMemo(
    () => buildEditorHtmlWithDiagrams(initialText, initialImages, fileId, initialImages),
    [initialText, initialImages, fileId],
  );

  const [viewMode, setViewMode] = useState<'visual' | 'markdown'>('visual');
  const [sourceText, setSourceText] = useState(initialText);
  const [imagesState, setImagesState] = useState<ParsedImage[]>(
    () => embeddedImages?.map((img) => ({ ...img })) ?? [],
  );
  const [imagesOpen, setImagesOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const [dirty, setDirty] = useState(false);
  const [wordCount, setWordCount] = useState(() => countWords(initialText));

  // Find & Replace state
  const [showFind, setShowFind] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceQuery, setReplaceQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const sourceTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Inline AI Selection Rewrite state
  const [selection, setSelection] = useState<CapturedSelection | null>(null);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [customInstruction, setCustomInstruction] = useState('');
  const [lastInstruction, setLastInstruction] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<string | null>(null);

  const lastSyncedHtmlRef = useRef<string | null>(null);
  const dirtyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const viewModeRef = useRef(viewMode);
  const imagesStateRef = useRef(imagesState);

  useEffect(() => {
    viewModeRef.current = viewMode;
    imagesStateRef.current = imagesState;
  }, [viewMode, imagesState]);

  const imagesHaveChanges = useCallback(
    (imgs: ParsedImage[]) => {
      if (imgs.length !== initialImages.length) return true;
      return imgs.some((img, i) => img.description.trim() !== initialImages[i]?.description.trim());
    },
    [initialImages],
  );

  const evaluateMetrics = useCallback(
    (mdText: string, imgs: ParsedImage[]) => {
      const nextDirty =
        isMeaningfullyDifferent(baselineRef.current, mdText) || imagesHaveChanges(imgs);
      setDirty(nextDirty);
      setWordCount(countWords(mdText));
    },
    [imagesHaveChanges],
  );

  const editor = useEditor({
    extensions: [
      StarterKit,
      TableKit.configure({ table: { resizable: true } }),
      EmbeddedDiagramExtension,
    ],
    content: initialHtml,
    immediatelyRender: false,
    parseOptions: EDITOR_PARSE_OPTIONS,
    editorProps: {
      attributes: {
        class: cn(
          'reading-column rich-editor focus:outline-none',
          compact ? 'min-h-[12rem]' : 'min-h-[24rem]',
        ),
        'aria-label': sectionLabel ? `Section editor: ${sectionLabel}` : 'Document text',
      },
    },
    onUpdate: ({ editor: ed }) => {
      if (dirtyTimerRef.current) clearTimeout(dirtyTimerRef.current);
      dirtyTimerRef.current = setTimeout(() => {
        if (viewModeRef.current === 'visual') {
          const currentMd = htmlToMarkdown(stripDiagramPlaceholders(ed.getHTML()));
          const nextImages = syncImagesFromDoc(ed.state.doc, imagesStateRef.current);
          if (nextImages !== imagesStateRef.current) {
            imagesStateRef.current = nextImages;
            setImagesState(nextImages);
          }
          evaluateMetrics(currentMd, nextImages);
        }
      }, 150);
    },
    onSelectionUpdate: ({ editor: ed }) => {
      if (viewModeRef.current !== 'visual' || !canAiRewrite || !onAiRewrite) return;
      const { from, to, empty } = ed.state.selection;
      if (empty || to - from < 3) {
        if (!aiLoading && aiResult === null) {
          setSelection(null);
        }
        return;
      }
      const selected = ed.state.doc.textBetween(from, to, '\n').trim();
      if (selected.length < 3) {
        if (!aiLoading && aiResult === null) {
          setSelection(null);
        }
        return;
      }
      const beforeFrom = Math.max(0, from - 400);
      const afterTo = Math.min(ed.state.doc.content.size, to + 400);
      const $from = ed.state.doc.resolve(from);
      const blockText = $from.parent.textContent;
      const isInlineSlice =
        !selected.includes('\n') && blockText.trim() !== selected;

      setSelection({
        from,
        to,
        text: selected,
        contextBefore: ed.state.doc.textBetween(beforeFrom, from, '\n'),
        contextAfter: ed.state.doc.textBetween(to, afterTo, '\n'),
        viewMode: 'visual',
        isInlineSlice,
      });
      setAiError(null);
    },
  });

  // Reset baselines only when initialHtml actually changes from parent (not on Undo back to clean)
  useEffect(() => {
    if (!editor || dirty) return;
    if (lastSyncedHtmlRef.current === initialHtml) return;
    lastSyncedHtmlRef.current = initialHtml;
    editor.commands.setContent(initialHtml, {
      emitUpdate: false,
      parseOptions: EDITOR_PARSE_OPTIONS,
    });
    const canonical = htmlToMarkdown(stripDiagramPlaceholders(editor.getHTML()));
    baselineRef.current = canonical;
    const nextInitialWords = countWords(canonical);
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      setInitialWords(nextInitialWords);
      setWordCount(nextInitialWords);
      setSourceText(initialText);
    });
    return () => {
      cancelled = true;
    };
  }, [editor, initialHtml, initialText, dirty]);

  useEffect(() => {
    if (!expanded || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [expanded]);

  useEffect(() => {
    if (dirty) return;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) setImagesState(initialImages);
    });
    return () => {
      cancelled = true;
    };
  }, [initialImages, dirty]);

  useEffect(() => {
    return () => {
      if (dirtyTimerRef.current) clearTimeout(dirtyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const currentMarkdown = useCallback(() => {
    if (viewMode === 'markdown') return sourceText;
    if (!editor) return initialText;
    return htmlToMarkdown(stripDiagramPlaceholders(editor.getHTML()));
  }, [editor, initialText, sourceText, viewMode]);

  const handleImageDescriptionChange = (index: number, nextDescription: string) => {
    const next = imagesState.map((img) =>
      img.index === index ? { ...img, description: nextDescription } : img,
    );
    setImagesState(next);
    evaluateMetrics(currentMarkdown(), next);
  };

  const handleResetImage = (index: number) => {
    const orig = initialImages.find((img) => img.index === index);
    if (!orig) return;
    handleImageDescriptionChange(index, orig.description);
  };

  const switchViewMode = (nextMode: 'visual' | 'markdown') => {
    if (nextMode === viewMode) return;
    setAiResult(null);
    setAiError(null);
    setSelection(null);

    if (nextMode === 'markdown') {
      const md = editor
        ? htmlToMarkdown(stripDiagramPlaceholders(editor.getHTML()))
        : sourceText;
      const latestImages = editor
        ? syncImagesFromDoc(editor.state.doc, imagesState)
        : imagesState;
      if (latestImages !== imagesState) {
        imagesStateRef.current = latestImages;
        setImagesState(latestImages);
      }
      setSourceText(md);
      setViewMode('markdown');
      evaluateMetrics(md, latestImages);
    } else {
      if (editor) {
        const html = buildEditorHtmlWithDiagrams(
          sourceText,
          imagesState,
          fileId,
          initialImages,
        );
        editor.commands.setContent(html, {
          emitUpdate: false,
          parseOptions: EDITOR_PARSE_OPTIONS,
        });
        const normalized = htmlToMarkdown(stripDiagramPlaceholders(editor.getHTML()));
        evaluateMetrics(normalized, imagesState);
      }
      setViewMode('visual');
    }
  };

  const handleTriggerSave = useCallback(() => {
    const liveImages =
      viewMode === 'visual' && editor
        ? syncImagesFromDoc(editor.state.doc, imagesState)
        : imagesState;
    const isActuallyDirty = dirty || imagesHaveChanges(liveImages);
    if (saving || !isActuallyDirty) return;
    const md = currentMarkdown();
    const shouldIncludeImages = Boolean(
      embeddedImages && embeddedImages.length > 0 && imagesHaveChanges(liveImages),
    );
    onSave(md, shouldIncludeImages ? liveImages : undefined);
  }, [
    currentMarkdown,
    dirty,
    editor,
    embeddedImages,
    imagesHaveChanges,
    imagesState,
    onSave,
    saving,
    viewMode,
  ]);

  // --------------------------------------------------------------------------
  // Find & Replace Logic (Visual ProseMirror & Markdown Source)
  // --------------------------------------------------------------------------
  const matches = useMemo(() => {
    if (!showFind || !findQuery) return [];
    if (viewMode === 'markdown') {
      return collectSourceMatches(sourceText, findQuery, caseSensitive);
    }
    if (!editor) return [];
    return collectVisualMatches(editor.state.doc, findQuery, caseSensitive);
  }, [caseSensitive, editor, findQuery, showFind, sourceText, viewMode]);

  const safeMatchIdx =
    matches.length > 0 ? Math.min(activeMatchIdx, matches.length - 1) : 0;

  const focusMatch = useCallback(
    (match: TextMatch) => {
      if (viewMode === 'markdown') {
        const ta = sourceTextareaRef.current;
        if (!ta) return;
        ta.focus();
        ta.setSelectionRange(match.from, match.to);
        return;
      }
      if (!editor) return;
      editor.chain().focus().setTextSelection(match).scrollIntoView().run();
    },
    [editor, viewMode],
  );

  const stepMatch = (delta: 1 | -1) => {
    if (matches.length === 0) return;
    const next = (safeMatchIdx + delta + matches.length) % matches.length;
    setActiveMatchIdx(next);
    focusMatch(matches[next]);
  };

  const handleReplaceCurrent = () => {
    if (matches.length === 0) return;
    const target = matches[safeMatchIdx];
    if (!target) return;

    if (viewMode === 'markdown') {
      const next =
        sourceText.slice(0, target.from) + replaceQuery + sourceText.slice(target.to);
      setSourceText(next);
      evaluateMetrics(next, imagesState);
      setTimeout(() => {
        const ta = sourceTextareaRef.current;
        if (ta) {
          ta.focus();
          const pos = target.from + replaceQuery.length;
          ta.setSelectionRange(pos, pos);
        }
      }, 0);
      return;
    }

    if (!editor) return;
    editor.chain().focus().insertContentAt(target, replaceQuery).run();
    const updatedMd = htmlToMarkdown(stripDiagramPlaceholders(editor.getHTML()));
    evaluateMetrics(updatedMd, imagesState);
  };

  const handleReplaceAll = () => {
    if (matches.length === 0) return;

    if (viewMode === 'markdown') {
      let next = sourceText;
      for (let i = matches.length - 1; i >= 0; i -= 1) {
        const m = matches[i];
        next = next.slice(0, m.from) + replaceQuery + next.slice(m.to);
      }
      setSourceText(next);
      evaluateMetrics(next, imagesState);
      setActiveMatchIdx(0);
      return;
    }

    if (!editor) return;
    const tr = editor.state.tr;
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      const m = matches[i];
      tr.insertText(replaceQuery, m.from, m.to);
    }
    editor.view.dispatch(tr);
    const updatedMd = htmlToMarkdown(stripDiagramPlaceholders(editor.getHTML()));
    evaluateMetrics(updatedMd, imagesState);
    setActiveMatchIdx(0);
  };

  // --------------------------------------------------------------------------
  // Inline Selection AI Rewrite
  // --------------------------------------------------------------------------
  const captureSourceSelection = () => {
    const ta = sourceTextareaRef.current;
    if (!ta || !canAiRewrite || !onAiRewrite) return;
    const from = ta.selectionStart;
    const to = ta.selectionEnd;
    if (to - from < 3) {
      if (!aiLoading && aiResult === null) setSelection(null);
      return;
    }
    const text = sourceText.slice(from, to).trim();
    if (text.length < 3) return;
    setSelection({
      from,
      to,
      text,
      contextBefore: sourceText.slice(Math.max(0, from - 400), from),
      contextAfter: sourceText.slice(to, Math.min(sourceText.length, to + 400)),
      viewMode: 'markdown',
      isInlineSlice: !text.includes('\n'),
    });
    setAiError(null);
  };

  const runAiRewrite = async (instruction: string) => {
    if (!selection || !onAiRewrite || !instruction.trim()) return;
    setAiLoading(true);
    setAiError(null);
    setLastInstruction(instruction.trim());
    try {
      const rewritten = await onAiRewrite({
        selection: selection.text,
        instruction: instruction.trim(),
        contextBefore: selection.contextBefore,
        contextAfter: selection.contextAfter,
      });
      setAiResult(rewritten);
    } catch (e) {
      setAiError(e instanceof Error ? e.message : 'AI rewrite failed.');
    } finally {
      setAiLoading(false);
    }
  };

  const applyAiResult = () => {
    if (!selection || aiResult === null) return;

    if (selection.viewMode === 'markdown' || viewMode === 'markdown') {
      const next =
        sourceText.slice(0, selection.from) +
        aiResult +
        sourceText.slice(selection.to);
      setSourceText(next);
      evaluateMetrics(next, imagesState);
    } else if (editor) {
      let htmlToInsert = markdownToHtml(aiResult).trim();
      const singleParagraphMatch = /^<p>([\s\S]*)<\/p>$/i.exec(htmlToInsert);
      const hasBlockTag =
        /<(?:h[1-6]|ul|ol|li|blockquote|pre|table|hr)\b/i.test(htmlToInsert);
      if (selection.isInlineSlice && singleParagraphMatch && !hasBlockTag) {
        htmlToInsert = singleParagraphMatch[1];
      }
      editor
        .chain()
        .focus()
        .insertContentAt({ from: selection.from, to: selection.to }, htmlToInsert)
        .run();
      const updatedMd = htmlToMarkdown(stripDiagramPlaceholders(editor.getHTML()));
      evaluateMetrics(updatedMd, imagesState);
    }

    setAiResult(null);
    setAiError(null);
    setCustomInstruction('');
    setSelection(null);
    setAiDrawerOpen(false);
  };

  const dismissAiBar = () => {
    setAiResult(null);
    setAiError(null);
    setAiDrawerOpen(false);
  };

  const handleContainerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      handleTriggerSave();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      if (showFind) {
        setShowFind(false);
      } else {
        setShowFind(true);
        setTimeout(() => findInputRef.current?.focus(), 0);
      }
      return;
    }
    if (e.key === 'Escape') {
      if (aiResult !== null || aiDrawerOpen) {
        e.preventDefault();
        dismissAiBar();
      } else if (showFind) {
        e.preventDefault();
        setShowFind(false);
      } else if (expanded) {
        e.preventDefault();
        setExpanded(false);
      } else {
        e.preventDefault();
        onCancel();
      }
    }
  };

  const wordDelta = wordCount - initialWords;
  const aiPreviewDiff = useMemo(() => {
    if (!selection || aiResult === null) return null;
    return computeTextDiff(selection.text, aiResult);
  }, [aiResult, selection]);

  const showAiStrip =
    canAiRewrite &&
    onAiRewrite &&
    (aiDrawerOpen || Boolean(selection) || aiLoading || aiResult !== null || Boolean(aiError));

  const editorShell = (
    <div
      onKeyDown={handleContainerKeyDown}
      className={cn(
        expanded
          ? 'fixed inset-0 z-50 flex flex-col bg-paper'
          : 'rounded-lg border bg-card shadow-card transition-colors',
        !expanded && (sectionLabel ? 'border-blue/40 ring-1 ring-blue/15' : 'border-line'),
      )}
    >
      {/* Top Sticky Save/Telemetry, Formatting & Drawer Header */}
      <div
        className={cn(
          'border-b border-line bg-card/95 backdrop-blur-xs',
          expanded ? 'shrink-0' : 'sticky top-14 z-20 rounded-t-lg',
        )}
      >
        {/* Top Action & Telemetry Bar (Cancel / Save pinned at top) */}
        <div
          className={cn(
            'flex flex-wrap items-center justify-between gap-2.5 border-b px-4 py-2',
            sectionLabel ? 'border-blue/15 bg-blue-wash/40' : 'border-line/70 bg-paper-alt/80',
            !expanded && 'rounded-t-lg',
          )}
        >
          <div className="flex flex-wrap items-center gap-2 text-caption text-muted">
            {sectionLabel ? (
              <span className="font-semibold text-blue-ink">
                Quick Section Edit · {sectionLabel}
              </span>
            ) : (
              <span className="font-semibold text-ink">
                {expanded ? 'Focus Editor' : 'Editing document'}
              </span>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-mono font-medium text-ink">
              {wordCount.toLocaleString()} {wordCount === 1 ? 'word' : 'words'}
            </span>
            {wordDelta !== 0 && (
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold',
                  wordDelta > 0
                    ? 'bg-mint-wash text-mint-ink'
                    : 'bg-sunny-wash text-amber-ink',
                )}
              >
                {wordDelta > 0 ? `+${wordDelta}` : wordDelta}
              </span>
            )}
            <span className="hidden sm:inline" aria-hidden="true">
              ·
            </span>
            <span className="hidden sm:inline">
              ~{formatAudioEstimate(wordCount)} narration
            </span>
            <span className="hidden lg:inline" aria-hidden="true">
              ·
            </span>
            <span className="hidden text-[11px] lg:inline">
              Ctrl+S save · Ctrl+F find · {expanded ? 'Esc exit focus' : 'Esc cancel'}
            </span>
            {dirty && (
              <span className="rounded-full bg-sunny-wash px-2 py-0.5 text-[10px] font-semibold text-amber-ink">
                Unsaved
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
              Cancel
            </Button>
            <Button
              size="sm"
              loading={saving}
              disabled={!dirty || saving}
              onClick={handleTriggerSave}
            >
              Save
            </Button>
          </div>
        </div>

        <Toolbar
          editor={editor}
          viewMode={viewMode}
          onToggleViewMode={switchViewMode}
          showFind={showFind}
          onToggleFind={() => {
            setShowFind((v) => !v);
            setTimeout(() => findInputRef.current?.focus(), 0);
          }}
          expanded={expanded}
          onToggleExpanded={() => setExpanded((v) => !v)}
          canAiRewrite={Boolean(canAiRewrite && onAiRewrite)}
          hasSelection={Boolean(selection)}
          aiOpen={Boolean(showAiStrip)}
          onToggleAi={() => setAiDrawerOpen((v) => !v)}
        />

        {/* Find & Replace Drawer */}
        {showFind && (
          <div className="flex flex-wrap items-center gap-2 border-t border-line bg-paper-alt px-3 py-2 text-xs">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2 size-3.5 text-muted" />
              <input
                ref={findInputRef}
                type="text"
                value={findQuery}
                onChange={(e) => {
                  setFindQuery(e.target.value);
                  setActiveMatchIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    stepMatch(e.shiftKey ? -1 : 1);
                  }
                }}
                placeholder="Find..."
                className="h-7 w-44 rounded-md border border-line bg-card pl-7 pr-2 text-xs text-ink placeholder:text-muted focus:border-blue focus:outline-none"
                aria-label="Find text"
              />
            </div>

            <button
              type="button"
              onClick={() => setCaseSensitive((v) => !v)}
              title="Match case"
              className={cn(
                'h-7 rounded-md border px-2 font-mono text-[11px] font-semibold transition-colors',
                caseSensitive
                  ? 'border-blue bg-blue-wash text-blue-ink'
                  : 'border-line bg-card text-muted hover:text-ink',
              )}
            >
              Aa
            </button>

            <span className="min-w-[4.5rem] text-center font-mono text-[11px] text-muted">
              {findQuery
                ? matches.length > 0
                  ? `${safeMatchIdx + 1} / ${matches.length}`
                  : '0 matches'
                : 'Type to find'}
            </span>

            <div className="flex items-center gap-0.5">
              <button
                type="button"
                disabled={matches.length === 0}
                onClick={() => stepMatch(-1)}
                title="Previous match (Shift+Enter)"
                className="flex h-7 w-7 items-center justify-center rounded-md border border-line bg-card text-ink hover:bg-paper disabled:opacity-40"
              >
                <ChevronLeft className="size-3.5" />
              </button>
              <button
                type="button"
                disabled={matches.length === 0}
                onClick={() => stepMatch(1)}
                title="Next match (Enter)"
                className="flex h-7 w-7 items-center justify-center rounded-md border border-line bg-card text-ink hover:bg-paper disabled:opacity-40"
              >
                <ChevronRight className="size-3.5" />
              </button>
            </div>

            <div className="relative flex items-center">
              <Replace className="pointer-events-none absolute left-2 size-3.5 text-muted" />
              <input
                type="text"
                value={replaceQuery}
                onChange={(e) => setReplaceQuery(e.target.value)}
                placeholder="Replace with..."
                className="h-7 w-40 rounded-md border border-line bg-card pl-7 pr-2 text-xs text-ink placeholder:text-muted focus:border-blue focus:outline-none"
                aria-label="Replacement text"
              />
            </div>

            <Button
              size="sm"
              variant="secondary"
              disabled={matches.length === 0}
              onClick={handleReplaceCurrent}
              className="h-7 px-2.5 text-[11px]"
            >
              Replace
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={matches.length === 0}
              onClick={handleReplaceAll}
              className="h-7 px-2.5 text-[11px]"
            >
              Replace all
            </Button>

            <button
              type="button"
              onClick={() => setShowFind(false)}
              className="ml-auto rounded p-1 text-muted hover:bg-paper hover:text-ink"
              title="Close Find & Replace (Esc)"
              aria-label="Close Find & Replace"
            >
              <X className="size-3.5" />
            </button>
          </div>
        )}

        {/* Contextual Inline Selection AI Rewrite Bar */}
        {showAiStrip && (
          <div className="border-t border-blue/20 bg-blue-wash/35 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 font-semibold text-blue-ink">
                <Sparkles className="size-3.5" />
                <span>AI Rewrite</span>
              </span>

              {selection ? (
                <>
                  <span className="rounded-full bg-card px-2 py-0.5 text-[10px] font-medium text-muted border border-line">
                    {countWords(selection.text)} words selected · {mode}
                  </span>

                  <div className="flex flex-wrap items-center gap-1">
                    {AI_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={aiLoading}
                        onClick={() => void runAiRewrite(preset.instruction)}
                        className="rounded-md border border-blue/25 bg-card px-2 py-0.5 text-[11px] font-medium text-blue-ink transition-colors hover:bg-blue hover:text-white disabled:opacity-50"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void runAiRewrite(customInstruction);
                    }}
                    className="ml-auto flex flex-1 min-w-[200px] max-w-sm items-center gap-1.5"
                  >
                    <input
                      type="text"
                      value={customInstruction}
                      onChange={(e) => setCustomInstruction(e.target.value)}
                      disabled={aiLoading}
                      placeholder="Custom instruction (e.g. turn into table)..."
                      className="h-7 flex-1 rounded-md border border-line bg-card px-2.5 text-[11px] text-ink placeholder:text-muted focus:border-blue focus:outline-none"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={aiLoading || !customInstruction.trim()}
                      loading={aiLoading}
                      className="h-7 px-2.5 text-[11px]"
                    >
                      Rewrite
                    </Button>
                  </form>
                </>
              ) : (
                <span className="text-[11px] text-muted">
                  Highlight any sentence or paragraph below to rewrite it locally with AI.
                </span>
              )}

              <button
                type="button"
                onClick={dismissAiBar}
                className="ml-auto rounded p-1 text-muted hover:bg-card hover:text-ink"
                title="Close AI Rewrite bar"
                aria-label="Close AI Rewrite bar"
              >
                <X className="size-3.5" />
              </button>
            </div>

            {aiError && (
              <p className="mt-1.5 text-[11px] font-medium text-crimson">
                {aiError}
              </p>
            )}

            {aiPreviewDiff && aiResult !== null && (
              <div className="mt-2 rounded-md border border-line bg-card p-2.5 shadow-2xs">
                <div className="mb-1.5 flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-ink">
                    Proposed change ({aiPreviewDiff.addedWords} added ·{' '}
                    {aiPreviewDiff.removedWords} removed)
                  </span>
                  <div className="flex items-center gap-1.5">
                    {lastInstruction && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={aiLoading}
                        onClick={() => void runAiRewrite(lastInstruction)}
                        className="h-6 px-2 text-[11px]"
                        leadingIcon={<RotateCcw className="size-3" />}
                      >
                        Retry
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setAiResult(null);
                        setAiError(null);
                      }}
                      className="h-6 px-2 text-[11px]"
                    >
                      Discard
                    </Button>
                    <Button
                      size="sm"
                      onClick={applyAiResult}
                      className="h-6 px-2.5 text-[11px]"
                      leadingIcon={<Check className="size-3" />}
                    >
                      Apply
                    </Button>
                  </div>
                </div>
                <div className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded bg-paper-alt px-2.5 py-2 text-xs leading-relaxed text-ink">
                  {aiPreviewDiff.ops.map((op, i) => {
                    if (op.type === 'added') {
                      return (
                        <ins
                          key={i}
                          className="rounded-xs bg-mint-wash px-0.5 font-medium text-mint-ink no-underline"
                        >
                          {op.value}
                        </ins>
                      );
                    }
                    if (op.type === 'removed') {
                      return (
                        <del
                          key={i}
                          className="rounded-xs bg-rose-100/80 px-0.5 text-crimson line-through dark:bg-rose-950/50"
                        >
                          {op.value}
                        </del>
                      );
                    }
                    return <span key={i}>{op.value}</span>;
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Main Writing Surface: Visual TipTap OR Raw Markdown Source */}
      <div
        className={cn(
          expanded
            ? 'flex-1 overflow-y-auto px-6 py-8 sm:px-12'
            : 'px-6 py-6 sm:px-8',
        )}
      >
        <div className={cn(expanded && 'mx-auto w-full max-w-5xl rounded-xl border border-line bg-card px-6 py-6 shadow-card sm:px-10')}>
          {viewMode === 'visual' ? (
            <EditorContent editor={editor} />
          ) : (
            <textarea
              ref={sourceTextareaRef}
              value={sourceText}
              rows={expanded ? undefined : Math.max(24, sourceText.split('\n').length + 3)}
              onChange={(e) => {
                const next = e.target.value;
                setSourceText(next);
                evaluateMetrics(next, imagesState);
              }}
              onMouseUp={captureSourceSelection}
              onKeyUp={captureSourceSelection}
              spellCheck
              aria-label="Raw Markdown source editor"
              className={cn(
                'w-full resize-none border-0 bg-transparent font-mono text-[13px] leading-relaxed text-ink focus:outline-none',
                expanded ? 'min-h-[65vh]' : compact ? 'min-h-[12rem]' : 'min-h-[24rem]',
              )}
            />
          )}
        </div>
      </div>

      {/* Fallback Embedded Images Panel in Raw Markdown Mode */}
      {viewMode === 'markdown' && imagesState.length > 0 && (
        <div className="border-t border-line bg-paper/70 px-4 py-2">
          <button
            type="button"
            onClick={() => setImagesOpen((v) => !v)}
            className="flex w-full items-center justify-between text-left text-xs font-semibold text-ink hover:text-blue"
          >
            <span className="flex items-center gap-1.5">
              <ImageIcon className="size-3.5 text-blue" />
              <span>
                Embedded Diagram Descriptions ({imagesState.length})
              </span>
              {imagesHaveChanges(imagesState) && (
                <span className="rounded-full bg-sunny-wash px-1.5 py-0.5 text-[10px] font-medium text-amber-ink">
                  Edited
                </span>
              )}
            </span>
            {imagesOpen ? (
              <ChevronUp className="size-3.5 text-muted" />
            ) : (
              <ChevronDown className="size-3.5 text-muted" />
            )}
          </button>

          {imagesOpen && (
            <div className="mt-2.5 max-h-60 space-y-2.5 overflow-y-auto pr-1">
              {imagesState.map((img) => {
                const orig = initialImages.find(
                  (o) => o.index === img.index,
                );
                const changed =
                  orig && img.description.trim() !== orig.description.trim();
                return (
                  <div
                    key={img.index}
                    className="flex flex-col gap-2.5 rounded-lg border border-line bg-card p-2.5 sm:flex-row sm:items-start"
                  >
                    {fileId && (
                      <div className="flex h-20 w-28 shrink-0 items-center justify-center overflow-hidden rounded border border-line bg-paper p-1">
                        <img
                          src={filesApi.embeddedImageUrl(
                            fileId,
                            `img_${img.index}.png`,
                          )}
                          alt={`Diagram ${img.index}`}
                          className="max-h-full max-w-full object-contain"
                          onError={(e) => {
                            const target = e.currentTarget;
                            if (!target.dataset.triedJpeg) {
                              target.dataset.triedJpeg = 'true';
                              target.src = filesApi.embeddedImageUrl(
                                fileId,
                                `img_${img.index}.jpeg`,
                              );
                            } else if (!target.dataset.triedJpg) {
                              target.dataset.triedJpg = 'true';
                              target.src = filesApi.embeddedImageUrl(
                                fileId,
                                `img_${img.index}.jpg`,
                              );
                            }
                          }}
                        />
                      </div>
                    )}
                    <div className="flex-1 space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-ink">
                          Diagram / Image {img.index}
                        </span>
                        {changed && (
                          <button
                            type="button"
                            onClick={() => handleResetImage(img.index)}
                            className="inline-flex items-center gap-1 text-[10px] font-medium text-muted hover:text-ink"
                          >
                            <RotateCcw className="size-3" />
                            Reset
                          </button>
                        )}
                      </div>
                      <textarea
                        rows={2}
                        value={img.description}
                        onChange={(e) =>
                          handleImageDescriptionChange(img.index, e.target.value)
                        }
                        aria-label={`Description for diagram ${img.index}`}
                        className="w-full rounded-md border border-line bg-paper-alt px-2.5 py-1.5 text-xs text-ink focus:border-blue focus:outline-none"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );

  if (expanded && typeof document !== 'undefined') {
    return createPortal(editorShell, document.body);
  }

  return editorShell;
}

/* ==========================================================================
   Toolbar
   ========================================================================== */

interface ToolbarProps {
  editor: Editor | null;
  viewMode: 'visual' | 'markdown';
  onToggleViewMode: (next: 'visual' | 'markdown') => void;
  showFind: boolean;
  onToggleFind: () => void;
  expanded: boolean;
  onToggleExpanded: () => void;
  canAiRewrite: boolean;
  hasSelection: boolean;
  aiOpen: boolean;
  onToggleAi: () => void;
}

function Toolbar({
  editor,
  viewMode,
  onToggleViewMode,
  showFind,
  onToggleFind,
  expanded,
  onToggleExpanded,
  canAiRewrite,
  hasSelection,
  aiOpen,
  onToggleAi,
}: ToolbarProps) {
  const active = useEditorState({
    editor,
    selector: (ctx) => {
      const ed = ctx.editor;
      if (!ed) return null;
      return {
        bold: ed.isActive('bold'),
        italic: ed.isActive('italic'),
        strike: ed.isActive('strike'),
        code: ed.isActive('code'),
        h1: ed.isActive('heading', { level: 1 }),
        h2: ed.isActive('heading', { level: 2 }),
        h3: ed.isActive('heading', { level: 3 }),
        bulletList: ed.isActive('bulletList'),
        orderedList: ed.isActive('orderedList'),
        blockquote: ed.isActive('blockquote'),
        codeBlock: ed.isActive('codeBlock'),
        inTable: ed.isActive('table'),
        canUndo: ed.can().undo(),
        canRedo: ed.can().redo(),
      };
    },
  });

  const inVisual = viewMode === 'visual';
  const formatDisabled = !editor || !inVisual;

  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      className="flex flex-wrap items-center gap-1 px-3 py-2"
    >
      {/* Text hierarchy */}
      <Tool
        label="Heading 1"
        pressed={Boolean(inVisual && active?.h1)}
        disabled={formatDisabled}
        onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
      >
        <Heading1 className="size-4" aria-hidden="true" />
      </Tool>
      <Tool
        label="Heading 2"
        pressed={Boolean(inVisual && active?.h2)}
        disabled={formatDisabled}
        onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
      >
        <Heading2 className="size-4" aria-hidden="true" />
      </Tool>
      <Tool
        label="Heading 3"
        pressed={Boolean(inVisual && active?.h3)}
        disabled={formatDisabled}
        onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
      >
        <Heading3 className="size-4" aria-hidden="true" />
      </Tool>

      <Divider />

      {/* Inline styling */}
      <Tool
        label="Bold (Ctrl+B)"
        pressed={Boolean(inVisual && active?.bold)}
        disabled={formatDisabled}
        onClick={() => editor?.chain().focus().toggleBold().run()}
      >
        <Bold className="size-4" aria-hidden="true" />
      </Tool>
      <Tool
        label="Italic (Ctrl+I)"
        pressed={Boolean(inVisual && active?.italic)}
        disabled={formatDisabled}
        onClick={() => editor?.chain().focus().toggleItalic().run()}
      >
        <Italic className="size-4" aria-hidden="true" />
      </Tool>
      <Tool
        label="Strikethrough"
        pressed={Boolean(inVisual && active?.strike)}
        disabled={formatDisabled}
        onClick={() => editor?.chain().focus().toggleStrike().run()}
      >
        <Strikethrough className="size-4" aria-hidden="true" />
      </Tool>
      <Tool
        label="Inline Code"
        pressed={Boolean(inVisual && active?.code)}
        disabled={formatDisabled}
        onClick={() => editor?.chain().focus().toggleCode().run()}
      >
        <Code className="size-4" aria-hidden="true" />
      </Tool>

      <Divider />

      {/* Lists & structured blocks */}
      <Tool
        label="Bullet list"
        pressed={Boolean(inVisual && active?.bulletList)}
        disabled={formatDisabled}
        onClick={() => editor?.chain().focus().toggleBulletList().run()}
      >
        <List className="size-4" aria-hidden="true" />
      </Tool>
      <Tool
        label="Numbered list"
        pressed={Boolean(inVisual && active?.orderedList)}
        disabled={formatDisabled}
        onClick={() => editor?.chain().focus().toggleOrderedList().run()}
      >
        <ListOrdered className="size-4" aria-hidden="true" />
      </Tool>
      <Tool
        label="Blockquote"
        pressed={Boolean(inVisual && active?.blockquote)}
        disabled={formatDisabled}
        onClick={() => editor?.chain().focus().toggleBlockquote().run()}
      >
        <Quote className="size-4" aria-hidden="true" />
      </Tool>
      <Tool
        label="Code block"
        pressed={Boolean(inVisual && active?.codeBlock)}
        disabled={formatDisabled}
        onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
      >
        <Code2 className="size-4" aria-hidden="true" />
      </Tool>
      <Tool
        label="Horizontal divider"
        pressed={false}
        disabled={formatDisabled}
        onClick={() => editor?.chain().focus().setHorizontalRule().run()}
      >
        <Minus className="size-4" aria-hidden="true" />
      </Tool>

      {inVisual && editor && (
        active?.inTable ? (
          <TableTools editor={editor} />
        ) : (
          <Tool
            label="Insert table"
            pressed={false}
            disabled={formatDisabled}
            onClick={() =>
              editor
                .chain()
                .focus()
                .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
                .run()
            }
          >
            <TableIcon className="size-4" aria-hidden="true" />
          </Tool>
        )
      )}

      {inVisual && (
        <>
          <Divider />
          <Tool
            label="Undo (Ctrl+Z)"
            pressed={false}
            disabled={!editor || !active?.canUndo}
            onClick={() => editor?.chain().focus().undo().run()}
          >
            <Undo2 className="size-4" aria-hidden="true" />
          </Tool>
          <Tool
            label="Redo (Ctrl+Y)"
            pressed={false}
            disabled={!editor || !active?.canRedo}
            onClick={() => editor?.chain().focus().redo().run()}
          >
            <Redo2 className="size-4" aria-hidden="true" />
          </Tool>
        </>
      )}

      {/* Right utility group */}
      <div className="ml-auto flex flex-wrap items-center gap-1">
        {canAiRewrite && (
          <button
            type="button"
            onClick={onToggleAi}
            title="AI Selection Rewrite (highlight text or open bar)"
            className={cn(
              'inline-flex h-8 items-center gap-1 rounded px-2 text-[11px] font-semibold transition-colors',
              hasSelection || aiOpen
                ? 'bg-blue-wash text-blue-ink ring-1 ring-blue/25'
                : 'text-muted hover:bg-paper-alt hover:text-ink',
            )}
          >
            <Sparkles className="size-3.5" />
            <span className="hidden sm:inline">AI Rewrite</span>
          </button>
        )}

        <Tool
          label="Find & Replace (Ctrl+F)"
          pressed={showFind}
          disabled={false}
          onClick={onToggleFind}
        >
          <Search className="size-4" aria-hidden="true" />
        </Tool>

        {/* Visual / Markdown Source toggle */}
        <div
          className="inline-flex rounded-md border border-line bg-paper-alt p-0.5 text-[11px]"
          role="group"
          aria-label="Editor view mode"
        >
          <button
            type="button"
            onClick={() => onToggleViewMode('visual')}
            className={cn(
              'rounded px-2 py-1 font-medium transition-colors',
              inVisual
                ? 'bg-card text-ink shadow-2xs'
                : 'text-muted hover:text-ink',
            )}
          >
            Visual
          </button>
          <button
            type="button"
            onClick={() => onToggleViewMode('markdown')}
            className={cn(
              'inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors',
              !inVisual
                ? 'bg-card text-blue-ink shadow-2xs'
                : 'text-muted hover:text-ink',
            )}
          >
            <FileCode2 className="size-3" />
            <span>Markdown</span>
          </button>
        </div>

        <Tool
          label={expanded ? 'Exit full-screen focus (Esc)' : 'Full-screen focus mode'}
          pressed={expanded}
          disabled={false}
          onClick={onToggleExpanded}
        >
          {expanded ? (
            <Minimize2 className="size-4" aria-hidden="true" />
          ) : (
            <Maximize2 className="size-4" aria-hidden="true" />
          )}
        </Tool>
      </div>
    </div>
  );
}

function TableTools({ editor }: { editor: Editor }) {
  return (
    <div className="flex items-center gap-0.5 rounded bg-paper-alt px-1 py-0.5 text-caption">
      <button
        type="button"
        onClick={() => editor.chain().focus().addRowAfter().run()}
        className="rounded px-1.5 py-1 text-ink hover:bg-card"
      >
        + row
      </button>
      <button
        type="button"
        onClick={() => editor.chain().focus().addColumnAfter().run()}
        className="rounded px-1.5 py-1 text-ink hover:bg-card"
      >
        + col
      </button>
      <button
        type="button"
        onClick={() => editor.chain().focus().deleteRow().run()}
        className="rounded px-1.5 py-1 text-muted hover:bg-card hover:text-ink"
      >
        − row
      </button>
      <button
        type="button"
        onClick={() => editor.chain().focus().deleteColumn().run()}
        className="rounded px-1.5 py-1 text-muted hover:bg-card hover:text-ink"
      >
        − col
      </button>
      <button
        type="button"
        onClick={() => editor.chain().focus().deleteTable().run()}
        className="rounded px-1.5 py-1 text-crimson hover:bg-card"
      >
        Delete table
      </button>
    </div>
  );
}

function Tool({
  label,
  pressed,
  disabled,
  onClick,
  children,
}: {
  label: string;
  pressed: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      className={cn(
        'flex h-8 w-8 items-center justify-center rounded transition-colors',
        pressed
          ? 'bg-blue-wash text-blue-ink'
          : 'text-ink hover:bg-paper-alt',
        'disabled:opacity-35 disabled:pointer-events-none',
      )}
    >
      {children}
    </button>
  );
}

function Divider() {
  return <span aria-hidden="true" className="mx-1 h-5 w-px bg-line" />;
}
