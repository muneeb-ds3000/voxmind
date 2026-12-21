'use client';

/**
 * VoxMind Floating AI Copilot & Document Studio (§12.26).
 *
 * Unifies interactive Grounded Document Q&A (with citations & text search) and
 * live Multi-Turn Document Refinement into a single, moveable, resizable floating
 * AI workspace.
 *
 * Tab 1 (Ask Q&A): Grounded offline Q&A querying the full document context with
 * precise section citations and copyable answers.
 *
 * Tab 2 (Refine & Polish): Multi-turn document refinement engine that updates
 * the active Summary or Plain Explanation live in the reader view, with:
 *  - Categorized contextual power chips (Tables, Key Definitions, Exam Pitfalls, Code Examples)
 *  - Live document synchronization and audio narration status indicator
 *  - Full version history stack with 1-click restore/rollback
 *  - Mode target switching between Summary and Explanation
 */

import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  GripHorizontal,
  History,
  Loader2,
  Maximize2,
  Minimize2,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { toast } from 'sonner';

import { MarkdownView } from '@/components/files/MarkdownView';
import { OfflineMicButton } from '@/components/files/OfflineMicButton';
import { TurnVersionRow } from '@/components/files/VersionHistoryModal';
import { Button } from '@/components/ui/Button';
import { ApiError } from '@/lib/api/client';
import { studyApi } from '@/lib/api/endpoints';
import {
  useClearRefinement,
  useRefine,
  useRefinementThread,
  useRestoreRefinement,
  useTier,
} from '@/lib/hooks/queries';
import { cn } from '@/lib/utils/cn';
import { copyFormattedForWord } from '@/lib/utils/wordClipboard';
import {
  appendDictatedTranscript,
  stripLastDictatedTranscript,
} from '@/lib/utils/micTranscript';
import {
  canExplain,
  isRefinableMode,
  type OutputMode,
  type RefinableMode,
  type RefinementTurn,
} from '@/types/api';

export type CopilotTab = 'chat' | 'refine';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: string[];
}

export interface DocumentChatDrawerProps {
  fileId: number;
  isOpen: boolean;
  onClose: () => void;
  onCitationClick?: (citation: string) => void;
  mode?: OutputMode;
  onModeChange?: (mode: OutputMode) => void;
  busy?: boolean;
  onGenerate?: (mode: OutputMode) => void;
  initialTab?: CopilotTab;
  initialPrompt?: string | null;
  onClearInitialPrompt?: () => void;
}

const SUGGESTED_QUESTIONS = [
  'What are the primary conclusions?',
  'Explain the main concept in simple terms',
  'What methods, algorithms, or formulas are introduced?',
  'What are the key trade-offs and real-world applications?',
];

interface PowerChip {
  id: string;
  label: string;
  icon: string;
  category: 'synthesis' | 'academic' | 'brevity';
  prompt: string;
}

const POWER_CHIPS: PowerChip[] = [
  {
    id: 'table',
    label: 'Add Comparison Table',
    icon: '📊',
    category: 'synthesis',
    prompt:
      'Format the key concepts, differences, and trade-offs into a clean comparison markdown table.',
  },
  {
    id: 'definitions',
    label: 'Extract Key Definitions',
    icon: '🎯',
    category: 'synthesis',
    prompt:
      'Extract and highlight all core definitions, key terminology, and technical formulas with clear explanations.',
  },
  {
    id: 'steps',
    label: 'Procedural Steps',
    icon: '🔢',
    category: 'synthesis',
    prompt:
      'Restructure the core mechanism into sequential numbered steps with clear inputs, operations, and outputs.',
  },
  {
    id: 'pitfalls',
    label: 'Exam Pitfalls & FAQs',
    icon: '⚠️',
    category: 'academic',
    prompt:
      'Add an Exam Pitfalls & FAQs section highlighting common student traps, edge cases, and critical test insights.',
  },
  {
    id: 'example',
    label: 'Practical Code Example',
    icon: '💡',
    category: 'academic',
    prompt:
      'Add concrete real-world code or practical application examples illustrating these concepts step-by-step.',
  },
  {
    id: 'nuances',
    label: 'Deep Dive on Nuances',
    icon: '🧠',
    category: 'academic',
    prompt:
      'Elaborate on edge cases, architectural trade-offs, performance implications, and advanced nuances.',
  },
  {
    id: 'concise',
    label: 'Make More Concise',
    icon: '⚡',
    category: 'brevity',
    prompt:
      'Condense this text to be punchy and direct, removing conversational filler while strictly preserving all facts.',
  },
  {
    id: 'bullets',
    label: 'Scannable Bullets',
    icon: '📋',
    category: 'brevity',
    prompt:
      'Restructure the key takeaways into clean, scannable bullet points with bold leading concepts.',
  },
  {
    id: 'simple',
    label: 'Simpler Language',
    icon: '👶',
    category: 'brevity',
    prompt:
      'Explain this using everyday analogies and plain, simple language that anyone can easily understand.',
  },
];

