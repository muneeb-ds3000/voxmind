'use client';

import { useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { AudioDock, useAudioKeyboard } from '@/components/audio/AudioDock';
import { PasteTextModal } from '@/components/files/PasteTextModal';
import { BootSplash } from '@/components/layout/BootSplash';
import { CommandPaletteModal } from '@/components/layout/CommandPaletteModal';
import { DownloadPopup } from '@/components/layout/DownloadPopup';
import { FirstRunModelsModal } from '@/components/layout/FirstRunModelsModal';
import { Navbar } from '@/components/layout/Navbar';
import { ShortcutHelpModal } from '@/components/layout/ShortcutHelpModal';
import { Sidebar } from '@/components/layout/Sidebar';
import { UpdateBanner } from '@/components/layout/UpdateBanner';
import { WorkspaceLockOverlay } from '@/components/layout/WorkspaceLockOverlay';
import { WorkspaceTour } from '@/components/layout/WorkspaceTour';
import { WorkspaceIconBackdrop } from '@/components/visuals/WorkspaceIconBackdrop';
import { authApi } from '@/lib/api/endpoints';
import { mediaTokenStore } from '@/lib/api/mediaToken';
import { useAudioStore } from '@/lib/stores/audio';
import { useAuthStore } from '@/lib/stores/auth';
import { useLockStore } from '@/lib/stores/lock';
import { useNotificationsStore } from '@/lib/stores/notifications';
import { usePrefs } from '@/lib/stores/prefs';
import { setSkippedImagesUser } from '@/lib/stores/skippedImages';
import { hasActiveSyncJobs, hasUnsavedChanges } from '@/lib/stores/unsavedGuard';
import { cn } from '@/lib/utils/cn';
import type { FileDetail, FileStatus } from '@/types/api';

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
  const queryClient = useQueryClient();
  const reduceMotion = useReducedMotion();
  const { user, ready, isAuthenticated } = useAuthStore();
  const locked = useLockStore((s) => s.locked);
  const lockWorkspace = useLockStore((s) => s.lock);
  const hasAudioDock = useAudioStore((s) =>
    Boolean(s.track || s.isLoading || s.error || s.queue.length > 0),
  );
  const { autoLockMinutes, autoSignOutHours } = usePrefs();
  const lastActivityRef = useRef<number>(0);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useAudioKeyboard();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (useLockStore.getState().locked) return;
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        useAudioStore.getState().setPlaying(false);
        setCommandOpen(false);
        setShortcutsOpen(false);
        setDrawerOpen(false);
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
    if (!isAuthenticated) return;
    return mediaTokenStore.startAutoRefresh();
  }, [isAuthenticated]);

  // Scope persistent notification history and skipped-image dismissals strictly
  // to the signed-in user ID so separate local profiles on a shared PC never
  // leak state across accounts.
  useEffect(() => {
    const uid = user?.id ?? null;
    useNotificationsStore.getState().setScopeUser(uid);
    setSkippedImagesUser(uid);
  }, [user?.id]);

  // Sliding session refresh + idle auto sign-out (never kicks mid-job).
  useEffect(() => {
    if (!isAuthenticated) return;
    lastActivityRef.current = Date.now();
    let lastTouchWrite = 0;

    const hasActiveJob = (): boolean => {
      if (useAudioStore.getState().isPlaying) return true;
      if (hasActiveSyncJobs() || hasUnsavedChanges()) return true;
      const busyStatuses = new Set([
        'UPLOADED',
        'EXTRACTING',
        'PENDING_OCR',
        'SUMMARIZING',
        'GENERATING_AUDIO',
      ]);
      const cachedFiles = queryClient.getQueriesData<FileDetail | FileStatus>({
        queryKey: ['files'],
      });
      for (const [, data] of cachedFiles) {
        if (!data || typeof data !== 'object') continue;
        if ('status' in data && busyStatuses.has(String(data.status))) {
          return true;
        }
        if ('progress' in data && data.progress && !data.progress.done) {
          return true;
        }
      }
      return false;
    };

    const recordActivity = () => {
      const now = Date.now();
      if (now - lastTouchWrite >= 5000) {
        lastTouchWrite = now;
        lastActivityRef.current = now;
      }
    };

    const events = ['pointerdown', 'keydown', 'scroll', 'wheel'] as const;
    events.forEach((ev) => window.addEventListener(ev, recordActivity, { passive: true }));

    // Sliding token refresh every 20 minutes when active or running a job.
    const refreshId = window.setInterval(() => {
      const idleMs = Date.now() - lastActivityRef.current;
      if (idleMs <= 30 * 60_000 || hasActiveJob()) {
        void authApi
          .refresh()
          .then((tok) => {
            useAuthStore.getState().refreshToken(tok.access_token);
          })
          .catch(() => undefined);
      }
    }, 20 * 60_000);

    // Optional Auto Sign-Out timer (defers by 60s if any AI/audio job is active).
    let signOutTimer: number | null = null;
    const scheduleAutoSignOut = (delayMs: number) => {
      if (signOutTimer !== null) window.clearTimeout(signOutTimer);
      signOutTimer = window.setTimeout(() => {
        if (hasActiveJob()) {
          scheduleAutoSignOut(60_000);
          return;
        }
        const idleMs = Date.now() - lastActivityRef.current;
        const limitMs = autoSignOutHours * 3_600_000;
        if (idleMs >= limitMs) {
          void useAuthStore
            .getState()
            .signOut({ notifyServer: true })
            .finally(() => {
              queryClient.clear();
              router.replace('/login?expired=1');
            });
        } else {
          scheduleAutoSignOut(Math.max(10_000, limitMs - idleMs));
        }
      }, delayMs);
    };

    if (autoSignOutHours > 0) {
      scheduleAutoSignOut(autoSignOutHours * 3_600_000);
    }

    return () => {
      window.clearInterval(refreshId);
      if (signOutTimer !== null) window.clearTimeout(signOutTimer);
      events.forEach((ev) => window.removeEventListener(ev, recordActivity));
    };
  }, [isAuthenticated, autoSignOutHours, queryClient, router]);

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
    <div className="flex min-h-[calc(100dvh-var(--desktop-tb-h,0px))]">
      {/* ≥1024: docked. 1024–1279 collapses to icons only. */}
      <div className="sticky top-[var(--desktop-tb-h,0px)] hidden h-[calc(100dvh-var(--desktop-tb-h,0px))] shrink-0 lg:block">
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
              className="fixed bottom-0 left-0 top-[var(--desktop-tb-h,0px)] z-50 lg:hidden"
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

        <main
          id="main"
          className={cn(
            'relative flex-1 overflow-x-clip',
            hasAudioDock && 'pb-28',
          )}
        >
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
        <PasteTextModal />
        <ShortcutHelpModal
          open={shortcutsOpen}
          onClose={() => setShortcutsOpen(false)}
        />
        <WorkspaceTour />
        <WorkspaceLockOverlay />
      </div>
    </div>
  );
}
