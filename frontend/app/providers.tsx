'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Toaster } from 'sonner';

import { ApiError, setUnauthorizedHandler } from '@/lib/api/client';
import { useAuthStore } from '@/lib/stores/auth';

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
  }, [hydrate]);

  useEffect(() => {
    // One place owns "the session ended": clear state, bounce to login, say so.
    setUnauthorizedHandler(() => {
      useAuthStore.setState({ user: null, isAuthenticated: false, ready: true });
      queryClient.clear();
      router.replace('/login?expired=1');
    });
    return () => setUnauthorizedHandler(null);
  }, [queryClient, router]);

  return (
    <QueryClientProvider client={queryClient}>
      {children}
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
  );
}
