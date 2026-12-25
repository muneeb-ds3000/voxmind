'use client';

import { useEffect } from 'react';
import { Compass, Keyboard, X } from 'lucide-react';

import { Button } from '@/components/ui/Button';
import { useAuthStore } from '@/lib/stores/auth';
import { useTourStore } from '@/lib/stores/tour';

interface ShortcutHelpModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_GROUPS: Array<{
  title: string;
  items: Array<{ keys: string[]; label: string }>;
}> = [
  {
    title: 'Audio Narration Player',
    items: [
      { keys: ['Space'], label: 'Play / pause current audio' },
      { keys: ['['], label: 'Seek backward 10 seconds' },
      { keys: [']'], label: 'Seek forward 10 seconds' },
    ],
  },
  {
    title: 'Document Studio Workspace',
    items: [
      { keys: ['S'], label: 'Toggle side-by-side Split View (Original vs AI)' },
      { keys: ['C'], label: 'Open or close AI Copilot Q&A drawer' },
      { keys: ['Ctrl', 'Click'], label: 'Select multiple blocks to mute/unmute narration' },
      { keys: ['Shift', 'Click'], label: 'Select a continuous block range to mute' },
      { keys: ['Esc'], label: 'Clear block selection or close open panels' },
    ],
  },
  {
    title: 'Original Source & Global',
    items: [
      { keys: ['Ctrl', 'K'], label: 'Open quick document & command switcher' },
      { keys: ['←', '→'], label: 'Previous / Next page in Flip Reader view' },
      { keys: ['Ctrl', 'Wheel'], label: 'Zoom in / out inside Original Viewer' },
      { keys: ['?'], label: 'Toggle this Keyboard Shortcuts guide' },
    ],
  },
];

export function ShortcutHelpModal({ open, onClose }: ShortcutHelpModalProps) {
  const userId = useAuthStore((s) => s.user?.id ?? null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-modal-title"
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-card shadow-2xl animate-rise"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line bg-paper-alt px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 items-center justify-center rounded-xl bg-blue-wash text-blue-ink">
              <Keyboard className="size-4" aria-hidden="true" />
            </div>
            <div>
              <h2 id="shortcuts-modal-title" className="text-sm font-semibold text-ink">
                Keyboard Shortcuts
              </h2>
              <p className="text-[11px] text-muted">
                Navigate documents, audio, and study tools without leaving the keyboard
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close shortcuts guide"
            className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-ink transition-colors"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="max-h-[75vh] overflow-y-auto p-5 space-y-5">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title} className="space-y-2">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-muted">
                {group.title}
              </h3>
              <div className="divide-y divide-line/60 rounded-xl border border-line bg-paper/60">
                {group.items.map((item) => (
                  <div
                    key={item.label}
                    className="flex items-center justify-between gap-4 px-3.5 py-2.5 text-xs"
                  >
                    <span className="text-ink">{item.label}</span>
                    <div className="flex shrink-0 items-center gap-1">
                      {item.keys.map((k, idx) => (
                        <span key={`${k}-${idx}`} className="inline-flex items-center gap-1">
                          {idx > 0 && <span className="text-muted text-[10px]">+</span>}
                          <kbd className="min-w-[24px] rounded-md border border-line bg-card px-1.5 py-0.5 text-center font-mono text-[11px] font-semibold text-ink shadow-2xs">
                            {k}
                          </kbd>
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>

        {userId !== null && (
          <div className="flex items-center justify-between gap-3 border-t border-line bg-paper-alt/70 px-5 py-3">
            <span className="text-caption text-muted">
              Want a quick refresher on where everything lives?
            </span>
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<Compass className="size-3.5" aria-hidden="true" />}
              onClick={() => {
                onClose();
                useTourStore.getState().replay(userId);
              }}
            >
              Replay workspace tour
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
