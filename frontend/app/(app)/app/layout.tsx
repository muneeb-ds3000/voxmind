'use client';

import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import { AudioDock, useAudioKeyboard } from '@/components/audio/AudioDock';
import { BootSplash } from '@/components/layout/BootSplash';
import { CommandPaletteModal } from '@/components/layout/CommandPaletteModal';
import { DownloadPopup } from '@/components/layout/DownloadPopup';
import { FirstRunModelsModal } from '@/components/layout/FirstRunModelsModal';
import { Navbar } from '@/components/layout/Navbar';
import { ShortcutHelpModal } from '@/components/layout/ShortcutHelpModal';
import { Sidebar } from '@/components/layout/Sidebar';
import { UpdateBanner } from '@/components/layout/UpdateBanner';
import { WorkspaceLockOverlay } from '@/components/layout/WorkspaceLockOverlay';
import { WorkspaceIconBackdrop } from '@/components/visuals/WorkspaceIconBackdrop';
import { useAudioStore } from '@/lib/stores/audio';
import { useAuthStore } from '@/lib/stores/auth';
import { useLockStore } from '@/lib/stores/lock';
import { usePrefs } from '@/lib/stores/prefs';

/**
 * App shell: guard + sidebar + navbar + the persistent audio dock (brief §4.2).
 *
 * The proxy already bounced anyone without a token cookie. This handles what a
 * server-side proxy CANNOT know, because each needs an authenticated call:
 * whether the token is genuinely valid, whether the email is verified, and
 * whether a tier has been chosen.
 *
 * As always, this is UX. The backend enforces auth and ownership on every
 * endpoint no matter what this component decides.
 *
 * The dock is rendered HERE, above the route tree, so playback survives
 * navigation — see lib/stores/audio for why that placement is load-bearing.
 */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const reduceMotion = useReducedMotion();
  const { user, ready, isAuthenticated } = useAuthStore();
  const locked = useLockStore((s) => s.locked);
  const lockWorkspace = useLockStore((s) => s.lock);
  const { autoLockMinutes } = usePrefs();
  const [drawerOpen, setDrawerOpen] = useState(false);

  useAudioKeyboard();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        useAudioStore.getState().setPlaying(false);
        lockWorkspace();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lockWorkspace]);

  useEffect(() => {
    if (!isAuthenticated || locked || autoLockMinutes <= 0) return;
    const timeoutMs = autoLockMinutes * 60_000;
    let timerId = window.setTimeout(() => {
      useAudioStore.getState().setPlaying(false);
      lockWorkspace();
    }, timeoutMs);

    const resetTimer = () => {
      window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        useAudioStore.getState().setPlaying(false);
        lockWorkspace();
      }, timeoutMs);
    };

    const events = ['pointerdown', 'keydown', 'scroll', 'wheel'] as const;
    events.forEach((ev) => window.addEventListener(ev, resetTimer, { passive: true }));
    return () => {
      window.clearTimeout(timerId);
      events.forEach((ev) => window.removeEventListener(ev, resetTimer));
    };
  }, [isAuthenticated, locked, autoLockMinutes, lockWorkspace]);

  useEffect(() => {
    if (!ready) return;
    if (!isAuthenticated) {
      // Route signed-out desktop sessions straight to the profile switcher /
      // login studio rather than bouncing through a marketing root.
      router.replace('/login');
      return;
    }
    if (user && !user.is_verified) {
      router.replace(
        `/verify-email?email=${encodeURIComponent(user.email)}&pending=1`,
      );
    }
  }, [ready, isAuthenticated, user, router]);

  // Wait for the session probe before rendering either way: showing the shell
  // and then yanking it away is worse than a beat of boot splash.
  if (!ready || !isAuthenticated) {
    return <BootSplash />;
  }

  // The first-run wizard is full-screen with no chrome (§9.7) — it provides its
  // own layout. Keep the guard above; drop the sidebar/navbar/dock for it.
  if (pathname === '/app/setup') {
    return <>{children}</>;
  }

  return (
    <div className="flex min-h-dvh">
      {/* ≥1024: docked. 1024–1279 collapses to icons only. */}
      <div className="sticky top-0 hidden h-dvh shrink-0 lg:block">
        <Sidebar collapsed={false} />
      </div>

      {/* <1024: drawer from the left with a blurred backdrop. */}
      <AnimatePresence>
        {drawerOpen && (
          <>
            <motion.div
              className="fixed inset-0 z-40 bg-ink/25 backdrop-blur-sm lg:hidden"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduceMotion ? 0.1 : 0.24 }}
              onClick={() => setDrawerOpen(false)}
              aria-hidden="true"
            />
            <motion.div
              className="fixed inset-y-0 left-0 z-50 lg:hidden"
              initial={reduceMotion ? { opacity: 0 } : { x: '-100%' }}
              animate={reduceMotion ? { opacity: 1 } : { x: 0 }}
              exit={reduceMotion ? { opacity: 0 } : { x: '-100%' }}
              transition={{
                duration: reduceMotion ? 0.1 : 0.32,
                ease: [0.22, 1, 0.36, 1],
              }}
            >
              <Sidebar onNavigate={() => setDrawerOpen(false)} />
            </motion.div>
          </>
        )}
      </AnimatePresence>

      <div className="flex min-w-0 flex-1 flex-col">
        <Navbar
          onOpenSidebar={() => setDrawerOpen(true)}
          onOpenShortcuts={() => setShortcutsOpen(true)}
        />

        <UpdateBanner />

        <FirstRunModelsModal />

        <main id="main" className="relative flex-1 overflow-x-clip">
          <WorkspaceIconBackdrop />

          {/* Only the content area animates — the sidebar, navbar, and dock
              must never re-animate on navigation (§10.1).

              Opacity ONLY, deliberately. This used to also slide `y: 8 -> 0`,
              but Framer leaves a residual `transform` on the element afterwards,
              and a transformed ancestor creates a containing block that silently
              breaks `position: sticky` for everything inside it. That cost the
              whole content area the ability to have a sticky element at all —
              too high a price for an 8px slide nobody would miss. Entrance
              motion now belongs on individual elements, which is where it reads
              better anyway. */}
          {/* Enter-only opacity transition keyed by pathname — never wrap App
              Router children in `AnimatePresence mode="wait"`, because Next.js
              swaps the child router before exit completes and descendants with
              `layoutId` pills (Settings tabs, Document mode pills) register
              without an exit animation, deadlocking `PresenceChild` at
              opacity: 0 across all subsequent navigations. */}
          <motion.div
            key={pathname}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{
              duration: reduceMotion ? 0.08 : 0.18,
              ease: [0.22, 1, 0.36, 1],
            }}
            className="relative z-10"
          >
            {children}
          </motion.div>
        </main>

        <AudioDock />
        <DownloadPopup />
        <CommandPaletteModal
          open={commandOpen}
          onClose={() => setCommandOpen(false)}
        />
        <ShortcutHelpModal
          open={shortcutsOpen}
          onClose={() => setShortcutsOpen(false)}
        />
        <WorkspaceLockOverlay />
      </div>
    </div>
  );
}