const MIN_WIDTH = 380;
const MIN_HEIGHT = 460;
const DEFAULT_WIDTH = 480;
const DEFAULT_HEIGHT = 640;
const MAX_INSTRUCTION = 500;

export function DocumentChatDrawer({
  fileId,
  isOpen,
  onClose,
  onCitationClick,
  mode = 'full_text',
  onModeChange,
  busy = false,
  onGenerate,
  initialTab = 'chat',
  initialPrompt = null,
  onClearInitialPrompt,
}: DocumentChatDrawerProps) {
  const { data: tierInfo } = useTier();
  const chatAvailable = tierInfo ? canExplain(tierInfo.tier) : true;
  const [activeTab, setActiveTab] = useState<CopilotTab>(initialTab);

  // Target mode for refinement: defaults to current mode if refinable, else 'summarize'
  const [selectedRefineTarget, setSelectedRefineTarget] =
    useState<RefinableMode>(mode === 'explain' ? 'explain' : 'summarize');

  // --- Q&A Chat State ---
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'init',
      role: 'assistant',
      content:
        'Hello! I am your VoxMind study companion. Ask me anything about this document, its diagrams, or concepts, and I will cite exact sections.',
    },
  ]);
  const [chatInput, setChatInput] = useState('');
  const [isChatLoading, setIsChatLoading] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const nextMsgIdRef = useRef(1);
  const lastDictatedRef = useRef<string | null>(null);

  // --- Refinement State & Hooks ---
  const activeRefineMode = selectedRefineTarget;
  const { data: thread } = useRefinementThread(
    fileId,
    activeRefineMode,
    isOpen,
  );
  const refine = useRefine(fileId, activeRefineMode);
  const restore = useRestoreRefinement(fileId, activeRefineMode);
  const clear = useClearRefinement(fileId, activeRefineMode);

  const [refineInstruction, setRefineInstruction] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const refineInputRef = useRef<HTMLTextAreaElement>(null);

  const turns = thread?.turns ?? [];
  const conversation = turns.filter((t) => t.turn_index > 0);
  const isRefineLocked = busy || refine.isPending || restore.isPending;

  // Window position and dimension state
  const [pos, setPos] = useState<{ x: number; y: number }>({ x: 260, y: 70 });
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

  useEffect(() => {
    if (!isRefinableMode(mode)) return;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) setSelectedRefineTarget(mode);
    });
    return () => {
      cancelled = true;
    };
  }, [mode]);

  useEffect(() => {
    if (!isOpen || initialTab !== 'refine') return;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      setActiveTab('refine');
      if (!isRefinableMode(mode)) {
        onModeChange?.(selectedRefineTarget);
      }
    });
    return () => {
      cancelled = true;
    };
    // Only auto-switch on open transitions; manual tab switches in the reader stay respected.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (!isOpen || !initialPrompt || !initialPrompt.trim()) return;
    let cancelled = false;
    const trimmed = initialPrompt.trim();
    Promise.resolve().then(() => {
      if (cancelled) return;
      setActiveTab('chat');
      setChatInput(trimmed);
      onClearInitialPrompt?.();
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, initialPrompt, onClearInitialPrompt]);

  // Initial positioning
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const rafId = window.requestAnimationFrame(() => {
      const initialWidth = Math.min(DEFAULT_WIDTH, window.innerWidth - 40);
      const initialHeight = Math.min(DEFAULT_HEIGHT, window.innerHeight - 90);
      const initialX =
        window.innerWidth >= 1200
          ? Math.max(20, window.innerWidth - initialWidth - 40)
          : Math.max(16, Math.round((window.innerWidth - initialWidth) / 2));
      const initialY = Math.max(
        60,
        Math.min(90, window.innerHeight - initialHeight - 30),
      );

      setPos({ x: initialX, y: initialY });
      setSize({ width: initialWidth, height: initialHeight });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  // Auto-scroll chat on new messages
  useEffect(() => {
    if (chatScrollRef.current && activeTab === 'chat') {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [messages, isChatLoading, activeTab]);

  // Window drag via header
  const handlePointerDownHeader = (e: React.PointerEvent<HTMLDivElement>) => {
    if (
      (e.target as HTMLElement).closest('button') ||
      (e.target as HTMLElement).closest('input') ||
      (e.target as HTMLElement).closest('textarea')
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
      const topFloor =
        document.documentElement.dataset.desktopTitlebar === '1' ? 38 : 10;
      const nextY = Math.max(
        topFloor,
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

  // --- Q&A Handlers ---
  const chatAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => {
      chatAbortRef.current?.abort();
    };
  }, []);

  const handleChatSend = async (questionText?: string) => {
    const q = (questionText || chatInput).trim();
    if (!q || isChatLoading) return;

    chatAbortRef.current?.abort();
    const controller = new AbortController();
    chatAbortRef.current = controller;

    const userMsg: ChatMessage = {
      id: `msg-${nextMsgIdRef.current++}`,
      role: 'user',
      content: q,
    };

    setMessages((prev) => [...prev, userMsg]);
    setChatInput('');
    lastDictatedRef.current = null;
    setIsChatLoading(true);

    try {
      const history = messages
        .filter((m) => m.id !== 'init')
        .map((m) => ({ role: m.role, content: m.content }));

      // Tier D uses instant (<20ms) LLM-free Extractive Passage Q&A (A8)
      const res = chatAvailable
        ? await studyApi.chat(fileId, q, history, controller.signal)
        : await studyApi.extractiveChat(fileId, q, controller.signal);
      if (controller.signal.aborted) return;

      const assistantMsg: ChatMessage = {
        id: `msg-${nextMsgIdRef.current++}`,
        role: 'assistant',
        content: res.answer,
        citations: res.citations,
      };

      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Sorry, I encountered an issue querying the document. Please try again.';
      setMessages((prev) => [
        ...prev,
        {
          id: `msg-${nextMsgIdRef.current++}`,
          role: 'assistant',
          content: msg,
        },
      ]);
    } finally {
      if (!controller.signal.aborted) {
        setIsChatLoading(false);
      }
    }
  };

  const handleCopy = (id: string, text: string) => {
    void copyFormattedForWord(text);
    setCopiedId(id);
    toast.success('Copied — ready to paste into Word.');
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleResetChat = () => {
    lastDictatedRef.current = null;
    setMessages([
      {
        id: 'init',
        role: 'assistant',
        content:
          'Hello! I am your VoxMind study companion. Ask me anything about this document, its diagrams, or concepts, and I will cite exact sections.',
      },
    ]);
    toast.info('Chat session reset.');
  };

  // --- Refinement Handlers ---
  const handleSelectRefineMode = (target: RefinableMode) => {
    setSelectedRefineTarget(target);
    onModeChange?.(target);
  };

  const handleSubmitRefinement = async (overridePrompt?: string) => {
    const text = (overridePrompt || refineInstruction).trim();
    if (!text || isRefineLocked) return;

    try {
      await refine.mutateAsync(text);
      setRefineInstruction('');
      setShowHistory(true);
      toast.success(
        `Applying changes to ${selectedRefineTarget === 'summarize' ? 'Summary' : 'Explanation'}… Watch it update live!`,
      );
    } catch (err) {
      toast.error(
        err instanceof ApiError
          ? err.message
          : 'That refinement could not be applied.',
      );
    }
  };

  const handleRestoreTurn = async (turn: RefinementTurn) => {
    try {
      await restore.mutateAsync(turn.turn_index);
      toast.success(`Restored Version ${turn.turn_index + 1}.`);
    } catch (err) {
      toast.error(
        err instanceof ApiError
          ? err.message
          : 'Could not restore that version.',
      );
    }
  };

  const handleClearThread = async () => {
    try {
      await clear.mutateAsync();
      setShowHistory(false);
      toast.success('Refinement history cleared. Baseline retained.');
    } catch (err) {
      toast.error(
        err instanceof ApiError ? err.message : 'Could not clear history.',
      );
    }
  };

  const handleApplyChip = (chip: PowerChip) => {
    setRefineInstruction(chip.prompt);
    refineInputRef.current?.focus();
  };

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      <motion.aside
        initial={{ opacity: 0, scale: 0.94 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.94 }}
        transition={{ duration: 0.16 }}
        style={{
          left: isMaximized ? 0 : pos.x,
          top: isMaximized ? 'var(--desktop-tb-h, 0px)' : pos.y,
          width: isMaximized ? '100vw' : size.width,
          height: isMaximized
            ? 'calc(100dvh - var(--desktop-tb-h, 0px))'
            : size.height,
        }}
        className={cn(
          'fixed z-[95] flex flex-col overflow-hidden bg-card shadow-2xl',
          isMaximized
            ? 'rounded-none border-t border-line'
            : 'rounded-2xl border-[1.5px] border-line backdrop-blur-md',
        )}
      >
        {/* Drag Header Bar with Dual-Mode Tabs */}
        <div
          onPointerDown={handlePointerDownHeader}
          onDoubleClick={() => setIsMaximized(!isMaximized)}
          className="flex shrink-0 cursor-grab items-center justify-between border-b border-line bg-paper-alt/90 px-3.5 py-2.5 select-none active:cursor-grabbing"
          title="Drag header to move Copilot window (Double-click to toggle maximize)"
        >
          {/* Left: Grip & Segmented Mode Switcher */}
          <div className="flex items-center gap-2">
            <GripHorizontal className="h-4 w-4 shrink-0 text-muted/50" />

            <div className="flex items-center rounded-xl border border-line bg-card p-0.5 shadow-2xs">
              <button
                type="button"
                onClick={() => setActiveTab('chat')}
                className={cn(
                  'flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition-all',
                  activeTab === 'chat'
                    ? 'bg-blue text-white shadow-xs'
                    : 'text-muted hover:bg-paper-alt hover:text-ink',
                )}
              >
                <Bot className="h-3.5 w-3.5" />
                <span>Ask Q&amp;A</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveTab('refine');
                  if (!isRefinableMode(mode)) {
                    onModeChange?.(selectedRefineTarget);
                  }
                }}
                className={cn(
                  'flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition-all',
                  activeTab === 'refine'
                    ? 'bg-blue text-white shadow-xs'
                    : 'text-muted hover:bg-paper-alt hover:text-ink',
                )}
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>Refine &amp; Polish</span>
                {conversation.length > 0 && (
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.2 text-[9px] font-bold',
                      activeTab === 'refine'
                        ? 'bg-white/25 text-white'
                        : 'bg-blue-wash text-blue-ink',
                    )}
                  >
                    {conversation.length}
                  </span>
                )}
              </button>
            </div>
          </div>

          {/* Right: Window Controls */}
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
              title="Close Copilot window"
              className="rounded-lg p-1 text-muted transition-colors hover:bg-paper hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* -------------------------------------------------------------
            TAB 1: Grounded Q&A Chat Window
           ------------------------------------------------------------- */}
        {activeTab === 'chat' && (
          <div className="flex flex-1 min-h-0 flex-col">
            {/* Message History */}
            <div
              ref={chatScrollRef}
              className="flex-1 min-h-0 space-y-3.5 overflow-y-auto p-4 [scrollbar-width:thin]"
            >
              {messages.map((m) => (
                <div
                  key={m.id}
                  className={`group flex flex-col ${
                    m.role === 'user' ? 'items-end' : 'items-start'
                  }`}
                >
                  <div
                    className={cn(
                      'relative max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed shadow-xs transition-shadow',
                      m.role === 'user'
                        ? 'rounded-br-none bg-blue text-white'
                        : 'rounded-bl-none border border-line bg-paper-alt text-ink hover:shadow-sm',
                    )}
                  >
                    {m.role === 'assistant' ? (
                      <MarkdownView>{m.content}</MarkdownView>
                    ) : (
                      <div className="whitespace-pre-wrap">{m.content}</div>
                    )}

                    {/* Copy button for Assistant replies */}
                    {m.role === 'assistant' && (
                      <button
                        type="button"
                        onClick={() => handleCopy(m.id, m.content)}
                        className="absolute -top-2 right-2 hidden rounded-md border border-line bg-card p-1 text-muted shadow-xs transition-colors hover:text-ink group-hover:flex"
                        title="Copy answer"
                      >
                        {copiedId === m.id ? (
                          <Check className="h-3 w-3 text-leaf" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    )}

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
                            className="inline-flex items-center rounded-md bg-blue-wash px-1.5 py-0.5 text-[10px] font-semibold text-blue-ink transition-colors hover:bg-blue/20"
                            title="Jump to this citation in document"
                          >
                            📌 {cite}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}

              {isChatLoading && (
                <div className="flex items-center gap-2 rounded-xl border border-line/60 bg-paper-alt px-3 py-2 text-xs text-muted shadow-2xs">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-blue" />
                  <span>Searching document context and diagrams…</span>
                </div>
              )}
            </div>

            {/* Quick Suggested Questions (shown on initial state) */}
            {messages.length === 1 && chatAvailable && (
              <div className="shrink-0 border-t border-line/60 bg-paper/60 p-3">
                <div className="mb-1.5 flex items-center gap-1 text-[11px] font-semibold text-muted">
                  <Sparkles className="h-3 w-3 text-sunny" />
                  <span>Suggested Study Questions:</span>
                </div>
                <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                  {SUGGESTED_QUESTIONS.map((sq, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => void handleChatSend(sq)}
                      className="rounded-lg border border-line bg-card px-2.5 py-1.5 text-left text-[11px] font-medium text-ink transition-colors hover:border-blue hover:bg-blue-wash/30"
                    >
                      {sq}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Chat Input Bar */}
            <div className="shrink-0 border-t border-line bg-card p-3">
              {!chatAvailable && (
                <div className="mb-2 flex items-center gap-2 rounded-lg border border-blue/30 bg-blue-wash/60 px-2.5 py-1.5 text-[11px] font-medium text-blue-ink">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    Tier D Instant Extractive Search active — retrieves &amp; cites exact matching passages offline with zero LLM load.
                  </span>
                </div>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleChatSend();
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder={
                    chatAvailable
                      ? 'Ask any question or dictate via mic…'
                      : 'Search exact passages in this document (instant offline)…'
                  }
                  disabled={isChatLoading}
                  className="flex-1 rounded-xl border border-line bg-paper-alt px-3 py-2 text-xs text-ink placeholder:text-muted focus:border-blue focus:outline-none focus:ring-1 focus:ring-blue disabled:opacity-60"
                />
                <OfflineMicButton
                  disabled={isChatLoading}
                  onStartRecording={() => {
                    const prevDictated = lastDictatedRef.current;
                    if (!prevDictated) return;
                    lastDictatedRef.current = null;
                    setChatInput((prev) =>
                      stripLastDictatedTranscript(prev, prevDictated),
                    );
                  }}
                  onTranscript={(transcript) => {
                    const clean = transcript.trim();
                    lastDictatedRef.current = clean || null;
                    setChatInput((prev) => appendDictatedTranscript(prev, clean));
                  }}
                />
                <Button
                  type="submit"
                  disabled={isChatLoading || !chatAvailable || !chatInput.trim()}
                  size="sm"
                  className="h-8 w-8 !p-0 rounded-xl shrink-0"
                  title="Send question"
                >
                  <Send className="h-3.5 w-3.5" />
                </Button>
              </form>

              <div className="mt-2 flex items-center justify-between text-[10px] text-muted">
                <span>100% offline local Q&amp;A &amp; voice STT · Exact citations</span>
                {messages.length > 1 && (
                  <button
                    type="button"
                    onClick={handleResetChat}
                    className="flex items-center gap-1 text-muted transition-colors hover:text-ink"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Clear chat</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* -------------------------------------------------------------
            TAB 2: Document Refinement Studio
           ------------------------------------------------------------- */}
        {activeTab === 'refine' && (
          <div className="flex flex-1 min-h-0 flex-col">
            {/* Target Mode Segmented Pill Bar */}
            <div className="flex shrink-0 items-center justify-between border-b border-line bg-paper/50 px-4 py-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-muted">
                  Refining Layer:
                </span>
                <div className="flex rounded-lg border border-line bg-card p-0.5">
                  <button
                    type="button"
                    onClick={() => handleSelectRefineMode('summarize')}
                    className={cn(
                      'rounded-md px-2.5 py-0.5 text-[11px] font-semibold transition-all',
                      selectedRefineTarget === 'summarize'
                        ? 'bg-blue text-white shadow-2xs'
                        : 'text-muted hover:text-ink',
                    )}
                  >
                    📝 Summary
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectRefineMode('explain')}
                    className={cn(
                      'rounded-md px-2.5 py-0.5 text-[11px] font-semibold transition-all',
                      selectedRefineTarget === 'explain'
                        ? 'bg-blue text-white shadow-2xs'
                        : 'text-muted hover:text-ink',
                    )}
                  >
                    💡 Explanation
                  </button>
                </div>
              </div>

              {/* Version & History Toggle */}
              {thread?.current && conversation.length > 0 && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setShowHistory((v) => !v)}
                    className={cn(
                      'flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-medium transition-colors',
                      showHistory
                        ? 'border-blue bg-blue-wash text-blue-ink'
                        : 'border-line bg-card text-muted hover:text-ink',
                    )}
                  >
                    <History className="h-3 w-3" />
                    <span>History ({conversation.length})</span>
                    {showHistory ? (
                      <ChevronUp className="h-3 w-3" />
                    ) : (
                      <ChevronDown className="h-3 w-3" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleClearThread()}
                    title="Reset history back to original baseline (Current text kept)"
                    className="rounded-lg p-1 text-muted transition-colors hover:bg-paper hover:text-danger"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>

            {/* Refinement Scroll Area */}
            <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4 [scrollbar-width:thin]">
              {/* Tier Limitation Warning */}
              {thread && !thread.available && (
                <div className="rounded-xl border border-line bg-paper-alt p-4">
                  <p className="flex items-start gap-2 text-xs text-muted">
                    <AlertTriangle
                      className="mt-0.5 h-4 w-4 shrink-0 text-sunny-ink"
                      aria-hidden="true"
                    />
                    <span>
                      {thread.reason ??
                        'AI Refinement is unavailable on this hardware tier.'}
                    </span>
                  </p>
                </div>
              )}

              {/* Empty / Not Generated Warning */}
              {thread && thread.available && !thread.current && (
                <div className="rounded-xl border border-dashed border-line bg-paper/40 p-6 text-center">
                  <Sparkles className="mx-auto h-8 w-8 text-blue/40" />
                  <h4 className="mt-2 text-xs font-bold text-ink">
                    No {selectedRefineTarget === 'summarize' ? 'Summary' : 'Plain Explanation'} Generated Yet
                  </h4>
                  <p className="mt-1 text-[11px] text-muted">
                    Generate the base output first, then sculpt and customize it
                    here using multi-turn instructions.
                  </p>
                  <Button
                    size="sm"
                    className="mt-3"
                    loading={busy}
                    onClick={() => {
                      if (onGenerate) {
                        onGenerate(selectedRefineTarget);
                      } else {
                        onModeChange?.(selectedRefineTarget);
                      }
                    }}
                  >
                    ✨ Generate {selectedRefineTarget === 'summarize' ? 'Summary' : 'Explanation'}
                  </Button>
                </div>
              )}

              {/* Version History Stack Accordion */}
              {showHistory && conversation.length > 0 && (
                <div className="rounded-xl border border-line bg-paper/60 p-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-ink flex items-center gap-1.5">
                      <History className="h-3.5 w-3.5 text-blue" />
                      <span>Version Rollback History</span>
                    </h4>
                    <span className="text-[10px] text-muted">
                      {turns.length} total revisions
                    </span>
                  </div>

                  <div className="space-y-2">
                    {/* Reverse order: Latest first */}
                    {[...conversation].reverse().map((turn) => {
                      const prev =
                        turn.turn_index > 0
                          ? turns.find((t) => t.turn_index === turn.turn_index - 1) ?? null
                          : null;
                      return (
                        <TurnVersionRow
                          key={turn.id}
                          turn={turn}
                          previousTurn={prev}
                          isCurrent={
                            turn.turn_index === turns[turns.length - 1]?.turn_index
                          }
                          disabled={isRefineLocked}
                          onRestore={() => void handleRestoreTurn(turn)}
                        />
                      );
                    })}

                    {/* Baseline Turn 0 */}
                    {turns[0] && (
                      <TurnVersionRow
                        turn={turns[0]}
                        previousTurn={null}
                        isCurrent={turns.length === 1}
                        disabled={isRefineLocked}
                        onRestore={() => void handleRestoreTurn(turns[0])}
                      />
                    )}
                  </div>
                </div>
              )}

              {/* Active Workspace when content exists */}
              {thread && thread.available && thread.current && (
                <>
                  {/* Live Document Sync Status Banner */}
                  <div className="flex items-center justify-between rounded-xl border border-line bg-paper-alt px-3 py-2 text-[11px]">
                    <div className="flex items-center gap-1.5 text-ink font-medium">
                      <span className="inline-block size-2 rounded-full bg-leaf animate-pulse" />
                      <span>
                        Active:{' '}
                        <strong>
                          Version {turns.length || 1}
                        </strong>{' '}
                        (Live in Reader)
                      </span>
                    </div>
                    <span className="text-[10px] text-muted">
                      Audio syncs on next listen
                    </span>
                  </div>

                  {/* Contextual Power Refinement Chips */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-ink flex items-center gap-1">
                        <Sparkles className="h-3 w-3 text-sunny" />
                        <span>Instant Study Refinements:</span>
                      </span>
                      <span className="text-[10px] text-muted">
                        Click to compose
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {POWER_CHIPS.map((chip) => (
                        <button
                          key={chip.id}
                          type="button"
                          onClick={() => handleApplyChip(chip)}
                          disabled={isRefineLocked}
                          className="flex items-center gap-2 rounded-xl border border-line bg-card p-2 text-left transition-all hover:border-blue hover:bg-blue-wash/30 hover:shadow-2xs disabled:opacity-60"
                        >
                          <span className="text-sm shrink-0">{chip.icon}</span>
                          <div className="min-w-0 flex-1">
                            <p className="text-[11px] font-semibold text-ink leading-tight">
                              {chip.label}
                            </p>
                            <p className="text-[9px] text-muted truncate mt-0.5">
                              {chip.prompt}
                            </p>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Refinement Instruction Composer Bar */}
            {thread && thread.available && thread.current && (
              <div className="shrink-0 border-t border-line bg-card p-3">
                <div className="space-y-2">
                  <div className="relative">
                    <textarea
                      ref={refineInputRef}
                      rows={2}
                      value={refineInstruction}
                      maxLength={MAX_INSTRUCTION}
                      disabled={isRefineLocked}
                      placeholder={`e.g. Add comparison table for concepts, or simplify section 2...`}
                      onChange={(e) => setRefineInstruction(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleSubmitRefinement();
                        }
                      }}
                      className="w-full resize-none rounded-xl border border-line bg-paper-alt px-3 py-2 text-xs text-ink placeholder:text-muted focus:border-blue focus:outline-none focus:ring-1 focus:ring-blue disabled:opacity-60"
                    />

                    {refineInstruction.trim().length > 0 && (
                      <span className="absolute bottom-2 right-2 text-[9px] text-muted font-mono">
                        {refineInstruction.length}/{MAX_INSTRUCTION}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-between">
                    <p className="text-[10px] text-muted">
                      Press <strong>Enter ↵</strong> to apply · Shifts remain grounded
                    </p>

                    <Button
                      size="sm"
                      onClick={() => void handleSubmitRefinement()}
                      disabled={!refineInstruction.trim() || isRefineLocked}
                      loading={refine.isPending || busy}
                      leadingIcon={<Sparkles className="h-3.5 w-3.5" />}
                    >
                      Apply Changes
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tactile Edge Resizers (Active when not maximized) */}
        {!isMaximized && (
          <>
            <div
              onPointerDown={(e) => startResize('e', e)}
              className="absolute top-0 right-0 bottom-4 w-2 cursor-ew-resize transition-colors hover:bg-blue/20 z-20"
              title="Drag to resize width"
            />
            <div
              onPointerDown={(e) => startResize('w', e)}
              className="absolute top-0 left-0 bottom-4 w-2 cursor-ew-resize transition-colors hover:bg-blue/20 z-20"
              title="Drag to resize width"
            />
            <div
              onPointerDown={(e) => startResize('s', e)}
              className="absolute bottom-0 left-4 right-4 h-2 cursor-ns-resize transition-colors hover:bg-blue/20 z-20"
              title="Drag to resize height"
            />
            <div
              onPointerDown={(e) => startResize('sw', e)}
              className="absolute bottom-0 left-0 size-4 cursor-nesw-resize z-30"
              title="Drag to resize"
            />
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
    </AnimatePresence>,
    document.body,
  );
}
