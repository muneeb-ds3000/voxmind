'use client';

/**
 * Per-account first-time interactive Workspace Tour overlay.
 *
 * Spotlights key workspace controls (`[data-tour="..."]`) with a smooth
 * viewport-clamped popover card, keyboard navigation (`←` / `→` / `Enter` /
 * `Esc`), and zero conflict with Setup, Lock Screen, or First-Run Models modal.
 */

import { ArrowLeft, ArrowRight, Compass, Sparkles, X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/Button';
import { useAuthStore } from '@/lib/stores/auth';
import { useLockStore } from '@/lib/stores/lock';
import {
  hasCompletedWorkspaceTour,
  useTourStore,
  WORKSPACE_TOUR_STEPS,
} from '@/lib/stores/tour';
import { cn } from '@/lib/utils/cn';

interface RectBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

const SPOTLIGHT_PAD = 6;
const CARD_GAP = 14;
const CARD_MAX_WIDTH = 376;

function resolveTargetRect(
  selector?: string,
  fallbackSelector?: string,
): { el: HTMLElement; rect: RectBox } | null {
  if (typeof document === 'undefined') return null;
  const candidates = [selector, fallbackSelector].filter(Boolean) as string[];
  for (const sel of candidates) {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(sel));
    for (const el of nodes) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        return {
          el,
          rect: { top: r.top, left: r.left, width: r.width, height: r.height },
        };
      }
    }
  }
  return null;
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

