'use client';

import { ChevronDown, ChevronUp, Replace, RotateCcw, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils/cn';
import {
  findDocumentMatches,
  findDomTextRanges,
  type DocumentTextMatch,
} from '@/lib/utils/documentSearch';

interface HighlightRegistryLike {
  set: (key: string, highlight: unknown) => void;
  delete: (key: string) => void;
}

type HighlightCtorLike = new (...ranges: Range[]) => unknown;

function getHighlightApi(): {
  registry: HighlightRegistryLike;
  HighlightCtor: HighlightCtorLike;
} | null {
  if (typeof window === 'undefined' || typeof CSS === 'undefined') return null;
  const registry = (CSS as unknown as { highlights?: HighlightRegistryLike })
    .highlights;
  const HighlightCtor = (
    globalThis as unknown as { Highlight?: HighlightCtorLike }
  ).Highlight;
  if (!registry || !HighlightCtor) return null;
  return { registry, HighlightCtor };
}

export function DocumentFindReplaceBar({
  open,
  sourceText,
  containerId,
  query,
  onQueryChange,
  replaceText,
  onReplaceTextChange,
  focusSignal,
  focusReplaceSignal,
  replacing,
  canUndo,
  onReplaceCurrent,
  onReplaceAll,
  onUndoReplace,
  onClose,
}: {
  open: boolean;
  sourceText: string;
  containerId: string;
  query: string;
  onQueryChange: (q: string) => void;
  replaceText: string;
  onReplaceTextChange: (r: string) => void;
  focusSignal: number;
  focusReplaceSignal: number;
  replacing: boolean;
  canUndo: boolean;
  onReplaceCurrent: (match: DocumentTextMatch, replacement: string) => Promise<void>;
  onReplaceAll: (matches: DocumentTextMatch[], replacement: string) => Promise<void>;
  onUndoReplace: () => Promise<void>;
  onClose: () => void;
}) {
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);

  const findInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);

  const matches = useMemo(
    () => findDocumentMatches(sourceText, query, { caseSensitive, wholeWord }),
    [sourceText, query, caseSensitive, wholeWord],
  );

  const safeIdx =
    matches.length > 0
      ? ((activeIdx % matches.length) + matches.length) % matches.length
      : 0;

  const stepMatch = (delta: number) => {
    if (matches.length === 0) return;
    setActiveIdx((prev) => {
      const len = matches.length;
      return (((prev + delta) % len) + len) % len;
    });
  };

  useEffect(() => {
    if (!open || focusSignal === 0) return;
    const input = findInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, [open, focusSignal]);

  useEffect(() => {
    if (!open || focusReplaceSignal === 0) return;
    const input = replaceInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, [open, focusReplaceSignal]);

  useEffect(() => {
    const api = getHighlightApi();
    if (!api) return;

    const clearHighlights = () => {
      api.registry.delete('voxmind-find');
      api.registry.delete('voxmind-find-active');
    };

    if (!open || !query) {
      clearHighlights();
      return clearHighlights;
    }

    const container = document.getElementById(containerId);
    if (!container) {
      clearHighlights();
      return clearHighlights;
    }

    const domRanges = findDomTextRanges(container, query, {
      caseSensitive,
      wholeWord,
    });

    if (domRanges.length === 0) {
      clearHighlights();
      return clearHighlights;
    }

    api.registry.set('voxmind-find', new api.HighlightCtor(...domRanges));
    const activeRange = domRanges[Math.min(safeIdx, domRanges.length - 1)];
    if (activeRange) {
      api.registry.set('voxmind-find-active', new api.HighlightCtor(activeRange));
      const rect = activeRange.getBoundingClientRect();
      if (rect.height > 0 && (rect.top < 190 || rect.bottom > window.innerHeight - 90)) {
        const targetY = window.scrollY + rect.top - Math.max(210, window.innerHeight * 0.34);
        window.scrollTo({ top: Math.max(0, targetY), behavior: 'smooth' });
      }
    }

    return clearHighlights;
  }, [open, query, caseSensitive, wholeWord, safeIdx, containerId, sourceText]);

  if (!open) return null;

  const activeMatch = matches[safeIdx] ?? null;

  return (
    <div
      role="search"
      aria-label="Find and replace in document text"
      className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-line pt-2.5 text-xs"
    >
      <div className="relative flex items-center">
        <Search className="pointer-events-none absolute left-2 size-3.5 text-muted" aria-hidden="true" />
        <input
          ref={findInputRef}
          type="text"
          value={query}
          onChange={(e) => {
            onQueryChange(e.target.value);
            setActiveIdx(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              stepMatch(e.shiftKey ? -1 : 1);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
          placeholder="Find in text…"
          aria-label="Find in document text"
          className="h-7 w-44 rounded-md border border-line bg-card pl-7 pr-6 text-xs text-ink placeholder:text-muted focus:border-blue focus:outline-none sm:w-52"
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              onQueryChange('');
              setActiveIdx(0);
              findInputRef.current?.focus();
            }}
            title="Clear search"
            aria-label="Clear search"
            className="absolute right-1.5 rounded p-0.5 text-muted hover:text-ink"
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        )}
      </div>

      <button
        type="button"
        onClick={() => {
          setCaseSensitive((v) => !v);
          setActiveIdx(0);
        }}
        title="Match case"
        aria-pressed={caseSensitive}
        className={cn(
          'h-7 rounded-md border px-2 font-mono text-[11px] font-semibold transition-colors',
          caseSensitive
            ? 'border-blue bg-blue-wash text-blue-ink'
            : 'border-line bg-card text-muted hover:text-ink',
        )}
      >
        Aa
      </button>

      <button
        type="button"
        onClick={() => {
          setWholeWord((v) => !v);
          setActiveIdx(0);
        }}
        title="Match whole word"
        aria-pressed={wholeWord}
        className={cn(
          'h-7 rounded-md border px-2 font-mono text-[11px] font-semibold transition-colors',
          wholeWord
            ? 'border-blue bg-blue-wash text-blue-ink'
            : 'border-line bg-card text-muted hover:text-ink',
        )}
      >
        Ab
      </button>

      <span className="min-w-[4.75rem] text-center font-mono text-[11px] text-muted tabular">
        {query
          ? matches.length > 0
            ? `${safeIdx + 1} / ${matches.length}`
            : '0 matches'
          : 'Type to find'}
      </span>

      <div className="flex items-center gap-0.5">
        <button
          type="button"
          disabled={matches.length === 0}
          onClick={() => stepMatch(-1)}
          title="Previous match (Shift+Enter)"
          aria-label="Previous match"
          className="flex h-7 w-7 items-center justify-center rounded-md border border-line bg-card text-ink transition-colors hover:bg-paper-alt disabled:opacity-40"
        >
          <ChevronUp className="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          disabled={matches.length === 0}
          onClick={() => stepMatch(1)}
          title="Next match (Enter)"
          aria-label="Next match"
          className="flex h-7 w-7 items-center justify-center rounded-md border border-line bg-card text-ink transition-colors hover:bg-paper-alt disabled:opacity-40"
        >
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="hidden h-4 w-px bg-line sm:block" aria-hidden="true" />

      <div className="relative flex items-center">
        <Replace className="pointer-events-none absolute left-2 size-3.5 text-muted" aria-hidden="true" />
        <input
          ref={replaceInputRef}
          type="text"
          value={replaceText}
          onChange={(e) => onReplaceTextChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && activeMatch && !replacing) {
              e.preventDefault();
              void onReplaceCurrent(activeMatch, replaceText);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
          placeholder="Replace with…"
          aria-label="Replacement text"
          className="h-7 w-40 rounded-md border border-line bg-card pl-7 pr-2 text-xs text-ink placeholder:text-muted focus:border-blue focus:outline-none sm:w-44"
        />
      </div>

      <Button
        size="sm"
        variant="secondary"
        disabled={!activeMatch || replacing}
        loading={replacing}
        onClick={() => {
          if (activeMatch) {
            void onReplaceCurrent(activeMatch, replaceText);
          }
        }}
        className="h-7 px-2.5 text-[11px]"
      >
        Replace
      </Button>

      <Button
        size="sm"
        variant="secondary"
        disabled={matches.length === 0 || replacing}
        onClick={() => void onReplaceAll(matches, replaceText)}
        className="h-7 px-2.5 text-[11px]"
      >
        Replace all
      </Button>

      {canUndo && (
        <Button
          size="sm"
          variant="ghost"
          disabled={replacing}
          leadingIcon={<RotateCcw className="size-3" aria-hidden="true" />}
          onClick={() => void onUndoReplace()}
          className="h-7 px-2 text-[11px]"
        >
          Undo
        </Button>
      )}

      <button
        type="button"
        onClick={onClose}
        title="Close Find & Replace (Esc)"
        aria-label="Close Find & Replace"
        className="ml-auto rounded p-1 text-muted transition-colors hover:bg-paper-alt hover:text-ink"
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
