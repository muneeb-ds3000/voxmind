'use client';

/**
 * Native-feeling theme-matched right-click context menu replacing Chromium /
 * WebView2's default browser menu ("Save as HTML", "Print", "More tools").
 *
 * Respects specialized custom context menus (e.g. Diagram Studio's
 * `DiagramContextMenu`) by exiting whenever `event.defaultPrevented` is true.
 */

import {
  ArrowLeft,
  ArrowRight,
  Clipboard,
  Compass,
  Copy,
  ExternalLink,
  FileText,
  Keyboard,
  Link2,
  Lock,
  Scissors,
  Search,
  TextSelect,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { useAudioStore } from '@/lib/stores/audio';
import { useAuthStore } from '@/lib/stores/auth';
import { useLockStore } from '@/lib/stores/lock';
import { useTourStore } from '@/lib/stores/tour';
import { requestGuardedNavigate } from '@/lib/stores/unsavedGuard';
import { getDesktopBridge } from '@/lib/utils/apiBaseUrl';
import { cn } from '@/lib/utils/cn';
import { copyFormattedForWord } from '@/lib/utils/wordClipboard';

interface ContextMenuState {
  x: number;
  y: number;
  selectedText: string;
  isEditable: boolean;
  editableEl: HTMLInputElement | HTMLTextAreaElement | HTMLElement | null;
  linkHref: string | null;
  linkIsExternal: boolean;
}

interface MenuEntry {
  id: string;
  label: string;
  shortcut?: string;
  icon: typeof Copy;
  disabled?: boolean;
  danger?: boolean;
  dividerBefore?: boolean;
  onSelect: () => void;
}

function getTitleBarOffset(): number {
  if (typeof window === 'undefined') return 0;
  const raw = window
    .getComputedStyle(document.documentElement)
    .getPropertyValue('--desktop-tb-h')
    .trim();
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function isEditableElement(el: HTMLElement | null): HTMLElement | null {
  if (!el) return null;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    const input = el as HTMLInputElement;
    if (input.readOnly || input.disabled) return null;
    if (tag === 'INPUT' && ['checkbox', 'radio', 'range', 'file', 'button', 'submit'].includes(input.type)) {
      return null;
    }
    return el;
  }
  const editableAncestor = el.closest<HTMLElement>('[contenteditable="true"], [contenteditable=""]');
  return editableAncestor;
}

async function copyPlainText(text: string): Promise<boolean> {
  try {
    const bridge = getDesktopBridge();
    if (bridge?.writeClipboard) {
      return await bridge.writeClipboard({ text });
    }
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  return false;
}

async function pasteIntoEditable(el: HTMLElement): Promise<void> {
  try {
    const text = await navigator.clipboard.readText();
    if (!text) return;
    el.focus();
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? el.value.length;
      const next = el.value.slice(0, start) + text + el.value.slice(end);
      const proto =
        el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) {
        setter.call(el, next);
      } else {
        el.value = next;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      const caret = start + text.length;
      el.setSelectionRange(caret, caret);
    } else {
      document.execCommand('insertText', false, text);
    }
  } catch {
    toast.info('Press Ctrl+V to paste here.');
  }
}

export function AppContextMenu() {
  const router = useRouter();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const locked = useLockStore((s) => s.locked);

  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      // Allow specialized custom context menus (e.g. Diagram Studio) to own their area.
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-custom-context-menu="true"]')) return;

      e.preventDefault();

      // Suppress menu entirely when workspace is locked except inside the unlock password box.
      const editableEl = isEditableElement(target);
      if (useLockStore.getState().locked && !editableEl) {
        setMenu(null);
        return;
      }

      let selectedText = '';
      if (editableEl instanceof HTMLInputElement || editableEl instanceof HTMLTextAreaElement) {
        const s = editableEl.selectionStart ?? 0;
        const end = editableEl.selectionEnd ?? 0;
        if (end > s) selectedText = editableEl.value.slice(s, end);
      } else {
        selectedText = window.getSelection()?.toString() ?? '';
      }

      const anchor = target?.closest<HTMLAnchorElement>('a[href]') ?? null;
      let linkHref: string | null = null;
      let linkIsExternal = false;
      if (anchor && anchor.href) {
        linkHref = anchor.href;
        try {
          const parsed = new URL(anchor.href, window.location.href);
          linkIsExternal = parsed.origin !== window.location.origin;
        } catch {
          linkIsExternal = false;
        }
      }

      setPos({ left: e.clientX, top: e.clientY });
      setMenu({
        x: e.clientX,
        y: e.clientY,
        selectedText,
        isEditable: Boolean(editableEl),
        editableEl,
        linkHref,
        linkIsExternal,
      });
    };

    document.addEventListener('contextmenu', onContextMenu);
    return () => document.removeEventListener('contextmenu', onContextMenu);
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) close();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [menu]);

  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const tb = getTitleBarOffset();
    const pad = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = menu.x;
    let top = menu.y;
    if (left + rect.width > vw - pad) {
      left = Math.max(pad, menu.x - rect.width);
    }
    if (top + rect.height > vh - pad) {
      top = Math.max(tb + pad, menu.y - rect.height);
    }
    left = Math.max(pad, Math.min(vw - rect.width - pad, left));
    top = Math.max(tb + pad, Math.min(vh - rect.height - pad, top));
    setPos({ left: Math.round(left), top: Math.round(top) });
  }, [menu]);

  if (!menu || typeof document === 'undefined') return null;

  const trimmedSelection = menu.selectedText.trim();
  const entries: MenuEntry[] = [];

  if (menu.isEditable && menu.editableEl) {
    const el = menu.editableEl;
    entries.push(
      {
        id: 'cut',
        label: 'Cut',
        shortcut: 'Ctrl+X',
        icon: Scissors,
        disabled: !menu.selectedText,
        onSelect: () => {
          el.focus();
          if (menu.selectedText) {
            void copyPlainText(menu.selectedText);
            document.execCommand('delete');
          }
        },
      },
      {
        id: 'copy',
        label: 'Copy',
        shortcut: 'Ctrl+C',
        icon: Copy,
        disabled: !menu.selectedText,
        onSelect: () => {
          if (menu.selectedText) {
            void copyPlainText(menu.selectedText);
          }
        },
      },
      {
        id: 'paste',
        label: 'Paste',
        shortcut: 'Ctrl+V',
        icon: Clipboard,
        onSelect: () => {
          void pasteIntoEditable(el);
        },
      },
      {
        id: 'select-all',
        label: 'Select all',
        shortcut: 'Ctrl+A',
        icon: TextSelect,
        dividerBefore: true,
        onSelect: () => {
          el.focus();
          if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
            el.select();
          } else {
            document.execCommand('selectAll');
          }
        },
      },
    );
  } else {
    if (trimmedSelection) {
      entries.push(
        {
          id: 'copy-selection',
          label: 'Copy',
          shortcut: 'Ctrl+C',
          icon: Copy,
          onSelect: () => {
            void copyPlainText(menu.selectedText).then((ok) => {
              if (ok) toast.success('Copied to clipboard.');
            });
          },
        },
        {
          id: 'copy-word',
          label: 'Copy formatted for Word',
          icon: FileText,
          onSelect: () => {
            void copyFormattedForWord(trimmedSelection).then((ok) => {
              if (ok) toast.success('Copied formatted text for Word.');
            });
          },
        },
      );
    }

    if (menu.linkHref) {
      const href = menu.linkHref;
      const external = menu.linkIsExternal;
      entries.push(
        {
          id: 'open-link',
          label: external ? 'Open external link' : 'Open link',
          icon: ExternalLink,
          dividerBefore: entries.length > 0,
          onSelect: () => {
            if (external) {
              const bridge = getDesktopBridge();
              if (bridge?.openExternal) {
                void bridge.openExternal(href);
              } else {
                window.open(href, '_blank', 'noopener,noreferrer');
              }
            } else {
              try {
                const parsed = new URL(href, window.location.href);
                requestGuardedNavigate(() => router.push(`${parsed.pathname}${parsed.search}`));
              } catch {
                /* ignore invalid URL */
              }
            }
          },
        },
        {
          id: 'copy-link',
          label: 'Copy link address',
          icon: Link2,
          onSelect: () => {
            void copyPlainText(href).then((ok) => {
              if (ok) toast.success('Link copied.');
            });
          },
        },
      );
    }

    if (isAuthenticated && !locked) {
      entries.push(
        {
          id: 'quick-switcher',
          label: 'Quick switcher',
          shortcut: 'Ctrl+K',
          icon: Search,
          dividerBefore: entries.length > 0,
          onSelect: () => {
            window.dispatchEvent(
              new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }),
            );
          },
        },
        {
          id: 'nav-back',
          label: 'Go back',
          shortcut: 'Alt+←',
          icon: ArrowLeft,
          onSelect: () => {
            requestGuardedNavigate(() => window.history.back());
          },
        },
        {
          id: 'nav-forward',
          label: 'Go forward',
          shortcut: 'Alt+→',
          icon: ArrowRight,
          onSelect: () => {
            requestGuardedNavigate(() => window.history.forward());
          },
        },
        {
          id: 'shortcuts',
          label: 'Keyboard shortcuts',
          shortcut: '?',
          icon: Keyboard,
          dividerBefore: true,
          onSelect: () => {
            window.dispatchEvent(
              new KeyboardEvent('keydown', { key: '?', bubbles: true }),
            );
          },
        },
        ...(userId !== null
          ? [
              {
                id: 'replay-tour',
                label: 'Replay workspace tour',
                icon: Compass,
                onSelect: () => {
                  useTourStore.getState().replay(userId);
                },
              } satisfies MenuEntry,
            ]
          : []),
        {
          id: 'lock-workspace',
          label: 'Lock workspace',
          shortcut: 'Ctrl+Shift+L',
          icon: Lock,
          dividerBefore: true,
          onSelect: () => {
            useAudioStore.getState().setPlaying(false);
            useLockStore.getState().lock();
          },
        },
      );
    }
  }

  if (entries.length === 0) return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label="VoxMind context menu"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      className="fixed z-[125] min-w-[13.5rem] overflow-hidden rounded-xl border-[1.5px] border-line bg-card/98 py-1.5 shadow-2xl backdrop-blur-md"
    >
      {entries.map((entry) => {
        const Icon = entry.icon;
        return (
          <div key={entry.id}>
            {entry.dividerBefore && <div className="my-1 border-t border-line/70" />}
            <button
              type="button"
              role="menuitem"
              disabled={entry.disabled}
              onClick={() => {
                setMenu(null);
                entry.onSelect();
              }}
              className={cn(
                'flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs font-medium transition-colors',
                entry.disabled
                  ? 'cursor-not-allowed text-muted/50'
                  : entry.danger
                    ? 'text-coral-ink hover:bg-coral-wash'
                    : 'text-ink hover:bg-paper-alt',
              )}
            >
              <Icon className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
              <span className="flex-1 truncate">{entry.label}</span>
              {entry.shortcut && (
                <kbd className="ml-3 shrink-0 rounded border border-line/80 bg-paper-alt px-1.5 py-0.5 font-mono text-[10px] text-muted">
                  {entry.shortcut}
                </kbd>
              )}
            </button>
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