export function WorkspaceTour() {
  const pathname = usePathname();
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const locked = useLockStore((s) => s.locked);

  const { open, stepIndex, startIfFirstTime, next, back, goTo, finish, skip } =
    useTourStore();

  const cardRef = useRef<HTMLDivElement>(null);
  const [targetRect, setTargetRect] = useState<RectBox | null>(null);
  const [cardPos, setCardPos] = useState<{ top: number; left: number } | null>(null);

  const userId = user?.id ?? null;

  // Auto-launch once per account on first login after Setup & any blocking modal clear.
  useEffect(() => {
    if (
      !isAuthenticated ||
      userId === null ||
      locked ||
      open ||
      pathname === '/app/setup' ||
      hasCompletedWorkspaceTour(userId)
    ) {
      return;
    }

    let cancelled = false;
    let pollTimer: number | null = null;

    const tryLaunch = () => {
      if (cancelled) return;
      // Wait cleanly if another modal (e.g. FirstRunModelsModal) is currently open.
      const blockingModal = document.querySelector('[role="dialog"][aria-modal="true"]');
      if (blockingModal) {
        pollTimer = window.setTimeout(tryLaunch, 1000);
        return;
      }
      startIfFirstTime(userId);
    };

    const initialTimer = window.setTimeout(tryLaunch, 650);
    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      if (pollTimer !== null) window.clearTimeout(pollTimer);
    };
  }, [isAuthenticated, userId, locked, open, pathname, startIfFirstTime]);

  const step = WORKSPACE_TOUR_STEPS[stepIndex] ?? WORKSPACE_TOUR_STEPS[0];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === WORKSPACE_TOUR_STEPS.length - 1;

  const updateGeometry = useCallback(() => {
    if (!open || typeof window === 'undefined') return;
    const tb = getTitleBarOffset();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cardEl = cardRef.current;
    const cardW = Math.min(CARD_MAX_WIDTH, vw - 24);
    const cardH = cardEl?.offsetHeight || 228;

    const found = resolveTargetRect(step.selector, step.fallbackSelector);
    if (!found || step.placement === 'center') {
      setTargetRect(null);
      setCardPos({
        top: Math.max(tb + 16, Math.round((vh - tb - cardH) / 2 + tb)),
        left: Math.max(12, Math.round((vw - cardW) / 2)),
      });
      return;
    }

    const r = found.rect;
    setTargetRect(r);

    const minTop = tb + 12;
    const maxTop = Math.max(minTop, vh - cardH - 12);
    const minLeft = 12;
    const maxLeft = Math.max(minLeft, vw - cardW - 12);

    const clamp = (top: number, left: number) => ({
      top: Math.max(minTop, Math.min(maxTop, Math.round(top))),
      left: Math.max(minLeft, Math.min(maxLeft, Math.round(left))),
    });

    const preferred = step.placement ?? 'bottom';
    if (preferred === 'right' && r.left + r.width + SPOTLIGHT_PAD + CARD_GAP + cardW <= vw - 12) {
      setCardPos(clamp(r.top - 8, r.left + r.width + SPOTLIGHT_PAD + CARD_GAP));
      return;
    }
    if (preferred === 'left' && r.left - SPOTLIGHT_PAD - CARD_GAP - cardW >= 12) {
      setCardPos(clamp(r.top - 8, r.left - SPOTLIGHT_PAD - CARD_GAP - cardW));
      return;
    }
    if (preferred === 'top' && r.top - SPOTLIGHT_PAD - CARD_GAP - cardH >= minTop) {
      setCardPos(
        clamp(
          r.top - SPOTLIGHT_PAD - CARD_GAP - cardH,
          r.left + r.width / 2 - cardW / 2,
        ),
      );
      return;
    }
    if (r.top + r.height + SPOTLIGHT_PAD + CARD_GAP + cardH <= vh - 12) {
      setCardPos(
        clamp(
          r.top + r.height + SPOTLIGHT_PAD + CARD_GAP,
          r.left + r.width / 2 - cardW / 2,
        ),
      );
      return;
    }
    // Fallback: place above or centered cleanly inside viewport.
    if (r.top - SPOTLIGHT_PAD - CARD_GAP - cardH >= minTop) {
      setCardPos(
        clamp(
          r.top - SPOTLIGHT_PAD - CARD_GAP - cardH,
          r.left + r.width / 2 - cardW / 2,
        ),
      );
    } else {
      setCardPos(clamp((vh - tb - cardH) / 2 + tb, (vw - cardW) / 2));
    }
  }, [open, step]);

  // Scroll spotlight target gently into view when advancing steps.
  useEffect(() => {
    if (!open || !step.selector) return;
    const found = resolveTargetRect(step.selector, step.fallbackSelector);
    if (found) {
      const r = found.rect;
      const tb = getTitleBarOffset();
      if (r.top < tb + 20 || r.top + r.height > window.innerHeight - 20) {
        found.el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }, [open, step.selector, step.fallbackSelector]);

  useLayoutEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(updateGeometry);
    const onChange = () => updateGeometry();
    window.addEventListener('resize', onChange);
    window.addEventListener('scroll', onChange, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', onChange);
      window.removeEventListener('scroll', onChange, true);
    };
  }, [open, stepIndex, updateGeometry]);

  // Keyboard navigation while tour is open
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        skip();
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        e.preventDefault();
        next();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        back();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, next, back, skip]);

  if (!open || locked || typeof document === 'undefined') return null;

  const cardStyle = cardPos
    ? { top: `${cardPos.top}px`, left: `${cardPos.left}px`, width: `min(${CARD_MAX_WIDTH}px, calc(100vw - 24px))` }
    : {
        top: '50%',
        left: '50%',
        transform: 'translate(-50%, -50%)',
        width: `min(${CARD_MAX_WIDTH}px, calc(100vw - 24px))`,
      };

  return createPortal(
    <div
      className="fixed inset-x-0 bottom-0 top-[var(--desktop-tb-h,0px)] z-[115]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="workspace-tour-title"
    >
      {/* Backdrop + Spotlight Cutout */}
      {targetRect ? (
        <>
          <div
            className="fixed inset-x-0 bottom-0 top-[var(--desktop-tb-h,0px)]"
            onClick={skip}
            aria-hidden="true"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none fixed rounded-xl border-2 border-blue transition-all duration-200"
            style={{
              top: `${Math.max(getTitleBarOffset() + 2, targetRect.top - SPOTLIGHT_PAD)}px`,
              left: `${Math.max(2, targetRect.left - SPOTLIGHT_PAD)}px`,
              width: `${targetRect.width + SPOTLIGHT_PAD * 2}px`,
              height: `${targetRect.height + SPOTLIGHT_PAD * 2}px`,
              boxShadow: '0 0 0 9999px rgba(10, 14, 22, 0.58), 0 0 0 4px color-mix(in srgb, var(--blue) 28%, transparent)',
            }}
          />
        </>
      ) : (
        <div
          className="fixed inset-x-0 bottom-0 top-[var(--desktop-tb-h,0px)] bg-ink/55 backdrop-blur-[2px]"
          onClick={skip}
          aria-hidden="true"
        />
      )}

      {/* Floating Tour Popover Card */}
      <div
        ref={cardRef}
        style={cardStyle}
        className="fixed z-10 overflow-hidden rounded-2xl border-[1.5px] border-line bg-card shadow-2xl transition-all duration-200"
      >
        <div className="flex items-center justify-between border-b border-line bg-paper-alt px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-lg bg-blue-wash text-blue-ink">
              {isFirst ? (
                <Sparkles className="size-3.5" aria-hidden="true" />
              ) : (
                <Compass className="size-3.5" aria-hidden="true" />
              )}
            </span>
            <span className="text-[11px] font-bold uppercase tracking-wider text-blue-ink">
              Workspace Tour · {stepIndex + 1} / {WORKSPACE_TOUR_STEPS.length}
            </span>
          </div>
          <button
            type="button"
            onClick={skip}
            aria-label="Skip workspace tour"
            className="rounded-md p-1 text-muted transition-colors hover:bg-paper hover:text-ink"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-4 space-y-2">
          <h2
            id="workspace-tour-title"
            className="font-display text-h3 font-bold text-ink"
          >
            {step.title}
          </h2>
          <p className="text-caption leading-relaxed text-muted">{step.body}</p>
          {step.hint && (
            <p className="rounded-lg border border-blue/20 bg-blue-wash/40 px-2.5 py-1.5 text-[11px] font-medium text-blue-ink">
              {step.hint}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-line/80 bg-paper-alt/60 px-4 py-3">
          {/* Progress dots */}
          <div className="flex items-center gap-1.5" role="tablist" aria-label="Tour steps">
            {WORKSPACE_TOUR_STEPS.map((s, idx) => (
              <button
                key={s.id}
                type="button"
                role="tab"
                onClick={() => goTo(idx)}
                aria-label={`Go to step ${idx + 1}: ${s.title}`}
                aria-selected={idx === stepIndex}
                className={cn(
                  'h-1.5 rounded-full transition-all',
                  idx === stepIndex
                    ? 'w-5 bg-blue'
                    : idx < stepIndex
                      ? 'w-1.5 bg-blue/45 hover:bg-blue/70'
                      : 'w-1.5 bg-line hover:bg-muted',
                )}
              />
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            {isFirst ? (
              <Button size="sm" variant="ghost" onClick={skip}>
                Skip
              </Button>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                onClick={back}
                leadingIcon={<ArrowLeft className="size-3.5" aria-hidden="true" />}
              >
                Back
              </Button>
            )}

            <Button
              size="sm"
              variant="primary"
              onClick={isLast ? finish : next}
              trailingIcon={
                !isLast ? <ArrowRight className="size-3.5" aria-hidden="true" /> : undefined
              }
            >
              {isLast ? 'Get started' : 'Next'}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
