'use client';

import {
  Briefcase,
  Check,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  Layers,
  Lightbulb,
  ListChecks,
  RefreshCw,
  Settings2,
  Sparkles,
  Workflow,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import type { ExplainOptions, SummarizeOptions } from '@/lib/api/endpoints';
import { cn } from '@/lib/utils/cn';

export interface UnderstandingConfigPanelProps {
  mode: 'summarize' | 'explain';
  hasContent: boolean;
  isLoading: boolean;
  pageCount?: number | null;
  extractedHeadings?: string[];
  onGenerate: (options: SummarizeOptions | ExplainOptions) => void;
  onSummarizeOptionsChange?: (options: SummarizeOptions) => void;
  onExplainOptionsChange?: (options: ExplainOptions) => void;
}

const SUMMARIZE_PROFILES = [
  {
    id: 'executive_tldr' as const,
    label: 'Quick Brief (TL;DR)',
    shortLabel: 'Quick Brief',
    defaultDetail: 'concise' as const,
    fixedFormatLabel: null as string | null,
    icon: Briefcase,
    description:
      'Bottom-line thesis plus top findings only — skips background filler and minor details.',
  },
  {
    id: 'structured_clean' as const,
    label: 'Key Points & Notes',
    shortLabel: 'Key Points',
    defaultDetail: 'balanced' as const,
    fixedFormatLabel: null as string | null,
    icon: Layers,
    description:
      'Clean topic-by-topic summary across the whole document at your chosen depth and layout.',
  },
  {
    id: 'action_takeaways' as const,
    label: 'Action Checklist',
    shortLabel: 'Checklist',
    defaultDetail: 'balanced' as const,
    fixedFormatLabel: 'Fixed: Prioritized - [ ] checklist items',
    icon: ListChecks,
    description:
      'Prioritized [ ] checklist of concrete decisions, rules, lessons, and next steps.',
  },
  {
    id: 'qa_concepts' as const,
    label: 'Q&A Review',
    shortLabel: 'Q&A Review',
    defaultDetail: 'balanced' as const,
    fixedFormatLabel: 'Fixed: Question & Answer study pairs (Q: / A:)',
    icon: HelpCircle,
    description:
      'Converts key concepts, events, and ideas into Q: / A: flashcard-style review pairs.',
  },
];

const SUMMARIZE_LENGTHS = [
  { id: 'concise' as const, label: 'Short (~15–20%)', shortLabel: 'Short' },
  { id: 'balanced' as const, label: 'Medium (~35–45%)', shortLabel: 'Medium' },
  { id: 'detailed' as const, label: 'Detailed (~60–75%)', shortLabel: 'Detailed' },
];

const SUMMARIZE_FORMATS = [
  { id: 'hybrid' as const, label: 'Mixed' },
  { id: 'bullets' as const, label: 'Bullets Only' },
  { id: 'paragraphs' as const, label: 'Paragraphs' },
];

const EXPLAIN_PROFILES = [
  {
    id: 'intuitive_analogies' as const,
    label: 'Plain & Analogies',
    icon: Lightbulb,
    description:
      'Warm narrative prose paired with everyday > Analogy callouts to make dense ideas click.',
  },
  {
    id: 'step_by_step' as const,
    label: 'Step-by-Step',
    icon: Workflow,
    description:
      'Sequential numbered stages (Step 1, Step 2...) showing cause-and-effect and an end flow chain.',
  },
  {
    id: 'technical_deep_dive' as const,
    label: 'Deep Analysis',
    icon: Wrench,
    description:
      'Unpacks mechanisms, hidden assumptions, trade-offs, and includes a Key Terms glossary table.',
  },
];

const EXPLAIN_LEVELS = [
  { id: 'beginner' as const, label: 'Beginner' },
  { id: 'intermediate' as const, label: 'Intermediate' },
  { id: 'advanced' as const, label: 'Advanced' },
];

export function UnderstandingConfigPanel({
  mode,
  hasContent,
  isLoading,
  pageCount,
  extractedHeadings = [],
  onGenerate,
  onSummarizeOptionsChange,
  onExplainOptionsChange,
}: UnderstandingConfigPanelProps) {
  const [open, setOpen] = useState(!hasContent);

  // Summarize state
  const [sumProfile, setSumProfile] = useState<
    'structured_clean' | 'executive_tldr' | 'action_takeaways' | 'qa_concepts'
  >('structured_clean');
  const [detailLevel, setDetailLevel] = useState<'concise' | 'balanced' | 'detailed'>('balanced');
  const [lengthTouched, setLengthTouched] = useState(false);
  const [formatStyle, setFormatStyle] = useState<'hybrid' | 'bullets' | 'paragraphs'>('hybrid');

  // Explain state
  const [expProfile, setExpProfile] = useState<
    'intuitive_analogies' | 'step_by_step' | 'technical_deep_dive'
  >('intuitive_analogies');
  const [complexity, setComplexity] = useState<'beginner' | 'intermediate' | 'advanced'>('beginner');
  const [explainScope, setExplainScope] = useState<'full' | 'pages' | 'sections'>('full');
  const [pageStartInput, setPageStartInput] = useState('1');
  const [pageEndInput, setPageEndInput] = useState(() =>
    pageCount && pageCount > 0 ? String(pageCount) : '1',
  );
  const [selectedHeadings, setSelectedHeadings] = useState<string[]>([]);

  const hasPageScope = typeof pageCount === 'number' && pageCount > 0;
  const hasHeadingScope = extractedHeadings.length > 0;
  const parsedPageStart = Number.parseInt(pageStartInput, 10);
  const parsedPageEnd = Number.parseInt(pageEndInput, 10);
  const isPageRangeValid =
    hasPageScope &&
    Number.isInteger(parsedPageStart) &&
    Number.isInteger(parsedPageEnd) &&
    parsedPageStart >= 1 &&
    parsedPageEnd >= parsedPageStart &&
    parsedPageEnd <= (pageCount ?? 0);
  const isExplainScopeValid =
    mode !== 'explain' ||
    explainScope === 'full' ||
    (explainScope === 'pages' ? isPageRangeValid : selectedHeadings.length > 0);

  const buildExplainOpts = (
    nextProfile: typeof expProfile,
    nextComplexity: typeof complexity,
    nextScope: typeof explainScope = explainScope,
    nextStart: number = parsedPageStart,
    nextEnd: number = parsedPageEnd,
    nextHeadings: string[] = selectedHeadings,
  ): ExplainOptions => {
    const opts: ExplainOptions = {
      profile: nextProfile,
      complexity: nextComplexity,
    };
    if (nextScope === 'pages' && hasPageScope && Number.isInteger(nextStart) && Number.isInteger(nextEnd)) {
      opts.page_start = nextStart;
      opts.page_end = nextEnd;
    } else if (nextScope === 'sections' && nextHeadings.length > 0) {
      opts.section_headings = nextHeadings;
    }
    return opts;
  };

  const notifySummarize = (
    nextProfile: typeof sumProfile,
    nextDetail: typeof detailLevel,
    nextFormat: typeof formatStyle,
  ) => {
    onSummarizeOptionsChange?.({
      profile: nextProfile,
      detail_level: nextDetail,
      format_style: nextFormat,
    });
  };

  const notifyExplain = (
    nextProfile: typeof expProfile,
    nextComplexity: typeof complexity,
    nextScope: typeof explainScope = explainScope,
    nextStart: number = parsedPageStart,
    nextEnd: number = parsedPageEnd,
    nextHeadings: string[] = selectedHeadings,
  ) => {
    onExplainOptionsChange?.(
      buildExplainOpts(nextProfile, nextComplexity, nextScope, nextStart, nextEnd, nextHeadings),
    );
  };

  const handleSelectSumProfile = (p: (typeof SUMMARIZE_PROFILES)[number]) => {
    const nextDetail = lengthTouched ? detailLevel : p.defaultDetail;
    setSumProfile(p.id);
    if (!lengthTouched) {
      setDetailLevel(nextDetail);
    }
    notifySummarize(p.id, nextDetail, formatStyle);
  };

  const handleSelectDetail = (nextDetail: typeof detailLevel) => {
    setDetailLevel(nextDetail);
    setLengthTouched(true);
    notifySummarize(sumProfile, nextDetail, formatStyle);
  };

  const handleSelectFormat = (nextFormat: typeof formatStyle) => {
    setFormatStyle(nextFormat);
    notifySummarize(sumProfile, detailLevel, nextFormat);
  };

  const handleSelectExpProfile = (nextProfile: typeof expProfile) => {
    setExpProfile(nextProfile);
    notifyExplain(nextProfile, complexity);
  };

  const handleSelectComplexity = (nextComplexity: typeof complexity) => {
    setComplexity(nextComplexity);
    notifyExplain(expProfile, nextComplexity);
  };

  const handleSelectScope = (nextScope: typeof explainScope) => {
    setExplainScope(nextScope);
    if (nextScope === 'pages' && hasPageScope) {
      const safeStart = Number.isInteger(parsedPageStart) && parsedPageStart >= 1 ? parsedPageStart : 1;
      const safeEnd =
        Number.isInteger(parsedPageEnd) && parsedPageEnd >= safeStart && parsedPageEnd <= (pageCount ?? 1)
          ? parsedPageEnd
          : (pageCount ?? 1);
      setPageStartInput(String(safeStart));
      setPageEndInput(String(safeEnd));
      notifyExplain(expProfile, complexity, nextScope, safeStart, safeEnd, selectedHeadings);
      return;
    }
    notifyExplain(expProfile, complexity, nextScope, parsedPageStart, parsedPageEnd, selectedHeadings);
  };

  const handleToggleHeading = (heading: string) => {
    const next = selectedHeadings.includes(heading)
      ? selectedHeadings.filter((h) => h !== heading)
      : [...selectedHeadings, heading];
    setSelectedHeadings(next);
    notifyExplain(expProfile, complexity, explainScope, parsedPageStart, parsedPageEnd, next);
  };

  const handleSubmit = () => {
    if (mode === 'summarize') {
      const opts: SummarizeOptions = {
        profile: sumProfile,
        detail_level: detailLevel,
        format_style: formatStyle,
      };
      onSummarizeOptionsChange?.(opts);
      onGenerate(opts);
    } else {
      if (!isExplainScopeValid) return;
      const opts = buildExplainOpts(expProfile, complexity);
      onExplainOptionsChange?.(opts);
      onGenerate(opts);
    }
  };

  const activeSumMeta = SUMMARIZE_PROFILES.find((p) => p.id === sumProfile);
  const activeLengthLabel =
    SUMMARIZE_LENGTHS.find((l) => l.id === detailLevel)?.shortLabel ?? detailLevel;
  const activeFormatLabel =
    activeSumMeta?.fixedFormatLabel !== null
      ? activeSumMeta?.id === 'qa_concepts'
        ? 'Q&A format'
        : 'Checklist'
      : SUMMARIZE_FORMATS.find((f) => f.id === formatStyle)?.label ?? formatStyle;
  const activeExpMeta = EXPLAIN_PROFILES.find((p) => p.id === expProfile);
  const activeComplexityLabel =
    EXPLAIN_LEVELS.find((c) => c.id === complexity)?.label ?? complexity;

  const explainScopeBadge =
    explainScope === 'pages' && isPageRangeValid
      ? ` · Pp. ${parsedPageStart}–${parsedPageEnd}`
      : explainScope === 'sections' && selectedHeadings.length > 0
        ? ` · ${selectedHeadings.length} section${selectedHeadings.length === 1 ? '' : 's'}`
        : '';

  const activeBadge =
    mode === 'summarize'
      ? `${activeSumMeta?.shortLabel ?? sumProfile} · ${activeLengthLabel} · ${activeFormatLabel}`
      : `${activeExpMeta?.label ?? expProfile} · ${activeComplexityLabel}${explainScopeBadge}`;

  const ownsFormat = Boolean(activeSumMeta?.fixedFormatLabel);

  return (
    <div className="mb-5 overflow-hidden rounded-xl border border-line bg-paper shadow-2xs transition-all">
      {/* Header bar / Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-paper-alt/50 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <Settings2 className="size-4 text-blue-ink" aria-hidden="true" />
          <span className="text-body font-semibold text-ink">
            {mode === 'summarize' ? 'Summary Style' : 'Explanation Style'}
          </span>
          <span className="rounded-full bg-blue-wash px-2.5 py-0.5 text-[11px] font-semibold text-blue-ink">
            {activeBadge}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {hasContent && (
            <button
              type="button"
              onClick={() => setOpen((prev) => !prev)}
              className="flex items-center gap-1 rounded-md px-2.5 py-1 text-caption font-medium text-muted hover:bg-paper-alt hover:text-ink cursor-pointer"
            >
              {open ? (
                <>
                  <span>Hide controls</span>
                  <ChevronUp className="size-3.5" />
                </>
              ) : (
                <>
                  <span>Customize style</span>
                  <ChevronDown className="size-3.5" />
                </>
              )}
            </button>
          )}

          <Button
            size="sm"
            loading={isLoading}
            disabled={!isExplainScopeValid}
            onClick={handleSubmit}
            className="gap-1.5 shadow-2xs"
          >
            {hasContent ? (
              <>
                <RefreshCw className="size-3.5" />
                Regenerate
              </>
            ) : (
              <>
                <Sparkles className="size-3.5" />
                Generate {mode === 'summarize' ? 'Summary' : 'Explanation'}
              </>
            )}
          </Button>
        </div>
      </div>

      {/* Expanded Controls */}
      {open && (
        <div className="space-y-4 border-t border-line/70 p-4 sm:p-5">
          <div>
            <label className="text-caption font-semibold uppercase tracking-wider text-muted">
              Choose Style
            </label>
            <div
              className={cn(
                'mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-2',
                mode === 'summarize' ? 'lg:grid-cols-4' : 'lg:grid-cols-3',
              )}
            >
              {mode === 'summarize'
                ? SUMMARIZE_PROFILES.map((p) => {
                    const isSelected = sumProfile === p.id;
                    const Icon = p.icon;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleSelectSumProfile(p)}
                        className={cn(
                          'flex flex-col text-left rounded-lg border p-3 transition-all cursor-pointer',
                          isSelected
                            ? 'border-blue bg-blue-wash/35 ring-1 ring-blue shadow-2xs'
                            : 'border-line bg-paper hover:border-line-dark hover:bg-paper-alt/60',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 font-semibold text-caption text-ink">
                            <Icon className={cn('size-3.5', isSelected ? 'text-blue-ink' : 'text-muted')} />
                            {p.label}
                          </span>
                          {isSelected && <Check className="size-3.5 text-blue-ink" />}
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-muted">{p.description}</p>
                      </button>
                    );
                  })
                : EXPLAIN_PROFILES.map((p) => {
                    const isSelected = expProfile === p.id;
                    const Icon = p.icon;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleSelectExpProfile(p.id)}
                        className={cn(
                          'flex flex-col text-left rounded-lg border p-3 transition-all cursor-pointer',
                          isSelected
                            ? 'border-blue bg-blue-wash/35 ring-1 ring-blue shadow-2xs'
                            : 'border-line bg-paper hover:border-line-dark hover:bg-paper-alt/60',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 font-semibold text-caption text-ink">
                            <Icon className={cn('size-3.5', isSelected ? 'text-blue-ink' : 'text-muted')} />
                            {p.label}
                          </span>
                          {isSelected && <Check className="size-3.5 text-blue-ink" />}
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-muted">{p.description}</p>
                      </button>
                    );
                  })}
            </div>
          </div>

          {mode === 'summarize' ? (
            <div className="grid grid-cols-1 gap-4 pt-1 sm:grid-cols-2">
              <div>
                <label className="text-caption font-semibold uppercase tracking-wider text-muted">
                  Summary Length
                </label>
                <div className="mt-1.5 flex rounded-lg border border-line bg-paper-alt/40 p-1">
                  {SUMMARIZE_LENGTHS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleSelectDetail(opt.id)}
                      className={cn(
                        'flex-1 rounded-md py-1 text-caption font-semibold transition-all cursor-pointer',
                        detailLevel === opt.id
                          ? 'bg-paper text-ink shadow-2xs ring-1 ring-line'
                          : 'text-muted hover:text-ink',
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="text-caption font-semibold uppercase tracking-wider text-muted">
                  Formatting Structure
                </label>
                {ownsFormat ? (
                  <div className="mt-1.5 flex min-h-[34px] items-center rounded-lg border border-dashed border-line bg-paper-alt/40 px-3 py-1.5 text-caption text-muted">
                    {activeSumMeta?.fixedFormatLabel}
                  </div>
                ) : (
                  <div className="mt-1.5 flex rounded-lg border border-line bg-paper-alt/40 p-1">
                    {SUMMARIZE_FORMATS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleSelectFormat(opt.id)}
                        className={cn(
                          'flex-1 rounded-md py-1 text-caption font-semibold transition-all cursor-pointer',
                          formatStyle === opt.id
                            ? 'bg-paper text-ink shadow-2xs ring-1 ring-line'
                            : 'text-muted hover:text-ink',
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4 pt-1">
              <div
                className={cn(
                  'grid grid-cols-1 gap-4',
                  (hasPageScope || hasHeadingScope) && 'sm:grid-cols-2',
                )}
              >
                <div>
                  <label className="text-caption font-semibold uppercase tracking-wider text-muted">
                    Reader Depth Level
                  </label>
                  <div
                    className={cn(
                      'mt-1.5 flex rounded-lg border border-line bg-paper-alt/40 p-1',
                      !(hasPageScope || hasHeadingScope) && 'max-w-md',
                    )}
                  >
                    {EXPLAIN_LEVELS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleSelectComplexity(opt.id)}
                        className={cn(
                          'flex-1 rounded-md py-1 text-caption font-semibold transition-all cursor-pointer',
                          complexity === opt.id
                            ? 'bg-paper text-ink shadow-2xs ring-1 ring-line'
                            : 'text-muted hover:text-ink',
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {(hasPageScope || hasHeadingScope) && (
                  <div>
                    <label className="text-caption font-semibold uppercase tracking-wider text-muted">
                      Scope
                    </label>
                    <div className="mt-1.5 flex rounded-lg border border-line bg-paper-alt/40 p-1">
                      <button
                        type="button"
                        onClick={() => handleSelectScope('full')}
                        className={cn(
                          'flex-1 rounded-md px-2.5 py-1 text-caption font-semibold transition-all cursor-pointer',
                          explainScope === 'full'
                            ? 'bg-paper text-ink shadow-2xs ring-1 ring-line'
                            : 'text-muted hover:text-ink',
                        )}
                      >
                        Full document
                      </button>
                      {hasPageScope && (
                        <button
                          type="button"
                          onClick={() => handleSelectScope('pages')}
                          className={cn(
                            'flex-1 rounded-md px-2.5 py-1 text-caption font-semibold transition-all cursor-pointer',
                            explainScope === 'pages'
                              ? 'bg-paper text-ink shadow-2xs ring-1 ring-line'
                              : 'text-muted hover:text-ink',
                          )}
                        >
                          Page range
                        </button>
                      )}
                      {hasHeadingScope && (
                        <button
                          type="button"
                          onClick={() => handleSelectScope('sections')}
                          className={cn(
                            'flex-1 rounded-md px-2.5 py-1 text-caption font-semibold transition-all cursor-pointer',
                            explainScope === 'sections'
                              ? 'bg-paper text-ink shadow-2xs ring-1 ring-line'
                              : 'text-muted hover:text-ink',
                          )}
                        >
                          Sections
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {explainScope === 'pages' && hasPageScope && (
                <div className="flex flex-wrap items-center gap-2 text-caption text-ink">
                  <label className="flex items-center gap-1.5">
                    <span className="text-muted">From page</span>
                    <input
                      type="number"
                      min={1}
                      max={pageCount ?? undefined}
                      value={pageStartInput}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPageStartInput(val);
                        const nextStart = Number.parseInt(val, 10);
                        notifyExplain(expProfile, complexity, 'pages', nextStart, parsedPageEnd, selectedHeadings);
                      }}
                      className="w-20 rounded-md border border-line bg-paper px-2 py-1 text-caption font-medium text-ink focus:border-blue focus:outline-none"
                    />
                  </label>
                  <label className="flex items-center gap-1.5">
                    <span className="text-muted">to</span>
                    <input
                      type="number"
                      min={1}
                      max={pageCount ?? undefined}
                      value={pageEndInput}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPageEndInput(val);
                        const nextEnd = Number.parseInt(val, 10);
                        notifyExplain(expProfile, complexity, 'pages', parsedPageStart, nextEnd, selectedHeadings);
                      }}
                      className="w-20 rounded-md border border-line bg-paper px-2 py-1 text-caption font-medium text-ink focus:border-blue focus:outline-none"
                    />
                  </label>
                  <span className="text-muted">of {pageCount}</span>
                  {!isPageRangeValid && (
                    <span className="text-coral-ink font-medium">
                      Enter a range between 1 and {pageCount}.
                    </span>
                  )}
                </div>
              )}

              {explainScope === 'sections' && hasHeadingScope && (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-1.5">
                    {extractedHeadings.map((heading) => {
                      const selected = selectedHeadings.includes(heading);
                      return (
                        <button
                          key={heading}
                          type="button"
                          onClick={() => handleToggleHeading(heading)}
                          className={cn(
                            'rounded-full border px-2.5 py-1 text-caption font-medium transition-all cursor-pointer',
                            selected
                              ? 'border-blue bg-blue-wash/50 text-blue-ink'
                              : 'border-line bg-paper text-muted hover:border-line-dark hover:text-ink',
                          )}
                        >
                          {heading}
                        </button>
                      );
                    })}
                  </div>
                  {selectedHeadings.length === 0 && (
                    <p className="text-caption text-muted">
                      Select one or more sections to explain only that part.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
