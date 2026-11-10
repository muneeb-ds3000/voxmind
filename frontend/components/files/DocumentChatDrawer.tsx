'use client';

/**
 * Interactive Moveable & Resizeable Document Chat Window (Ask Document).
 *
 * Provides grounded offline Q&A against the active document context.
 * Users can freely drag the window anywhere on screen via the header bar
 * and resize it from any edge or corner to comfortably read and cross-reference
 * content alongside the document canvas.
 */

import { useState, useRef, useEffect } from 'react';
import {
  Bot,
  ChevronRight,
  CornerDownLeft,
  GripHorizontal,
  Loader2,
  Maximize2,
  Minimize2,
  Send,
  Sparkles,
  User,
  X,
} from 'lucide-react';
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

const MIN_WIDTH = 340;
const MIN_HEIGHT = 420;
const DEFAULT_WIDTH = 440;
const DEFAULT_HEIGHT = 600;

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

  // Position and dimension state (persists across open/close toggles in session)
  const [pos, setPos] = useState<{ x: number; y: number }>({ x: 260, y: 80 });
  const [size, setSize] = useState<{ width: number; height: number }>({
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
  });
  const [isMaximized, setIsMaximized] = useState(false);

  // Dragging and resizing tracking refs
  const dragRef = useRef<{
    startX: number;
    startY: number;
    initialPosX: number;
    initialPosY: number;
  } | null>(null);

  const resizeRef = useRef<{
    direction: 'e' | 'w' | 's' | 'se' | 'sw';
    startX: number;
    startY: number;
    initialWidth: number;
    initialHeight: number;
    initialPosX: number;
    initialPosY: number;
  } | null>(null);

  // Center/left alignment on initial mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const initialWidth = Math.min(DEFAULT_WIDTH, window.innerWidth - 40);
    const initialHeight = Math.min(DEFAULT_HEIGHT, window.innerHeight - 100);
    const initialX =
      window.innerWidth >= 1024
        ? 260
        : Math.max(16, Math.round((window.innerWidth - initialWidth) / 2));
    const initialY = Math.max(
      70,
      Math.min(100, window.innerHeight - initialHeight - 30),
    );

    setPos({ x: initialX, y: initialY });
    setSize({ width: initialWidth, height: initialHeight });
  }, []);

  // Auto-scroll chat history on new messages
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isLoading]);

  // Window drag via header
  const handlePointerDownHeader = (e: React.PointerEvent<HTMLDivElement>) => {
    if (
      (e.target as HTMLElement).closest('button') ||
      (e.target as HTMLElement).closest('input')
    ) {
      return;
    }
    if (isMaximized) return;

    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      initialPosX: pos.x,
      initialPosY: pos.y,
    };

    const handlePointerMove = (moveEvent: PointerEvent) => {
      if (!dragRef.current) return;
      const dx = moveEvent.clientX - dragRef.current.startX;
      const dy = moveEvent.clientY - dragRef.current.startY;

      const maxX = Math.max(10, window.innerWidth - size.width - 10);
      const maxY = Math.max(10, window.innerHeight - 60);

      const nextX = Math.max(
        10,
        Math.min(maxX, dragRef.current.initialPosX + dx),
      );
      const nextY = Math.max(
        10,
        Math.min(maxY, dragRef.current.initialPosY + dy),
      );

      setPos({ x: nextX, y: nextY });
    };

    const handlePointerUp = () => {
      dragRef.current = null;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

  // Window resize from edges or corners
  const startResize = (
    direction: 'e' | 'w' | 's' | 'se' | 'sw',
    e: React.PointerEvent<HTMLDivElement>,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    if (isMaximized) return;

    resizeRef.current = {
      direction,
      startX: e.clientX,
      startY: e.clientY,
      initialWidth: size.width,
      initialHeight: size.height,
      initialPosX: pos.x,
      initialPosY: pos.y,
    };

    const handlePointerMove = (moveEvent: PointerEvent) => {
      if (!resizeRef.current) return;
      const {
        direction,
        startX,
        startY,
        initialWidth,
        initialHeight,
        initialPosX,
      } = resizeRef.current;

      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;

      let newWidth = initialWidth;
      let newHeight = initialHeight;
      let newPosX = initialPosX;

      const maxWidth = window.innerWidth - 20;
      const maxHeight = window.innerHeight - 30;

      if (direction === 'e' || direction === 'se') {
        newWidth = Math.max(MIN_WIDTH, Math.min(maxWidth, initialWidth + dx));
      }
      if (direction === 'w' || direction === 'sw') {
        const potentialWidth = initialWidth - dx;
        if (
          potentialWidth >= MIN_WIDTH &&
          potentialWidth <= maxWidth &&
          initialPosX + dx >= 10
        ) {
          newWidth = potentialWidth;
          newPosX = initialPosX + dx;
        }
      }
      if (direction === 's' || direction === 'se' || direction === 'sw') {
        newHeight = Math.max(
          MIN_HEIGHT,
          Math.min(maxHeight, initialHeight + dy),
        );
      }

      setSize({ width: newWidth, height: newHeight });
      if (newPosX !== initialPosX) {
        setPos((prev) => ({ ...prev, x: newPosX }));
      }
    };

    const handlePointerUp = () => {
      resizeRef.current = null;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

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
          content:
            'Sorry, I encountered an issue querying the document. Please try again.',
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
        initial={{ opacity: 0, scale: 0.94 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.94 }}
        transition={{ duration: 0.16 }}
        style={{
          left: isMaximized ? 16 : pos.x,
          top: isMaximized ? 16 : pos.y,
          width: isMaximized ? 'calc(100vw - 32px)' : size.width,
          height: isMaximized ? 'calc(100vh - 32px)' : size.height,
        }}
        className="fixed z-40 flex flex-col overflow-hidden rounded-2xl border-[1.5px] border-line bg-card shadow-2xl backdrop-blur-md"
      >
        {/* Drag Header Bar */}
        <div
          onPointerDown={handlePointerDownHeader}
          onDoubleClick={() => setIsMaximized(!isMaximized)}
          className="flex shrink-0 cursor-grab items-center justify-between border-b border-line bg-paper-alt/90 px-4 py-2.5 select-none active:cursor-grabbing"
          title="Drag to move chat window (Double-click to toggle maximize)"
        >
          <div className="flex items-center gap-2">
            <GripHorizontal className="h-4 w-4 shrink-0 text-muted/50" />
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue/10 text-blue">
              <Bot className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <h3 className="text-xs font-bold text-ink">Ask Document</h3>
                <span className="rounded-full bg-blue-wash px-1.5 py-0.2 text-[9px] font-semibold text-blue-ink">
                  AI Companion
                </span>
              </div>
              <p className="text-[10px] text-muted">Offline Grounded Q&amp;A</p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setIsMaximized(!isMaximized)}
              title={isMaximized ? 'Restore window size' : 'Maximize window'}
              className="rounded-lg p-1 text-muted transition-colors hover:bg-paper hover:text-ink"
            >
              {isMaximized ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              title="Close chat window"
              className="rounded-lg p-1 text-muted transition-colors hover:bg-paper hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Message History */}
        <div ref={scrollRef} className="flex-1 min-h-0 space-y-4 overflow-y-auto p-4 [scrollbar-width:thin]">
          {messages.map((m) => (
            <div
              key={m.id}
              className={`flex flex-col ${
                m.role === 'user' ? 'items-end' : 'items-start'
              }`}
            >
              <div
                className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed shadow-xs ${
                  m.role === 'user'
                    ? 'rounded-br-none bg-blue text-white'
                    : 'rounded-bl-none border border-line bg-paper-alt text-ink'
                }`}
              >
                {m.content}

                {/* Grounded Citation Chips */}
                {m.citations && m.citations.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-1 border-t border-line/60 pt-2">
                    <span className="mr-1 text-[10px] font-medium text-muted">
                      Citations:
                    </span>
                    {m.citations.map((cite, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => onCitationClick?.(cite)}
                        className="inline-flex items-center rounded-md bg-blue-wash px-1.5 py-0.5 text-[10px] font-medium text-blue-ink transition-colors hover:bg-blue/20"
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
          <div className="shrink-0 border-t border-line/60 bg-paper/50 p-2.5">
            <div className="mb-1.5 flex items-center gap-1 text-[11px] font-medium text-muted">
              <Sparkles className="h-3 w-3 text-sunny" />
              <span>Suggested questions:</span>
            </div>
            <div className="flex flex-col gap-1">
              {SUGGESTED_QUESTIONS.map((sq, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => handleSend(sq)}
                  className="rounded-lg border border-line bg-card px-2.5 py-1 text-left text-[11px] text-ink transition-colors hover:border-blue hover:bg-blue-wash/40"
                >
                  {sq}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Input Bar */}
        <div className="shrink-0 border-t border-line bg-card p-3">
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
              className="h-8 w-8 !p-0 rounded-xl shrink-0"
            >
              <Send className="h-3.5 w-3.5" />
            </Button>
          </form>
        </div>

        {/* Resize Handles (Active when not maximized) */}
        {!isMaximized && (
          <>
            {/* Right edge */}
            <div
              onPointerDown={(e) => startResize('e', e)}
              className="absolute top-0 right-0 bottom-4 w-2 cursor-ew-resize transition-colors hover:bg-blue/20 z-20"
              title="Drag to resize width"
            />
            {/* Left edge */}
            <div
              onPointerDown={(e) => startResize('w', e)}
              className="absolute top-0 left-0 bottom-4 w-2 cursor-ew-resize transition-colors hover:bg-blue/20 z-20"
              title="Drag to resize width"
            />
            {/* Bottom edge */}
            <div
              onPointerDown={(e) => startResize('s', e)}
              className="absolute bottom-0 left-4 right-4 h-2 cursor-ns-resize transition-colors hover:bg-blue/20 z-20"
              title="Drag to resize height"
            />
            {/* Bottom-left corner */}
            <div
              onPointerDown={(e) => startResize('sw', e)}
              className="absolute bottom-0 left-0 size-4 cursor-nesw-resize z-30"
              title="Drag to resize"
            />
            {/* Bottom-right corner with tactile grip icon */}
            <div
              onPointerDown={(e) => startResize('se', e)}
              className="group absolute right-0 bottom-0 z-30 flex size-5 cursor-nwse-resize items-center justify-center"
              title="Drag to resize window"
            >
              <svg
                className="size-3 text-muted/40 transition-colors group-hover:text-blue"
                viewBox="0 0 6 6"
                fill="currentColor"
              >
                <circle cx="5" cy="5" r="0.75" />
                <circle cx="3" cy="5" r="0.75" />
                <circle cx="5" cy="3" r="0.75" />
                <circle cx="1" cy="5" r="0.75" />
                <circle cx="3" cy="3" r="0.75" />
                <circle cx="5" cy="1" r="0.75" />
              </svg>
            </div>
          </>
        )}
      </motion.aside>
    </AnimatePresence>
  );
}
