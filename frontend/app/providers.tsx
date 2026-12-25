'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'motion/react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Toaster } from 'sonner';

import { ApiError, setUnauthorizedHandler } from '@/lib/api/client';
import { AppContextMenu } from '@/components/layout/AppContextMenu';
import { DesktopTitleBar } from '@/components/layout/DesktopTitleBar';
import { OverlayScrollbar } from '@/components/layout/OverlayScrollbar';
import { useAudioStore } from '@/lib/stores/audio';
import { useAuthStore } from '@/lib/stores/auth';
import { useLockStore } from '@/lib/stores/lock';
import { initPrefs, usePrefs } from '@/lib/stores/prefs';

/**
 * App-wide providers.
 *
 * Deliberately thin: TanStack Query for server state, one effect to wire the
 * global 401 path, and the toaster. The audio dock's provider lives in the app
 * shell instead of here — it must sit above the /app route tree (so playback
 * survives navigation) but must not exist on public or auth pages.
 */
export function Providers({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const hydrate = useAuthStore((s) => s.hydrate);
  const { reduceMotion } = usePrefs();

  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // The backend is on localhost: a failure is almost always "it isn't
            // running", which retrying won't fix and only delays the message.
            retry: (failureCount, error) => {
              if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
                return false;
              }
              return failureCount < 1;
            },
            staleTime: 30_000,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  useEffect(() => {
    void hydrate();
    // Paint reading-size / line-spacing from localStorage before first content.
    initPrefs();
  }, [hydrate]);

  useEffect(() => {
    // One place owns "the session ended": clear state, bounce to login, say so.
    setUnauthorizedHandler(() => {
      useLockStore.getState().unlock();
      useAudioStore.getState().clear();
      useAuthStore.setState({ user: null, isAuthenticated: false, ready: true });
      queryClient.clear();
      router.replace('/login?expired=1');
    });
    return () => setUnauthorizedHandler(null);
  }, [queryClient, router]);

  return (
    // 'user' respects the OS setting; 'always' is the explicit in-app override
    // (§9.6). This drives every motion component; the CSS media rule in
    // globals.css remains the OS-level backstop.
    <MotionConfig reducedMotion={reduceMotion === 'reduced' ? 'always' : 'user'}>
      <QueryClientProvider client={queryClient}>
        <DesktopTitleBar />
        {children}
        <AppContextMenu />
        <OverlayScrollbar />
        <Toaster
        position="bottom-right"
        // Errors persist until dismissed; everything else auto-dismisses (§10.2).
        duration={5000}
        toastOptions={{
          classNames: {
            toast:
              'rounded-lg border-[1.5px] border-line bg-card text-ink shadow-card font-body',
            title: 'font-semibold',
            description: 'text-muted',
          },
        }}
        />
      </QueryClientProvider>
    </MotionConfig>
  );
}
