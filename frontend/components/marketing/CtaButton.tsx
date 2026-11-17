'use client';

/**
 * A call-to-action whose destination resolves by auth state (brief §3.3).
 *
 * Every "Try it / Start now / Upload a document" on a public page points to
 * /signup when logged out and /app when logged in — the same button, resolved
 * at click time. Never show an upload control on a public page that then fails;
 * that's a broken promise.
 *
 * It renders identically on the server (logged-out target) and hydrates to the
 * real target once the session is known, so there's no layout shift — only the
 * href changes.
 */

import Link from 'next/link';

import { MagneticWrap } from '@/components/marketing/MagneticWrap';
import { Button, type ButtonProps } from '@/components/ui/Button';
import { useAuthStore } from '@/lib/stores/auth';

export function CtaButton({
  children,
  ...buttonProps
}: { children: React.ReactNode } & Omit<ButtonProps, 'children'>) {
  const { isAuthenticated, ready } = useAuthStore();
  const href = ready && isAuthenticated ? '/app' : '/signup';

  return (
    <MagneticWrap>
      <Link href={href}>
        <Button {...buttonProps}>{children}</Button>
      </Link>
    </MagneticWrap>
  );
}
