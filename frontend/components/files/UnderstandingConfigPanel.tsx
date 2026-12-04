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
  ) => {
    onExplainOptionsChange?.({
      profile: nextProfile,
      complexity: nextComplexity,
    });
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
      const opts: ExplainOptions = {
        profile: expProfile,
        complexity,
      };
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

  const activeBadge =
    mode === 'summarize'
      ? `${activeSumMeta?.shortLabel ?? sumProfile} · ${activeLengthLabel} · ${activeFormatLabel}`
      : `${activeExpMeta?.label ?? expProfile} · ${activeComplexityLabel}`;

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
            <div className="pt-1">
              <label className="text-caption font-semibold uppercase tracking-wider text-muted">
                Reader Depth Level
              </label>
              <div className="mt-1.5 flex max-w-md rounded-lg border border-line bg-paper-alt/40 p-1">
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
          )}
        </div>
      )}
    </div>
  );
}
