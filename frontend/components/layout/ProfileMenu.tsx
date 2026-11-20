'use client';

/**
 * Profile dropdown (brief §4.3).
 *
 * Keyboard contract, which is the part that's easy to skip and shouldn't be:
 * Esc closes, arrows move through items, and focus returns to the trigger on
 * close. A menu you can open with the keyboard but not leave is worse than no
 * menu at all.
 */

import { useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { LogOut, Settings } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { Avatar } from '@/components/layout/Avatar';
import { useAvatarUrl, useTier } from '@/lib/hooks/queries';
import { useAuthStore } from '@/lib/stores/auth';
import { cn } from '@/lib/utils/cn';

/**
 * Account-scoped only.
 *
 * This used to mirror the sidebar — My Documents, History, Settings, System &
 * Tier — which was pure duplication: the sidebar carries all four permanently
 * at >=1024px, and below that the drawer does. Two menus offering the same
 * destinations also means two places to edit whenever navigation changes. What
 * people expect from a top-right avatar is "things about me", not a second copy
 * of the site map.
 */
const ITEMS = [
  { href: '/app/settings', label: 'Account settings', icon: Settings },
] as const;

export function ProfileMenu() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const signOut = useAuthStore((s) => s.signOut);
  const { data: tier } = useTier();
  const avatarUrl = useAvatarUrl(user?.has_avatar ?? false);
  const reduceMotion = useReducedMotion();

  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

      event.preventDefault();
      const focusable = menuRef.current?.querySelectorAll<HTMLElement>('[data-menu-item]');
      if (!focusable?.length) return;
      const list = Array.from(focusable);
      const current = list.indexOf(document.activeElement as HTMLElement);
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const next = (current + delta + list.length) % list.length;
      list[next].focus();
    };

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target)) {
        setOpen(false);
      }
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open]);

  if (!user) return null;

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Your account"
        className="rounded-full"
      >
        <Avatar name={user.name} userId={user.id} size="md" />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            ref={menuRef}
            role="menu"
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.94, y: -6 }}
            animate={reduceMotion ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: -4 }}
            transition={{
              duration: reduceMotion ? 0.12 : 0.24,
              ease: [0.34, 1.56, 0.64, 1],
            }}
            style={{ transformOrigin: 'top right', boxShadow: 'var(--shadow-float)' }}
            className="absolute right-0 top-[calc(100%+8px)] z-40 w-60 overflow-hidden rounded-lg border-[1.5px] border-line bg-card"
          >
            <div className="flex items-start gap-3 px-4 py-3.5">
              <Avatar name={user.name} userId={user.id} size="lg" src={avatarUrl} />
              <div className="min-w-0">
                <p className="truncate font-display text-h3 font-bold text-ink">
                  {user.name}
                </p>
                <p className="truncate text-caption text-muted">{user.email}</p>
                {tier && (
                  <p className="mt-1 text-caption font-semibold text-blue-ink">
                    ⚡ Tier {tier.tier === 'BELOW_MIN' ? '—' : tier.tier}
                  </p>
                )}
              </div>
            </div>

            <div className="border-t-[1.5px] border-line py-1.5">
              {ITEMS.map(({ href, label, icon: Icon }) => (
                <Link
                  key={href}
                  href={href}
                  role="menuitem"
                  data-menu-item
                  onClick={close}
                  className="flex items-center gap-3 px-4 py-2.5 text-body text-ink transition-colors hover:bg-paper-alt"
                >
                  <Icon className="size-4 text-muted" aria-hidden="true" />
                  {label}
                </Link>
              ))}
            </div>

            {/* Static reassurance, not a link — the thesis, stated calmly. */}
            <p className="border-t-[1.5px] border-line px-4 py-2.5 text-caption text-muted">
              ✦ Your documents stay on this computer
            </p>

            <div className="border-t-[1.5px] border-line py-1.5">
              <button
                type="button"
                role="menuitem"
                data-menu-item
                onClick={async () => {
                  close();
                  await signOut();
                  // Drop the previous user's documents, history and audio from
                  // the cache. The 401 path already does this; an intentional
                  // sign-out has the same requirement and was missing it.
                  queryClient.clear();
                  // Route signed-out desktop sessions straight to the profile
                  // switcher / login studio.
                  router.replace('/login');
                }}
                className={cn(
                  'flex w-full items-center gap-3 px-4 py-2.5 text-body',
                  'text-coral-ink transition-colors hover:bg-coral-wash',
                )}
              >
                <LogOut className="size-4" aria-hidden="true" />
                Switch profile / Sign out
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
