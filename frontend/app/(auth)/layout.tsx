'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { LogoMark } from '@/components/layout/Logo';
import { PaperInkBackdrop } from '@/components/visuals/PaperInkBackdrop';
import { useAuthStore } from '@/lib/stores/auth';

const SIGNED_IN_REDIRECT_ROUTES = new Set(['/login', '/signup', '/forgot-password']);

/**
 * Clean Desktop Entry Shell for onboarding slides and sign-in/signup cards.
 *
 * Also handles the client-side auth-route redirect previously in `proxy.ts`
 * so `output: 'export'` static builds keep identical signed-in bounce UX
 * while leaving `/verify-email` and `/reset-password` accessible mid-flow.
 */
export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { ready, isAuthenticated } = useAuthStore();

  useEffect(() => {
    if (!ready || !isAuthenticated) return;
    if (pathname && SIGNED_IN_REDIRECT_ROUTES.has(pathname)) {
      router.replace('/app');
    }
  }, [ready, isAuthenticated, pathname, router]);

  return (
    <div className="relative flex min-h-[calc(100dvh-var(--desktop-tb-h,0px))] flex-col overflow-x-clip">
      <PaperInkBackdrop showFloatingFormats />

      {/* Minimal top window header: brand mark only */}
      <header className="relative mx-auto flex w-full max-w-public items-center px-6 pt-3 sm:px-10 sm:pt-3.5 lg:px-14 [@media(max-height:820px)]:pt-2.5">
        <div className="inline-flex items-center gap-2.5">
          <LogoMark className="h-6 w-auto shrink-0 sm:h-7" />
          <span className="font-display text-h3 font-extrabold tracking-tight text-ink sm:text-h2">
            VoxMind
          </span>
        </div>
      </header>

      <main
        id="main"
        className="relative mx-auto flex w-full max-w-public flex-1 items-center justify-center px-6 py-2.5 sm:px-10 sm:py-3 lg:px-14 [@media(max-height:820px)]:py-2"
      >
        {children}
      </main>
    </div>
  );
}
