'use client';

import {
  BookOpen,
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
}

const SUMMARIZE_PROFILES = [
  {
    id: 'structured_clean' as const,
    label: 'Structured & Clean',
    icon: Layers,
    description: 'Clean & reorganize choppy text, OCR bullets, and tables into a polished document with clear headings.',
  },
  {
    id: 'executive_tldr' as const,
    label: 'Executive Brief (TL;DR)',
    icon: Briefcase,
    description: '1-minute high-impact summary with core conclusions, key metrics, and strategic takeaways.',
  },
  {
    id: 'comprehensive_notes' as const,
    label: 'Comprehensive Notes',
    icon: BookOpen,
    description: 'Exhaustive study/research notes preserving all facts, dates, formulas, metrics, and definitions.',
  },
  {
    id: 'action_takeaways' as const,
    label: 'Actionable Takeaways',
    icon: ListChecks,
    description: 'Prioritized checklist of decisions, concrete recommendations, and actionable next steps.',
  },
  {
    id: 'qa_concepts' as const,
    label: 'Conceptual Q&A',
    icon: HelpCircle,
    description: 'High-yield Question-and-Answer pairs covering fundamental ideas, principles, and applications.',
  },
];

const EXPLAIN_PROFILES = [
  {
    id: 'intuitive_analogies' as const,
    label: 'Everyday Analogies',
    icon: Lightbulb,
    description: 'Demystifies dense ideas using intuitive, familiar real-world analogies and simple language.',
  },
  {
    id: 'step_by_step' as const,
    label: 'Step-by-Step Workflow',
    icon: Workflow,
    description: 'Procedural breakdown of mechanisms, processes, or algorithms from start to finish.',
  },
  {
    id: 'technical_deep_dive' as const,
    label: 'Technical Deep-Dive',
    icon: Wrench,
    description: 'In-depth architectural analysis, logic, trade-offs, constraints, and edge cases for specialists.',
  },
  {
    id: 'business_impact' as const,
    label: 'Real-World Impact',
    icon: Briefcase,
    description: 'Focuses on practical significance: why this matters, who is affected, risks, and ROI.',
  },
];

export function UnderstandingConfigPanel({
  mode,
  hasContent,
  isLoading,
  onGenerate,
}: UnderstandingConfigPanelProps) {
  const [open, setOpen] = useState(!hasContent);

  // Summarize state
  const [sumProfile, setSumProfile] = useState<
    'structured_clean' | 'executive_tldr' | 'comprehensive_notes' | 'action_takeaways' | 'qa_concepts'
  >('structured_clean');
  const [detailLevel, setDetailLevel] = useState<'concise' | 'balanced' | 'detailed' | 'complete'>('complete');
  const [formatStyle, setFormatStyle] = useState<'hybrid' | 'bullets' | 'paragraphs'>('hybrid');

  // Explain state
  const [expProfile, setExpProfile] = useState<
    'intuitive_analogies' | 'step_by_step' | 'technical_deep_dive' | 'business_impact'
  >('intuitive_analogies');
  const [complexity, setComplexity] = useState<'beginner' | 'intermediate' | 'advanced'>('beginner');

  const handleSubmit = () => {
    if (mode === 'summarize') {
      onGenerate({
        profile: sumProfile,
        detail_level: detailLevel,
        format_style: formatStyle,
      });
    } else {
      onGenerate({
        profile: expProfile,
        complexity,
      });
    }
  };

  const activeProfileLabel =
    mode === 'summarize'
      ? SUMMARIZE_PROFILES.find((p) => p.id === sumProfile)?.label
      : EXPLAIN_PROFILES.find((p) => p.id === expProfile)?.label;

  return (
    <div className="mb-5 overflow-hidden rounded-xl border border-line bg-paper shadow-2xs transition-all">
      {/* Header bar / Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-paper-alt/50 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <Settings2 className="size-4 text-blue-ink" aria-hidden="true" />
          <span className="text-body font-semibold text-ink">
            {mode === 'summarize' ? 'Summary Parameters' : 'Explanation Parameters'}
          </span>
          <span className="rounded-full bg-blue-wash px-2.5 py-0.5 text-[11px] font-semibold text-blue-ink">
            {activeProfileLabel}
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
                  <span>Customize profile</span>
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
          {/* Profile Cards */}
          <div>
            <label className="text-caption font-semibold uppercase tracking-wider text-muted">
              Choose Style / Profile
            </label>
            <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {mode === 'summarize'
                ? SUMMARIZE_PROFILES.map((p) => {
                    const isSelected = sumProfile === p.id;
                    const Icon = p.icon;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setSumProfile(p.id);
                          if (p.id === 'structured_clean' || p.id === 'comprehensive_notes') {
                            setDetailLevel('complete');
                          }
                        }}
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
                        onClick={() => setExpProfile(p.id)}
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

          {/* Secondary Parameters (Length & Format for Summarize; Complexity for Explain) */}
          {mode === 'summarize' ? (
            <div className="grid grid-cols-1 gap-4 pt-1 sm:grid-cols-2">
              <div>
                <label className="text-caption font-semibold uppercase tracking-wider text-muted">
                  Detail & Length
                </label>
                <div className="mt-1.5 flex rounded-lg border border-line bg-paper-alt/40 p-1">
                  {(
                    [
                      { id: 'concise', label: 'Concise (~20%)' },
                      { id: 'balanced', label: 'Balanced (~40%)' },
                      { id: 'detailed', label: 'Detailed (~65%)' },
                      { id: 'complete', label: 'Complete (100%)' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setDetailLevel(opt.id)}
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
                <div className="mt-1.5 flex rounded-lg border border-line bg-paper-alt/40 p-1">
                  {(
                    [
                      { id: 'hybrid', label: 'Hybrid' },
                      { id: 'bullets', label: 'Bullets Only' },
                      { id: 'paragraphs', label: 'Paragraphs' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setFormatStyle(opt.id)}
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
              </div>
            </div>
          ) : (
            <div className="pt-1">
              <label className="text-caption font-semibold uppercase tracking-wider text-muted">
                Familiarity / Complexity Level
              </label>
              <div className="mt-1.5 flex max-w-md rounded-lg border border-line bg-paper-alt/40 p-1">
                {(
                  [
                    { id: 'beginner', label: 'Beginner / Layman' },
                    { id: 'intermediate', label: 'Intermediate' },
                    { id: 'advanced', label: 'Advanced Specialist' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setComplexity(opt.id)}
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
