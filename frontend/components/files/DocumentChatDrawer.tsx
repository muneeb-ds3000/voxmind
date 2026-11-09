'use client';

import { useState, useRef, useEffect } from 'react';
import { Bot, ChevronRight, CornerDownLeft, Loader2, Send, Sparkles, User, X } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { studyApi, type DocumentChatResponse } from '@/lib/api/endpoints';
import { Button } from '@/components/ui/Button';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: string[];
}

interface DocumentChatDrawerProps {
  fileId: number;
  isOpen: boolean;
  onClose: () => void;
  onCitationClick?: (citation: string) => void;
}

const SUGGESTED_QUESTIONS = [
  'What are the primary conclusions?',
  'Explain the main concept in simple terms',
  'What methods or algorithms are introduced?',
];

export function DocumentChatDrawer({
  fileId,
  isOpen,
  onClose,
  onCitationClick,
}: DocumentChatDrawerProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'init',
      role: 'assistant',
      content:
        'Hello! I am your VoxMind study companion. Ask me anything about this document, its diagrams, or concepts, and I will cite exact sections.',
    },
  ]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isLoading]);

  const handleSend = async (questionText?: string) => {
    const q = (questionText || input).trim();
    if (!q || isLoading) return;

    const userMsg: ChatMessage = {
      id: String(Date.now()),
      role: 'user',
      content: q,
    };

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setIsLoading(true);

    try {
      const history = messages
        .filter((m) => m.id !== 'init')
        .map((m) => ({ role: m.role, content: m.content }));

      const res = await studyApi.chat(fileId, q, history);

      const assistantMsg: ChatMessage = {
        id: String(Date.now() + 1),
        role: 'assistant',
        content: res.answer,
        citations: res.citations,
      };

      setMessages((prev) => [...prev, assistantMsg]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: String(Date.now() + 1),
          role: 'assistant',
          content: 'Sorry, I encountered an issue querying the document. Please try again.',
        },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <AnimatePresence>
      <motion.aside
        initial={{ opacity: 0, x: 300 }}
        animate={{ opacity: 1, x: 0 }}
        exit={{ opacity: 0, x: 300 }}
        transition={{ type: 'spring', damping: 25, stiffness: 200 }}
        className="fixed top-16 right-4 bottom-24 z-40 flex w-96 flex-col overflow-hidden rounded-2xl border border-line bg-card shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line bg-paper-alt px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue/10 text-blue">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-ink">Ask Document</h3>
              <p className="text-[11px] text-muted">Offline Grounded AI</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-muted hover:bg-paper hover:text-ink transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Message History */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4">
          {messages.map((m) => (
            <div
              key={m.id}
              className={`flex flex-col ${
                m.role === 'user' ? 'items-end' : 'items-start'
              }`}
            >
              <div
                className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed shadow-sm ${
                  m.role === 'user'
                    ? 'bg-blue text-white rounded-br-none'
                    : 'bg-paper-alt text-ink border border-line rounded-bl-none'
                }`}
              >
                {m.content}

                {/* Grounded Citation Chips */}
                {m.citations && m.citations.length > 0 && (
                  <div className="mt-2.5 pt-2 border-t border-line/60 flex flex-wrap gap-1">
                    <span className="text-[10px] text-muted mr-1 font-medium">Citations:</span>
                    {m.citations.map((cite, idx) => (
                      <button
                        key={idx}
                        onClick={() => onCitationClick?.(cite)}
                        className="inline-flex items-center rounded-md bg-blue-wash px-1.5 py-0.5 text-[10px] font-medium text-blue-ink hover:bg-blue/20 transition-colors"
                        title="Jump to this section in document"
                      >
                        📌 {cite}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}

          {isLoading && (
            <div className="flex items-center gap-2 text-xs text-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue" />
              <span>Analyzing document context…</span>
            </div>
          )}
        </div>

        {/* Suggested Quick Questions */}
        {messages.length === 1 && (
          <div className="border-t border-line/60 bg-paper/50 p-2">
            <div className="mb-1.5 flex items-center gap-1 text-[11px] font-medium text-muted">
              <Sparkles className="h-3 w-3 text-sunny" />
              <span>Suggested questions:</span>
            </div>
            <div className="flex flex-col gap-1">
              {SUGGESTED_QUESTIONS.map((sq, i) => (
                <button
                  key={i}
                  onClick={() => handleSend(sq)}
                  className="rounded-lg border border-line bg-card px-2.5 py-1 text-left text-[11px] text-ink hover:border-blue hover:bg-blue-wash/40 transition-colors"
                >
                  {sq}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Input Bar */}
        <div className="border-t border-line p-3 bg-card">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend();
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask a question about this file…"
              disabled={isLoading}
              className="flex-1 rounded-xl border border-line bg-paper-alt px-3 py-2 text-xs text-ink placeholder:text-muted focus:border-blue focus:outline-none focus:ring-1 focus:ring-blue"
            />
            <Button
              type="submit"
              disabled={isLoading || !input.trim()}
              size="sm"
              className="h-8 w-8 !p-0 rounded-xl"
            >
              <Send className="h-3.5 w-3.5" />
            </Button>
          </form>
        </div>
      </motion.aside>
    </AnimatePresence>
  );
}
