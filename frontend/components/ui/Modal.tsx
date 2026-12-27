'use client';

/**
 * Modal (brief §11, §14).
 *
 * The accessibility contract is the reason this is a shared primitive and not
 * ad-hoc per screen: focus is trapped inside while open, `Esc` closes, and
 * focus returns to whatever opened it on close. A dialog you can tab out of, or
 * that drops focus to the top of the page when it closes, is a dialog that
 * fails the keyboard user it was supposed to serve.
 *
 * Uses the modal-only shadow (`--shadow-float`) — one of exactly two shadows in
 * the system.
 */

import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

import { cn } from '../../lib/utils/cn';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Optional supporting line under the title. */
  description?: string;
  children?: React.ReactNode;
  /** Footer actions — usually a cancel + a confirm button. */
  footer?: React.ReactNode;
  /** Danger modals tint the title coral (delete confirmations). */
  tone?: 'default' | 'danger';
  /** Modal width preset (`md` default for compact dialogs, `lg` for editors/forms). */
  size?: 'md' | 'lg';
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  tone = 'default',
  size = 'md',
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;

    previouslyFocused.current = document.activeElement as HTMLElement | null;

    // Focus the first control, or the panel itself, ONLY when opening — never
    // steal focus on subsequent re-renders (e.g. while typing in a form field).
    if (!panelRef.current?.contains(document.activeElement)) {
      const focusables = panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
      (focusables?.[0] ?? panelRef.current)?.focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;

      // Trap: wrap focus at both ends of the dialog.
      const items = panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (!items?.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;

      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    // Freeze the page behind the dialog.
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
      previouslyFocused.current?.focus();
    };
  }, [open]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-title"
          aria-describedby={description ? 'modal-description' : undefined}
        >
          <motion.div
            className="absolute inset-0 bg-ink/30 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduceMotion ? 0.1 : 0.2 }}
            onClick={onClose}
            aria-hidden="true"
          />
          <motion.div
            ref={panelRef}
            tabIndex={-1}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 8 }}
            animate={reduceMotion ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 6 }}
            transition={{ duration: reduceMotion ? 0.1 : 0.24, ease: [0.34, 1.56, 0.64, 1] }}
            style={{ boxShadow: 'var(--shadow-float)' }}
            className={cn(
              'relative w-full rounded-xl border-[1.5px] border-line bg-card p-6 outline-none',
              size === 'lg' ? 'max-w-2xl' : 'max-w-md',
            )}
          >
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="absolute right-4 top-4 rounded-sm p-1.5 text-muted transition-colors hover:text-ink"
            >
              <X className="size-4" aria-hidden="true" />
            </button>

            <h2
              id="modal-title"
              className={cn(
                'pr-8 font-display text-h2 font-bold',
                tone === 'danger' ? 'text-coral-ink' : 'text-ink',
              )}
            >
              {title}
            </h2>
            {description && (
              <p id="modal-description" className="mt-2 text-body text-muted">
                {description}
              </p>
            )}

            {children && <div className="mt-4">{children}</div>}

            {footer && (
              <div className="mt-6 flex justify-end gap-2">{footer}</div>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
