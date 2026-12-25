'use client';

import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Filter,
  HelpCircle,
  Loader2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { Button } from '@/components/ui/Button';
import { ApiError } from '@/lib/api/client';
import { studyApi, type StudyPackResponse } from '@/lib/api/endpoints';
import { useModalJobProgress } from '@/lib/hooks/useModalJobProgress';
import { fileDetailHref } from '@/lib/utils/routes';
import { useNotificationsStore } from '@/lib/stores/notifications';
import { cn } from '@/lib/utils/cn';
import { copyFormattedForWord } from '@/lib/utils/wordClipboard';
import type { StudyPackProgress } from '@/types/api';

interface StudyPackModalProps {
  fileId: number;
  filename?: string;
  isOpen: boolean;
  onClose: () => void;
  onAskCopilot?: (question: string) => void;
}

type Rating = 'again' | 'hard' | 'good' | 'easy';

export function StudyPackModal({
  fileId,
  filename,
  isOpen,
  onClose,
  onAskCopilot,
}: StudyPackModalProps) {
  const [activeTab, setActiveTab] = useState<'flashcards' | 'quiz'>('flashcards');
  const [loading, setLoading] = useState(false);
  const [isGeneratingPack, setIsGeneratingPack] = useState(false);
  const [data, setData] = useState<StudyPackResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Generation count selectors
  const [numCards, setNumCards] = useState<number>(5);
  const [numQuiz, setNumQuiz] = useState<number>(5);

  // Flashcards state & SM-2 persistence
  const [cardIndex, setCardIndex] = useState(0);
  const [isFlipped, setIsFlipped] = useState(false);
  const [cardsWeakOnly, setCardsWeakOnly] = useState(false);
  const [progress, setProgress] = useState<StudyPackProgress>({
    card_ratings: {},
    quiz_answers: {},
  });

  // Quiz state
  const [weakOnly, setWeakOnly] = useState(false);
  const [exporting, setExporting] = useState<'docx' | null>(null);
  const [copiedPack, setCopiedPack] = useState(false);

  // Live backend progress polling only while actively generating a study pack
  const liveProgress = useModalJobProgress({
    fileId,
    active: loading && isGeneratingPack,
    stageFilter: (stage) => {
      const lower = stage.toLowerCase();
      return lower.includes('study') || lower.includes('flashcard');
    },
  });

  const fetchAbortRef = useRef<AbortController | null>(null);

  const fetchStudyPack = useCallback(
    async (forceRegenerate = false) => {
      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;
      setLoading(true);
      setIsGeneratingPack(forceRegenerate);
      setErrorMsg(null);
      try {
        const res = forceRegenerate
          ? await studyApi.generateStudyPack(
              fileId,
              { num_cards: numCards, num_quiz: numQuiz },
              controller.signal,
            )
          : await studyApi.getStudyPack(fileId, controller.signal);
        if (controller.signal.aborted) return;
        setData(res);
        setProgress(
          res.progress ?? {
            card_ratings: {},
            quiz_answers: {},
          },
        );
        setCardIndex(0);
        setIsFlipped(false);
        setCardsWeakOnly(false);
        setWeakOnly(false);
        if (forceRegenerate) {
          toast.success(
            res.is_fallback
              ? 'Local AI could not structure cards cleanly; try regenerating.'
              : 'Fresh AI Study Pack ready!',
          );
          if (!res.is_fallback) {
            useNotificationsStore.getState().pushNotification({
              kind: 'ai',
              title: 'Study Pack ready',
              description: filename || `Document #${fileId}`,
              href: fileDetailHref(fileId),
            });
          }
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        const msg =
          err instanceof ApiError
            ? err.message
            : 'Could not generate Study Pack. Check your local model status and try again.';
        setErrorMsg(msg);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setIsGeneratingPack(false);
        }
      }
    },
    [fileId, filename, numCards, numQuiz],
  );

  useEffect(() => {
    if (!isOpen) {
      fetchAbortRef.current?.abort();
      return;
    }
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void fetchStudyPack(false);
    });
    return () => {
      cancelled = true;
      fetchAbortRef.current?.abort();
    };
  }, [isOpen, fileId, fetchStudyPack]);

  const cards = useMemo(() => data?.flashcards ?? [], [data?.flashcards]);
  const weakCardIndices = useMemo(() => {
    const out: number[] = [];
    cards.forEach((_, idx) => {
      const rec = progress.card_ratings[String(idx)];
      if (rec && (rec.rating === 'again' || rec.rating === 'hard')) {
        out.push(idx);
      }
    });
    return out;
  }, [cards, progress.card_ratings]);

  const visibleCardEntries = useMemo(() => {
    const all = cards.map((card, origIdx) => ({ card, origIdx }));
    if (!cardsWeakOnly) return all;
    const weakSet = new Set(weakCardIndices);
    return all.filter((entry) => weakSet.has(entry.origIdx));
  }, [cards, cardsWeakOnly, weakCardIndices]);

  const safeCardPos =
    visibleCardEntries.length > 0
      ? Math.min(cardIndex, visibleCardEntries.length - 1)
      : 0;
  const activeCardEntry = visibleCardEntries[safeCardPos] ?? null;

  // Flashcard keyboard shortcuts inside flashcards tab
  useEffect(() => {
    if (!isOpen || activeTab !== 'flashcards' || visibleCardEntries.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === 'ArrowRight') {
        setIsFlipped(false);
        setCardIndex((prev) => Math.min(visibleCardEntries.length - 1, prev + 1));
      } else if (e.key === 'ArrowLeft') {
        setIsFlipped(false);
        setCardIndex((prev) => Math.max(0, prev - 1));
      } else if (e.key === ' ') {
        e.preventDefault();
        setIsFlipped((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, activeTab, visibleCardEntries.length]);

  const handleRateCard = async (rating: Rating) => {
    if (!activeCardEntry) return;
    const origIdx = activeCardEntry.origIdx;
    const key = String(origIdx);
    try {
      const updated = await studyApi.saveStudyPackProgress(fileId, {
        card_index: origIdx,
        rating,
      });
      setProgress(updated);
      const next = updated.card_ratings[key];
      toast.success(
        next?.interval_days === 0
          ? 'Marked for immediate repeat'
          : `Scheduled review in ${next?.interval_days ?? 1}d`,
      );
      if (cardsWeakOnly && (rating === 'good' || rating === 'easy')) {
        setIsFlipped(false);
        setCardIndex((prev) => Math.max(0, Math.min(prev, visibleCardEntries.length - 2)));
      } else if (safeCardPos < visibleCardEntries.length - 1) {
        setIsFlipped(false);
        setCardIndex((prev) => prev + 1);
      }
    } catch {
      toast.error('Could not save flashcard progress.');
    }
  };

  const handleQuizChoice = async (qIdx: number, optIdx: number, correctIndex: number) => {
    const isCorrect = optIdx === correctIndex;
    // Optimistically update local quizAnswers for crisp feedback
    setProgress((prev) => ({
      ...prev,
      quiz_answers: {
        ...prev.quiz_answers,
        [String(qIdx)]: {
          selected_index: optIdx,
          is_correct: isCorrect,
          updated_at: new Date().toISOString(),
        },
      },
    }));
    try {
      const updated = await studyApi.saveStudyPackProgress(fileId, {
        quiz_index: qIdx,
        selected_index: optIdx,
        is_correct: isCorrect,
      });
      setProgress(updated);
    } catch {
      /* keep optimistic local answer on transient error */
    }
  };

  const handleResetQuiz = async () => {
    try {
      const updated = await studyApi.saveStudyPackProgress(fileId, { reset_progress: true });
      setProgress(updated);
      setCardsWeakOnly(false);
      setWeakOnly(false);
      toast.success('Progress cleared — ready for a fresh round.');
    } catch {
      toast.error('Failed to reset progress.');
    }
  };

  const compileStudyPackText = useCallback(() => {
    const stem = filename ? filename.replace(/\.[^.]+$/, '') : `Document ${fileId}`;
    const cardsList = data?.flashcards ?? [];
    const quizList = data?.quiz ?? [];
    const lines: string[] = [`# Study Pack — ${stem}`, ''];
    if (cardsList.length > 0) {
      lines.push('## Flashcards', '');
      cardsList.forEach((c, i) => {
        lines.push(`### ${i + 1}. [${c.tag || 'Concept'}] ${c.front}`);
        lines.push(c.back, '');
      });
    }
    if (quizList.length > 0) {
      lines.push('## Self-Test Quiz', '');
      quizList.forEach((q, i) => {
        lines.push(`**Q${i + 1}. ${q.question}**`);
        q.options.forEach((opt, idx) => {
          const marker = idx === q.correct_index ? ' (Answer)' : '';
          lines.push(`- ${String.fromCharCode(65 + idx)}. ${opt}${marker}`);
        });
        if (q.explanation) {
          lines.push(`> Explanation: ${q.explanation}`);
        }
        lines.push('');
      });
    }
    return lines.join('\n').trim();
  }, [data?.flashcards, data?.quiz, fileId, filename]);

  const handleCopyPack = async () => {
    const compiled = compileStudyPackText();
    if (!compiled) return;
    try {
      await copyFormattedForWord(compiled);
      setCopiedPack(true);
      toast.success('Study pack copied — ready to paste into Word.');
      window.setTimeout(() => setCopiedPack(false), 1800);
    } catch {
      toast.error('Clipboard access denied.');
    }
  };

  const handleExport = async () => {
    setExporting('docx');
    const stem = filename ? filename.replace(/\.[^.]+$/, '') : `study-pack-${fileId}`;
    try {
      const url = await studyApi.studyPackExportUrl(fileId);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${stem} - Study Pack.docx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success('Exported Word revision sheet (.docx).');
    } catch {
      toast.error('Export unavailable until Study Pack has cards or questions.');
    } finally {
      setExporting(null);
    }
  };

  const quizStats = useMemo(() => {
    const list = data?.quiz ?? [];
    let answered = 0;
    let correct = 0;
    const missedIndices: number[] = [];
    const weakTopics: string[] = [];
    list.forEach((q, idx) => {
      const rec = progress.quiz_answers[String(idx)];
      if (rec) {
        answered += 1;
        if (rec.is_correct) {
          correct += 1;
        } else {
          missedIndices.push(idx);
          weakTopics.push(q.question.replace(/[?]+$/, '').trim());
        }
      }
    });
    return { total: list.length, answered, correct, missedIndices, weakTopics };
  }, [data?.quiz, progress.quiz_answers]);

  // Escape-to-close + scroll lock while modal is open
  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen || typeof document === 'undefined') return null;

  const currentCard = activeCardEntry?.card ?? null;
  const currentOrigIdx = activeCardEntry?.origIdx ?? 0;
  const currentRating = activeCardEntry ? progress.card_ratings[String(currentOrigIdx)] : undefined;
  const reviewedCount = Object.keys(progress.card_ratings).length;

  const visibleQuizEntries = (data?.quiz ?? [])
    .map((q, idx) => ({ q, idx }))
    .filter((entry) => (!weakOnly ? true : quizStats.missedIndices.includes(entry.idx)));

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="AI Study Pack & Retention Deck"
    >
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-line bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header with top-right pinned Close button */}
        <div className="border-b border-line bg-paper-alt px-5 py-3.5 space-y-2.5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex size-8 items-center justify-center rounded-lg bg-blue/10 text-blue shrink-0">
                <Sparkles className="size-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-ink">AI Study Pack &amp; Retention Deck</h2>
                <p className="text-[11px] text-muted">
                  SM-2 spaced-repetition flashcards &amp; adaptive weakness loop
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close Study Pack"
              className="shrink-0 rounded-lg p-1.5 text-muted hover:bg-paper hover:text-ink transition-colors"
            >
              <X className="size-4" />
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            {/* Count selectors */}
            <div className="flex items-center gap-1 rounded-lg border border-line bg-card px-2 py-1 text-[11px] font-medium text-ink">
              <span className="text-muted">Cards:</span>
              <select
                value={numCards}
                onChange={(e) => setNumCards(Number(e.target.value))}
                disabled={loading}
                aria-label="Number of flashcards"
                className="rounded bg-card px-1 py-0.5 font-bold text-ink focus:outline-none cursor-pointer"
              >
                <option value={3} className="bg-card text-ink">3</option>
                <option value={5} className="bg-card text-ink">5</option>
                <option value={8} className="bg-card text-ink">8</option>
                <option value={10} className="bg-card text-ink">10</option>
              </select>
              <span className="text-line mx-0.5">|</span>
              <span className="text-muted">Quiz:</span>
              <select
                value={numQuiz}
                onChange={(e) => setNumQuiz(Number(e.target.value))}
                disabled={loading}
                aria-label="Number of quiz questions"
                className="rounded bg-card px-1 py-0.5 font-bold text-ink focus:outline-none cursor-pointer"
              >
                <option value={3} className="bg-card text-ink">3</option>
                <option value={5} className="bg-card text-ink">5</option>
                <option value={8} className="bg-card text-ink">8</option>
                <option value={10} className="bg-card text-ink">10</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {data && !data.is_fallback && (cards.length > 0 || (data.quiz?.length ?? 0) > 0) && (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleCopyPack()}
                    leadingIcon={
                      copiedPack ? (
                        <Check className="size-3.5 text-mint-ink" />
                      ) : (
                        <Copy className="size-3.5" />
                      )
                    }
                    title="Copy formatted flashcards & quiz (ready to paste into Word)"
                  >
                    {copiedPack ? 'Copied' : 'Copy'}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={exporting !== null}
                    loading={exporting === 'docx'}
                    onClick={() => void handleExport()}
                    leadingIcon={<Download className="size-3.5" />}
                    title="Download formatted Word (.docx) revision sheet"
                  >
                    Export .docx
                  </Button>
                </>
              )}

              <Button
                variant="secondary"
                size="sm"
                disabled={loading}
                onClick={() => void fetchStudyPack(true)}
                leadingIcon={<RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />}
              >
                Regenerate
              </Button>
            </div>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center justify-between border-b border-line bg-paper px-5 pt-2">
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setActiveTab('flashcards')}
              className={cn(
                'flex items-center gap-1.5 border-b-2 pb-2.5 text-xs font-semibold transition-colors',
                activeTab === 'flashcards'
                  ? 'border-blue text-blue-ink'
                  : 'border-transparent text-muted hover:text-ink',
              )}
            >
              <BookOpen className="size-3.5" />
              <span>Flashcards ({cards.length})</span>
              {cards.length > 0 && (
                <span className="rounded-full bg-paper-alt px-1.5 py-0.5 text-[10px] font-medium text-muted">
                  {reviewedCount} rated
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('quiz')}
              className={cn(
                'flex items-center gap-1.5 border-b-2 pb-2.5 text-xs font-semibold transition-colors',
                activeTab === 'quiz'
                  ? 'border-blue text-blue-ink'
                  : 'border-transparent text-muted hover:text-ink',
              )}
            >
              <HelpCircle className="size-3.5" />
              <span>Retention Quiz ({quizStats.total})</span>
            </button>
          </div>

          {activeTab === 'flashcards' && cards.length > 0 && (weakCardIndices.length > 0 || cardsWeakOnly) && (
            <div className="flex items-center gap-1.5 pb-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  setCardsWeakOnly(false);
                  setCardIndex(0);
                  setIsFlipped(false);
                }}
                className={cn(
                  'rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                  !cardsWeakOnly
                    ? 'border-blue bg-blue-wash text-blue-ink'
                    : 'border-line bg-card text-muted hover:text-ink',
                )}
              >
                All cards ({cards.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setCardsWeakOnly(true);
                  setCardIndex(0);
                  setIsFlipped(false);
                }}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                  cardsWeakOnly
                    ? 'border-amber-ink bg-amber-wash text-amber-ink'
                    : 'border-line bg-card text-muted hover:text-ink',
                )}
              >
                <Filter className="size-3" />
                <span>Needs review ({weakCardIndices.length})</span>
              </button>
            </div>
          )}

          {activeTab === 'quiz' && quizStats.answered > 0 && (
            <div className="flex items-center gap-2 pb-2 text-xs">
              <span className="font-semibold text-ink">
                Score: {quizStats.correct}/{quizStats.answered}
              </span>
              {quizStats.missedIndices.length > 0 && (
                <button
                  type="button"
                  onClick={() => setWeakOnly((v) => !v)}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                    weakOnly
                      ? 'border-amber-ink bg-amber-wash text-amber-ink'
                      : 'border-line bg-card text-muted hover:text-ink',
                  )}
                >
                  <Filter className="size-3" />
                  <span>Weak Only ({quizStats.missedIndices.length})</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleResetQuiz()}
                className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-ink"
                title="Reset quiz answers and SM-2 card ratings"
              >
                <RotateCcw className="size-3" />
                Reset
              </button>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6">
          {loading && !data ? (
            <div className="flex h-64 flex-col items-center justify-center gap-3 text-muted">
              <Loader2 className="size-7 animate-spin text-blue" />
              <div className="text-center space-y-1">
                <p className="text-sm font-medium text-ink">
                  {liveProgress?.stage || 'Synthesizing study flashcards & quiz with local AI…'}
                </p>
                {liveProgress && liveProgress.total > 0 && (
                  <p className="text-xs text-muted">
                    Step {Math.min(Math.max(liveProgress.current, 1), liveProgress.total)} of {liveProgress.total}
                  </p>
                )}
              </div>
            </div>
          ) : errorMsg ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-coral/30 bg-coral-wash/35 p-8 text-center">
              <AlertCircle className="size-8 text-coral" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-ink">Could not load Study Pack</p>
                <p className="text-xs text-muted max-w-md">{errorMsg}</p>
              </div>
              <Button size="sm" onClick={() => void fetchStudyPack(true)}>
                Retry Study Pack Generation
              </Button>
            </div>
          ) : data?.is_fallback ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-amber-ink/30 bg-amber-wash/45 p-8 text-center">
              <AlertCircle className="size-8 text-amber-ink" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-ink">
                  Local model returned incomplete Study Pack output
                </p>
                <p className="text-xs text-muted max-w-md">
                  No placeholder cards were saved. Click below to regenerate with the active model.
                </p>
              </div>
              <Button size="sm" onClick={() => void fetchStudyPack(true)}>
                Regenerate Study Pack
              </Button>
            </div>
          ) : data && activeTab === 'flashcards' ? (
            cards.length > 0 && cardsWeakOnly && visibleCardEntries.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-mint/35 bg-mint-wash/35 p-8 text-center">
                <CheckCircle2 className="size-8 text-mint-ink" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-ink">
                    All flagged cards reviewed!
                  </p>
                  <p className="text-xs text-muted max-w-md">
                    Every card previously marked Again or Hard has been upgraded. Switch back to review the full deck anytime.
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setCardsWeakOnly(false);
                    setCardIndex(0);
                    setIsFlipped(false);
                  }}
                >
                  Show all {cards.length} cards
                </Button>
              </div>
            ) : cards.length > 0 && currentCard ? (
              <div className="flex flex-col items-center">
                <div className="mb-3 flex w-full max-w-lg items-center justify-between text-xs text-muted">
                  <span className="rounded-full bg-paper-alt px-2.5 py-0.5 font-medium text-ink border border-line">
                    Topic: {currentCard.tag}
                  </span>
                  <div className="flex items-center gap-2">
                    {currentRating && (
                      <span className="rounded-full bg-mint-wash px-2 py-0.5 text-[10px] font-semibold text-ink">
                        Next: {currentRating.interval_days === 0 ? 'Now' : `${currentRating.interval_days}d`}
                      </span>
                    )}
                    <span>
                      Card {safeCardPos + 1} of {visibleCardEntries.length}
                      {cardsWeakOnly ? ' (Needs review)' : ''}
                    </span>
                  </div>
                </div>

                {/* 3D Flip Card */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setIsFlipped((v) => !v)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      setIsFlipped((v) => !v);
                    }
                  }}
                  aria-label={isFlipped ? 'Flashcard answer, click to show question' : 'Flashcard question, click to reveal answer'}
                  className="flashcard-perspective h-64 w-full max-w-lg cursor-pointer select-none focus:outline-none"
                >
                  <div className="flashcard-inner" data-flipped={isFlipped ? 'true' : 'false'}>
                    {/* Front: Question */}
                    <div className="flashcard-face flex flex-col items-center justify-center rounded-2xl border-[1.5px] border-line bg-paper-alt/90 p-6 text-center text-ink shadow-sm hover:border-blue/40">
                      <span className="absolute top-3 left-4 text-[10px] font-bold uppercase tracking-wider text-muted">
                        Question / Prompt
                      </span>
                      <p className="text-base font-medium leading-relaxed">{currentCard.front}</p>
                      <span className="absolute bottom-3 flex items-center gap-1 text-[11px] text-muted">
                        <RotateCw className="size-3" />
                        Click or press Space to flip
                      </span>
                    </div>

                    {/* Back: Answer */}
                    <div className="flashcard-face flashcard-back flex flex-col items-center justify-center rounded-2xl border-[1.5px] border-blue/45 bg-blue-wash/45 p-6 text-center text-ink shadow-sm">
                      <span className="absolute top-3 left-4 text-[10px] font-bold uppercase tracking-wider text-blue-ink">
                        Answer
                      </span>
                      <p className="text-base font-medium leading-relaxed">{currentCard.back}</p>
                      <span className="absolute bottom-3 flex items-center gap-1 text-[11px] text-muted">
                        <RotateCw className="size-3" />
                        Click or press Space to flip back
                      </span>
                    </div>
                  </div>
                </div>

                {/* SM-2 Mastery Rating Buttons */}
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  {(
                    [
                      { id: 'again', label: 'Again', sub: 'Repeat now', tone: 'border-coral/40 hover:bg-coral-wash text-coral' },
                      { id: 'hard', label: 'Hard', sub: '1d', tone: 'border-amber-ink/30 hover:bg-amber-wash text-amber-ink' },
                      { id: 'good', label: 'Good', sub: 'SM-2', tone: 'border-blue/40 hover:bg-blue-wash text-blue-ink' },
                      { id: 'easy', label: 'Easy', sub: '4d+', tone: 'border-mint/40 hover:bg-mint-wash text-ink' },
                    ] as const
                  ).map((btn) => (
                    <button
                      key={btn.id}
                      type="button"
                      onClick={() => void handleRateCard(btn.id)}
                      className={cn(
                        'rounded-xl border bg-card px-3 py-1.5 text-xs font-semibold transition-colors',
                        btn.tone,
                        currentRating?.rating === btn.id && 'ring-2 ring-blue/40',
                      )}
                    >
                      <span>{btn.label}</span>
                      <span className="ml-1 text-[10px] opacity-75">({btn.sub})</span>
                    </button>
                  ))}
                </div>

                {/* Flashcard Controls */}
                <div className="mt-5 flex items-center gap-4">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={safeCardPos === 0}
                    onClick={() => {
                      setIsFlipped(false);
                      setCardIndex((prev) => Math.max(0, prev - 1));
                    }}
                    leadingIcon={<ChevronLeft className="size-4" />}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={safeCardPos >= visibleCardEntries.length - 1}
                    onClick={() => {
                      setIsFlipped(false);
                      setCardIndex((prev) => Math.min(visibleCardEntries.length - 1, prev + 1));
                    }}
                    trailingIcon={<ChevronRight className="size-4" />}
                  >
                    Next
                  </Button>
                </div>
              </div>
            ) : (
              <p className="text-center text-sm text-muted py-12">
                No flashcards generated yet. Click Regenerate above.
              </p>
            )
          ) : data && activeTab === 'quiz' ? (
            <div className="space-y-6">
              {/* Weak-Spot Readiness Banner */}
              {quizStats.missedIndices.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-ink/30 bg-amber-wash/40 p-3.5">
                  <div className="text-xs">
                    <p className="font-semibold text-ink">
                      Exam Readiness: {quizStats.missedIndices.length} concept
                      {quizStats.missedIndices.length > 1 ? 's' : ''} need reinforcement
                    </p>
                    <p className="text-muted">
                      Ask Copilot to clarify missed questions with simple examples.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {onAskCopilot && (
                      <Button
                        size="sm"
                        leadingIcon={<MessageSquare className="size-3.5" />}
                        onClick={() => {
                          onAskCopilot(
                            `Explain the concepts behind these missed quiz questions simply with examples: ${quizStats.weakTopics
                              .slice(0, 3)
                              .join('; ')}`,
                          );
                          onClose();
                        }}
                      >
                        Ask Copilot Why
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {visibleQuizEntries.map(({ q, idx }) => {
                const saved = progress.quiz_answers[String(idx)];
                const picked = saved?.selected_index;
                const isSubmitted = picked !== undefined;
                const isRight = picked === q.correct_index;

                return (
                  <div key={idx} className="rounded-xl border border-line bg-paper/70 p-4 shadow-2xs">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm font-semibold text-ink">
                        <span className="text-blue mr-1.5">Q{idx + 1}.</span>
                        {q.question}
                      </p>
                      {isSubmitted && (
                        isRight ? (
                          <CheckCircle2 className="size-4.5 text-mint shrink-0" />
                        ) : (
                          <XCircle className="size-4.5 text-coral shrink-0" />
                        )
                      )}
                    </div>

                    <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {q.options.map((opt, optIdx) => {
                        const selected = picked === optIdx;
                        const isOptionCorrect = optIdx === q.correct_index;
                        return (
                          <button
                            key={optIdx}
                            type="button"
                            disabled={isSubmitted}
                            onClick={() => {
                              if (isSubmitted) return;
                              void handleQuizChoice(idx, optIdx, q.correct_index);
                            }}
                            className={cn(
                              'flex items-center gap-2 rounded-lg border p-2.5 text-left text-xs transition-all',
                              isSubmitted ? 'cursor-default' : 'cursor-pointer',
                              isSubmitted
                                ? isOptionCorrect
                                  ? 'border-mint bg-mint-wash/50 text-ink font-semibold'
                                  : selected
                                    ? 'border-coral bg-coral-wash/50 text-coral font-semibold'
                                    : 'border-line bg-card text-muted opacity-75'
                                : selected
                                  ? 'border-blue bg-blue-wash text-blue-ink font-medium ring-1 ring-blue/40'
                                  : 'border-line bg-card text-ink hover:bg-paper-alt',
                            )}
                          >
                            <span
                              className={cn(
                                'flex size-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-bold',
                                selected
                                  ? 'border-blue bg-blue text-white'
                                  : 'border-line bg-paper text-muted',
                              )}
                            >
                              {String.fromCharCode(65 + optIdx)}
                            </span>
                            <span className="flex-1">{opt}</span>
                          </button>
                        );
                      })}
                    </div>

                    {isSubmitted && (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue/20 bg-blue-wash/35 p-2.5 text-xs text-ink">
                        <p className="flex-1 min-w-[200px]">
                          <span className="font-semibold text-blue-ink">Explanation: </span>
                          {q.explanation}
                        </p>
                        {!isRight && onAskCopilot && (
                          <button
                            type="button"
                            onClick={() => {
                              onAskCopilot(
                                `Why is the correct answer for "${q.question}" "${q.options[q.correct_index]}" instead of "${q.options[picked]}"?`,
                              );
                              onClose();
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-blue/30 bg-card px-2.5 py-1 text-[11px] font-semibold text-blue-ink hover:bg-blue-wash"
                          >
                            <MessageSquare className="size-3" />
                            Ask Copilot why
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {visibleQuizEntries.length === 0 && (
                <p className="text-center text-sm text-muted py-12">
                  No quiz questions match this filter yet.
                </p>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
