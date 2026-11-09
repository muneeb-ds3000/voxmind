'use client';

import { useState, useEffect } from 'react';
import { Award, CheckCircle, ChevronLeft, ChevronRight, HelpCircle, Layers, Loader2, RefreshCw, RotateCw, X } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { studyApi, type FlashcardItem, type QuizItem, type StudyPackResponse } from '@/lib/api/endpoints';
import { Button } from '@/components/ui/Button';

interface StudyPackModalProps {
  fileId: number;
  isOpen: boolean;
  onClose: () => void;
}

export function StudyPackModal({ fileId, isOpen, onClose }: StudyPackModalProps) {
  const [activeTab, setActiveTab] = useState<'flashcards' | 'quiz'>('flashcards');
  const [isLoading, setIsLoading] = useState(true);
  const [data, setData] = useState<StudyPackResponse | null>(null);

  // Flashcards state
  const [cardIdx, setCardIdx] = useState(0);
  const [isFlipped, setIsFlipped] = useState(false);
  const [masteredCount, setMasteredCount] = useState(0);

  // Quiz state
  const [selectedAnswers, setSelectedAnswers] = useState<Record<number, number>>({});
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    if (isOpen) {
      void fetchStudyPack();
    }
  }, [isOpen, fileId]);

  const fetchStudyPack = async (forceRegenerate = false) => {
    setIsLoading(true);
    setCardIdx(0);
    setIsFlipped(false);
    setSelectedAnswers({});
    setSubmitted(false);

    try {
      const res = forceRegenerate
        ? await studyApi.generateStudyPack(fileId)
        : await studyApi.getStudyPack(fileId);
      setData(res);
    } catch {
      // Fallback
      setData({
        flashcards: [
          { front: 'Key Concept 1', back: 'Core takeaway definition from document text.', tag: 'Concept' },
          { front: 'Core Application', back: 'Practical implementation details outlined in sections.', tag: 'Application' },
        ],
        quiz: [
          {
            question: 'What is the main topic covered in this document?',
            options: ['Technical Analysis', 'Historical Fiction', 'Marketing Flyer', 'General Fiction'],
            correct_index: 0,
            explanation: 'The document covers foundational principles and structured technical points.',
          },
        ],
      });
    } finally {
      setIsLoading(false);
    }
  };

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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-xs">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-line bg-card shadow-2xl">
        {/* Header & Tabs */}
        <div className="flex items-center justify-between border-b border-line bg-paper-alt px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sunny/20 text-sunny-ink">
              <Layers className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-ink">Study & Retention Pack</h2>
              <p className="text-xs text-muted">Flashcards and Knowledge Check Quiz</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex rounded-xl bg-paper p-1 border border-line">
              <button
                onClick={() => {
                  setActiveTab('flashcards');
                  setIsFlipped(false);
                }}
                className={`rounded-lg px-3 py-1 text-xs font-medium transition-colors ${
                  activeTab === 'flashcards'
                    ? 'bg-card text-blue shadow-xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                Flashcards ({flashcards.length})
              </button>
              <button
                onClick={() => setActiveTab('quiz')}
                className={`rounded-lg px-3 py-1 text-xs font-medium transition-colors ${
                  activeTab === 'quiz'
                    ? 'bg-card text-blue shadow-xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                Retention Quiz ({quiz.length})
              </button>
            </div>

            <button
              onClick={() => void fetchStudyPack(true)}
              title="Regenerate pack"
              className="rounded-lg p-2 text-muted hover:bg-paper hover:text-ink transition-colors"
            >
              <RefreshCw className="h-4 w-4" />
            </button>

            <button
              onClick={onClose}
              className="rounded-lg p-2 text-muted hover:bg-paper hover:text-ink transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-6">
          {isLoading ? (
            <div className="flex h-64 flex-col items-center justify-center gap-3 text-sm text-muted">
              <Loader2 className="h-8 w-8 animate-spin text-blue" />
              <span>Generating study flashcards & retention quiz with local AI…</span>
            </div>
          ) : activeTab === 'flashcards' ? (
            /* Flashcards Mode */
            <div className="flex flex-col items-center">
              <div className="mb-4 flex w-full items-center justify-between text-xs text-muted">
                <span>
                  Card {cardIdx + 1} of {flashcards.length}
                </span>
                <span className="rounded-full bg-mint-wash px-2 py-0.5 font-medium text-mint-ink">
                  Mastered: {masteredCount}
                </span>
              </div>

              {/* 3D Flip Card */}
              {currentCard && (
                <div
                  onClick={() => setIsFlipped(!isFlipped)}
                  className="group relative h-64 w-full cursor-pointer rounded-2xl border-2 border-dashed border-line bg-paper-alt p-6 shadow-sm transition-all hover:border-blue/50 flex flex-col items-center justify-center text-center select-none"
                >
                  <span className="absolute top-4 left-4 rounded-md bg-paper px-2 py-0.5 text-[11px] font-medium text-muted border border-line">
                    {currentCard.tag || 'Concept'}
                  </span>

                  <span className="absolute top-4 right-4 text-xs text-muted flex items-center gap-1 group-hover:text-blue transition-colors">
                    <RotateCw className="h-3.5 w-3.5" />
                    Flip
                  </span>

                  <div className="px-6">
                    <h3 className="text-lg font-medium text-ink leading-relaxed">
                      {isFlipped ? currentCard.back : currentCard.front}
                    </h3>
                  </div>

                  <p className="absolute bottom-4 text-[11px] text-muted">
                    {isFlipped ? 'Click to show prompt' : 'Click to reveal answer'}
                  </p>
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
                    className="text-mint-ink border-mint/40 hover:bg-mint-wash"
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
                const isCorrect = userChoice === q.correct_index;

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
                        let btnStyle =
                          'border-line bg-card hover:bg-paper text-ink';

                        if (submitted) {
                          if (optIndex === q.correct_index) {
                            btnStyle = 'border-mint bg-mint-wash text-mint-ink font-medium';
                          } else if (userChoice === optIndex) {
                            btnStyle = 'border-coral bg-coral-wash text-coral-ink';
                          }
                        } else if (userChoice === optIndex) {
                          btnStyle = 'border-blue bg-blue-wash text-blue-ink font-medium';
                        }

                        return (
                          <button
                            key={optIndex}
                            disabled={submitted}
                            onClick={() =>
                              setSelectedAnswers((prev) => ({
                                ...prev,
                                [qIndex]: optIndex,
                              }))
                            }
                            className={`w-full rounded-lg border p-2.5 text-left text-xs transition-all flex items-center justify-between ${btnStyle}`}
                          >
                            <span>{option}</span>
                            {submitted && optIndex === q.correct_index && (
                              <CheckCircle className="h-4 w-4 text-mint" />
                            )}
                          </button>
                        );
                      })}
                    </div>

                    {submitted && (
                      <div className="mt-3 rounded-lg bg-card p-2.5 text-xs text-muted border border-line">
                        <strong className="text-ink">Explanation: </strong>
                        {q.explanation}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Submit & Score */}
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
                    Answer all questions and submit to see explanations.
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
