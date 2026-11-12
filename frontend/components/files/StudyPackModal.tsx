'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  Award,
  CheckCircle,
  ChevronLeft,
  ChevronRight,
  HelpCircle,
  Layers,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { studyApi, type FlashcardItem, type QuizItem, type StudyPackResponse } from '@/lib/api/endpoints';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils/cn';

interface StudyPackModalProps {
  fileId: number;
  isOpen: boolean;
  onClose: () => void;
  isStale?: boolean;
  onRegenerated?: () => void;
}

const COUNT_OPTIONS = [3, 5, 8, 10];

export function StudyPackModal({
  fileId,
  isOpen,
  onClose,
  isStale = false,
  onRegenerated,
}: StudyPackModalProps) {
  const [activeTab, setActiveTab] = useState<'flashcards' | 'quiz'>('flashcards');
  const [isLoading, setIsLoading] = useState(true);
  const [data, setData] = useState<StudyPackResponse | null>(null);

  // Configurable counts (default: 5 cards, 5 quiz questions)
  const [numCards, setNumCards] = useState<number>(5);
  const [numQuiz, setNumQuiz] = useState<number>(5);

  // Flashcards state
  const [cardIdx, setCardIdx] = useState(0);
  const [isFlipped, setIsFlipped] = useState(false);
  const [masteredCount, setMasteredCount] = useState(0);

  // Quiz state
  const [selectedAnswers, setSelectedAnswers] = useState<Record<number, number>>({});
  const [submitted, setSubmitted] = useState(false);

  const fetchStudyPack = useCallback(
    async (forceRegenerate = false) => {
      setIsLoading(true);
      setCardIdx(0);
      setIsFlipped(false);
      setSelectedAnswers({});
      setSubmitted(false);

      try {
        const res = forceRegenerate
          ? await studyApi.generateStudyPack(fileId, { num_cards: numCards, num_quiz: numQuiz })
          : await studyApi.getStudyPack(fileId);
        setData(res);
        if (forceRegenerate) {
          onRegenerated?.();
        }
      } catch {
        // Fallback demo pack
        setData({
          flashcards: [
            { front: 'Key Concept 1', back: 'Core takeaway definition from document text.', tag: 'Concept' },
            { front: 'Core Application', back: 'Practical implementation details outlined in sections.', tag: 'Application' },
            { front: 'Structural Pattern', back: 'Defines flexible relationships between objects and behaviors.', tag: 'Architecture' },
            { front: 'Runtime Composition', back: 'Dynamically attaches responsibilities to objects without modifying classes.', tag: 'Behavior' },
            { front: 'Maintainability Principle', back: 'Promotes open for extension, closed for modification.', tag: 'Design' },
          ].slice(0, numCards),
          quiz: [
            {
              question: 'What is the primary topic covered in this document?',
              options: ['Technical Analysis', 'Historical Fiction', 'Marketing Flyer', 'General Fiction'],
              correct_index: 0,
              explanation: 'The document covers foundational principles and structured technical points.',
            },
            {
              question: 'How are responsibilities added to components in the pattern?',
              options: ['Static inheritance only', 'Dynamically at runtime via wrapping', 'Global state mutations', 'Database triggers'],
              correct_index: 1,
              explanation: 'The pattern uses wrapping decorators to add responsibilities at runtime.',
            },
          ].slice(0, numQuiz),
        });
      } finally {
        setIsLoading(false);
      }
    },
    [fileId, numCards, numQuiz],
  );

  useEffect(() => {
    if (isOpen) {
      void fetchStudyPack();
    }
  }, [isOpen, fileId, fetchStudyPack]);

  // Keyboard navigation for flashcards (Left/Right to navigate, Space/Enter to flip)
  useEffect(() => {
    if (!isOpen || activeTab !== 'flashcards') return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        setIsFlipped((f) => !f);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setCardIdx((i) => Math.max(0, i - 1));
        setIsFlipped(false);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        const flashcardsLen = data?.flashcards?.length ?? 0;
        setCardIdx((i) => Math.min(flashcardsLen - 1, i + 1));
        setIsFlipped(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, activeTab, data]);

  if (!isOpen) return null;

  const flashcards = data?.flashcards || [];
  const quiz = data?.quiz || [];
  const currentCard = flashcards[cardIdx];

  const calculateScore = () => {
    let score = 0;
    quiz.forEach((q, i) => {
      if (selectedAnswers[i] === q.correct_index) score++;
    });
    return score;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-xs animate-in fade-in-50">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-line bg-card shadow-2xl">
        {/* Header & Tabs */}
        <div className="flex items-center justify-between border-b border-line bg-paper-alt px-6 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sunny/20 text-sunny-ink shadow-2xs">
              <Layers className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-ink">Study & Retention Pack</h2>
              <p className="text-xs text-muted">Interactive Flashcards and Retention Quiz</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex rounded-xl bg-paper p-1 border border-line shadow-2xs">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('flashcards');
                  setIsFlipped(false);
                }}
                className={cn(
                  'rounded-lg px-3 py-1 text-xs font-semibold transition-colors',
                  activeTab === 'flashcards'
                    ? 'bg-card text-blue shadow-xs'
                    : 'text-muted hover:text-ink',
                )}
              >
                Flashcards ({flashcards.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('quiz')}
                className={cn(
                  'rounded-lg px-3 py-1 text-xs font-semibold transition-colors',
                  activeTab === 'quiz'
                    ? 'bg-card text-blue shadow-xs'
                    : 'text-muted hover:text-ink',
                )}
              >
                Retention Quiz ({quiz.length})
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-2 text-muted hover:bg-paper hover:text-ink transition-colors"
              title="Close modal"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Generation Quantity & Variety Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-paper px-6 py-2.5 text-xs select-none">
          <div className="flex flex-wrap items-center gap-4">
            {/* Flashcard Count Selector */}
            <div className="flex items-center gap-2">
              <span className="font-medium text-muted">Cards:</span>
              <div className="flex items-center rounded-md border border-line bg-paper-alt p-0.5">
                {COUNT_OPTIONS.map((count) => (
                  <button
                    key={`cards-${count}`}
                    type="button"
                    onClick={() => setNumCards(count)}
                    className={cn(
                      'rounded px-2 py-0.5 text-[11px] font-medium transition-colors',
                      numCards === count
                        ? 'bg-blue text-white shadow-2xs font-bold'
                        : 'text-muted hover:text-ink',
                    )}
                  >
                    {count}
                  </button>
                ))}
              </div>
            </div>

            <div className="h-4 w-px bg-line" />

            {/* Quiz Count Selector */}
            <div className="flex items-center gap-2">
              <span className="font-medium text-muted">Quiz:</span>
              <div className="flex items-center rounded-md border border-line bg-paper-alt p-0.5">
                {COUNT_OPTIONS.map((count) => (
                  <button
                    key={`quiz-${count}`}
                    type="button"
                    onClick={() => setNumQuiz(count)}
                    className={cn(
                      'rounded px-2 py-0.5 text-[11px] font-medium transition-colors',
                      numQuiz === count
                        ? 'bg-blue text-white shadow-2xs font-bold'
                        : 'text-muted hover:text-ink',
                    )}
                  >
                    {count}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Regenerate Fresh Pack Button */}
          <Button
            size="sm"
            variant="secondary"
            disabled={isLoading}
            onClick={() => void fetchStudyPack(true)}
            className="h-7 text-[11px] gap-1.5 px-3 rounded-md"
            title="Generate brand new questions and cards without repeating previous ones"
          >
            <RefreshCw className={cn('size-3 text-blue', isLoading && 'animate-spin')} />
            <span>Generate Fresh Pack</span>
          </Button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-6">
          {isStale && !isLoading && (
            <div
              role="status"
              className="mb-4 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-sunny/45 bg-sunny-wash px-3.5 py-2.5 text-xs text-amber-ink"
            >
              <span className="font-medium">
                🟡 Source text was edited since these cards &amp; quiz were generated.
              </span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void fetchStudyPack(true)}
                leadingIcon={<RefreshCw className="size-3" />}
                className="h-7 px-2.5 text-[11px]"
              >
                Refresh Pack
              </Button>
            </div>
          )}
          {isLoading ? (
            <div className="flex h-72 flex-col items-center justify-center gap-3 text-sm text-muted">
              <Loader2 className="h-8 w-8 animate-spin text-blue" />
              <span className="font-medium">
                Generating {numCards} unique flashcards & {numQuiz} retention quiz questions…
              </span>
              <span className="text-xs text-muted/70">Ensuring novelty and avoiding repeat questions</span>
            </div>
          ) : activeTab === 'flashcards' ? (
            /* Flashcards Mode */
            <div className="flex flex-col items-center">
              <div className="mb-4 flex w-full items-center justify-between text-xs text-muted">
                <span className="font-medium">
                  Card {cardIdx + 1} of {flashcards.length}
                </span>
                <span className="rounded-full bg-mint-wash px-2.5 py-0.5 font-semibold text-mint-ink border border-mint/20">
                  Mastered: {masteredCount}
                </span>
              </div>

              {/* 3D Flip Card Container */}
              {currentCard && (
                <div
                  onClick={() => setIsFlipped((prev) => !prev)}
                  className="group relative h-72 w-full cursor-pointer [perspective:1000px] select-none"
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === ' ' || e.key === 'Enter') {
                      e.preventDefault();
                      setIsFlipped((f) => !f);
                    }
                  }}
                  aria-label="Flashcard - click anywhere to reveal answer or question"
                >
                  <motion.div
                    className="relative h-full w-full rounded-2xl shadow-sm transition-all duration-500 [transform-style:preserve-3d]"
                    animate={{ rotateY: isFlipped ? 180 : 0 }}
                    transition={{ duration: 0.45, ease: [0.23, 1, 0.32, 1] }}
                  >
                    {/* Front Side: Question / Prompt */}
                    <div className="absolute inset-0 h-full w-full rounded-2xl border-2 border-line bg-card p-6 [backface-visibility:hidden] flex flex-col items-center justify-center text-center shadow-xs transition-colors group-hover:border-blue/50">
                      <span className="absolute top-4 left-4 rounded-md bg-paper px-2.5 py-0.5 text-[11px] font-semibold text-muted border border-line">
                        {currentCard.tag || 'Concept'}
                      </span>

                      <div className="my-auto px-6 max-h-[170px] overflow-y-auto">
                        <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-blue">
                          Question / Prompt
                        </span>
                        <h3 className="text-lg font-semibold text-ink leading-relaxed">
                          {currentCard.front}
                        </h3>
                      </div>

                      <p className="absolute bottom-4 text-xs font-medium text-muted/80 flex items-center gap-1.5">
                        <span className="inline-block size-1.5 rounded-full bg-blue animate-pulse" />
                        Click card anywhere to reveal answer
                      </p>
                    </div>

                    {/* Back Side: Answer & Explanation (180deg rotated) */}
                    <div className="absolute inset-0 h-full w-full rounded-2xl border-2 border-blue/40 bg-blue-wash/25 p-6 [backface-visibility:hidden] [transform:rotateY(180deg)] flex flex-col items-center justify-center text-center shadow-md">
                      <span className="absolute top-4 left-4 rounded-md bg-blue/15 px-2.5 py-0.5 text-[11px] font-semibold text-blue-ink border border-blue/30">
                        Answer & Explanation
                      </span>

                      <div className="my-auto px-6 max-h-[170px] overflow-y-auto">
                        <h3 className="text-base font-medium text-ink leading-relaxed">
                          {currentCard.back}
                        </h3>
                      </div>

                      <p className="absolute bottom-4 text-xs font-medium text-blue/80 flex items-center gap-1.5">
                        <span className="inline-block size-1.5 rounded-full bg-blue" />
                        Click card anywhere to show question
                      </p>
                    </div>
                  </motion.div>
                </div>
              )}

              {/* Navigation Controls */}
              <div className="mt-6 flex w-full items-center justify-between">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={cardIdx === 0}
                  onClick={() => {
                    setCardIdx((i) => Math.max(0, i - 1));
                    setIsFlipped(false);
                  }}
                  className="flex items-center gap-1"
                >
                  <ChevronLeft className="h-4 w-4" /> Previous
                </Button>

                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setMasteredCount((c) => c + 1);
                      if (cardIdx < flashcards.length - 1) {
                        setCardIdx((i) => i + 1);
                        setIsFlipped(false);
                      }
                    }}
                    className="text-mint-ink border-mint/40 hover:bg-mint-wash font-semibold"
                  >
                    ✓ Mark Mastered
                  </Button>
                </div>

                <Button
                  variant="ghost"
                  size="sm"
                  disabled={cardIdx === flashcards.length - 1}
                  onClick={() => {
                    setCardIdx((i) => Math.min(flashcards.length - 1, i + 1));
                    setIsFlipped(false);
                  }}
                  className="flex items-center gap-1"
                >
                  Next <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          ) : (
            /* Quiz Mode */
            <div className="space-y-6">
              {quiz.map((q, qIndex) => {
                const userChoice = selectedAnswers[qIndex];

                return (
                  <div
                    key={qIndex}
                    className="rounded-xl border border-line bg-paper-alt/50 p-4 shadow-xs"
                  >
                    <h4 className="text-sm font-semibold text-ink mb-3">
                      {qIndex + 1}. {q.question}
                    </h4>

                    <div className="space-y-2">
                      {q.options.map((option, optIndex) => {
                        let btnStyle = 'border-line bg-card hover:bg-paper text-ink';

                        if (submitted) {
                          if (optIndex === q.correct_index) {
                            btnStyle = 'border-mint bg-mint-wash text-mint-ink font-semibold';
                          } else if (userChoice === optIndex) {
                            btnStyle = 'border-coral bg-coral-wash text-coral-ink';
                          }
                        } else if (userChoice === optIndex) {
                          btnStyle = 'border-blue bg-blue-wash text-blue-ink font-semibold';
                        }

                        return (
                          <button
                            key={optIndex}
                            type="button"
                            disabled={submitted}
                            onClick={() =>
                              setSelectedAnswers((prev) => ({
                                ...prev,
                                [qIndex]: optIndex,
                              }))
                            }
                            className={cn(
                              'w-full rounded-lg border p-2.5 text-left text-xs transition-all flex items-center justify-between',
                              btnStyle,
                            )}
                          >
                            <span>{option}</span>
                            {submitted && optIndex === q.correct_index && (
                              <CheckCircle className="h-4 w-4 text-mint shrink-0" />
                            )}
                          </button>
                        );
                      })}
                    </div>

                    {submitted && (
                      <div className="mt-3 rounded-lg bg-card p-3 text-xs text-muted border border-line">
                        <strong className="text-ink">Explanation: </strong>
                        {q.explanation}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Submit & Score Footer */}
              <div className="flex items-center justify-between pt-4 border-t border-line">
                {submitted ? (
                  <div className="flex items-center gap-2">
                    <Award className="h-5 w-5 text-sunny-ink" />
                    <span className="text-sm font-bold text-ink">
                      Score: {calculateScore()} / {quiz.length} (
                      {Math.round((calculateScore() / quiz.length) * 100)}%)
                    </span>
                  </div>
                ) : (
                  <span className="text-xs text-muted">
                    Answer questions and submit to check score and detailed explanations.
                  </span>
                )}

                {submitted ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setSelectedAnswers({});
                      setSubmitted(false);
                    }}
                  >
                    Retake Quiz
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    disabled={Object.keys(selectedAnswers).length === 0}
                    onClick={() => setSubmitted(true)}
                  >
                    Submit Answers
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
