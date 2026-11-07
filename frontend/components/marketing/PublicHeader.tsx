'use client';

/**
 * Public site header (brief §4.1).
 *
 * Sticky, 68px, with a bottom hairline that only appears after 24px of scroll.
 * The right side swaps by auth state: Log in / Sign up when logged out, a link
 * straight to the app when logged in — the same corner, resolved by session.
 */

import { LogoMark } from '@/components/layout/Logo';
import { Menu, X } from 'lucide-react';
import { motion } from 'motion/react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
// usePathname/useEffect remain in use below (active-link highlight, scroll shadow).

import { Button } from '@/components/ui/Button';
import { useAuthStore } from '@/lib/stores/auth';
import { cn } from '@/lib/utils/cn';

const NAV = [
  { href: '/', label: 'Home' },
  { href: '/about', label: 'About' },
  { href: '/services', label: 'Services' },
  { href: '/contact', label: 'Contact' },
];

export function PublicHeader() {
  const pathname = usePathname();
  const { isAuthenticated, ready } = useAuthStore();
  const [scrolled, setScrolled] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    // Defer the initial read to the next frame so it's a callback, not a
    // synchronous setState in the effect body (which cascades a render).
    const raf = requestAnimationFrame(onScroll);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  const loggedIn = ready && isAuthenticated;

  return (
    <header
      className={cn(
        'sticky top-0 z-40 h-[68px] bg-paper transition-shadow',
        scrolled && 'border-b-[1.5px] border-line',
      )}
    >
      <div className="mx-auto flex h-full max-w-public items-center justify-between px-6 sm:px-10 lg:px-14">
        <Link href="/" className="flex items-center gap-2 rounded-sm">
          <LogoMark className="h-7 w-auto shrink-0" />
          <span className="font-display text-h2 font-extrabold tracking-tight text-ink">
            VoxMind
          </span>
        </Link>

        <nav aria-label="Primary" className="hidden items-center gap-1 rounded-full border border-line bg-paper-alt/80 p-1 md:flex">
          {NAV.map((item) => {
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'relative rounded-full px-4 py-1.5 text-body font-medium transition-colors',
                  active ? 'text-blue-ink font-semibold' : 'text-muted hover:text-ink',
                )}
              >
                {active && (
                  <motion.span
                    layoutId="public-nav-pill"
                    className="absolute inset-0 rounded-full border border-blue/25 bg-blue-wash"
                    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                  />
                )}
                <span className="relative z-10">{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="hidden items-center gap-2 md:flex">
          {loggedIn ? (
            <Link href="/app">
              <Button size="sm">Open app</Button>
            </Link>
          ) : (
            <>
              <Link href="/login">
                <Button size="sm" variant="ghost">
                  Log in
                </Button>
              </Link>
              <Link href="/signup">
                <Button size="sm">Sign up</Button>
              </Link>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={() => setDrawerOpen((v) => !v)}
          aria-label={drawerOpen ? 'Close menu' : 'Open menu'}
          aria-expanded={drawerOpen}
          className="rounded-md p-2 text-ink md:hidden"
        >
          {drawerOpen ? <X className="size-5" /> : <Menu className="size-5" />}
        </button>
      </div>

      {/* Mobile drawer. Any click inside closes it — a link click navigates, and
          closing here avoids a setState-in-effect keyed on the pathname. */}
      {drawerOpen && (
        <div
          className="border-t-[1.5px] border-line bg-paper px-5 py-4 md:hidden"
          onClick={() => setDrawerOpen(false)}
        >
          <nav aria-label="Primary mobile" className="flex flex-col gap-1">
            {NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="rounded-md px-3 py-2.5 text-body font-medium text-ink hover:bg-blue-wash"
              >
                {item.label}
              </Link>
            ))}
          </nav>
          <div className="mt-3 flex flex-col gap-2">
            {loggedIn ? (
              <Link href="/app">
                <Button fullWidth>Open app</Button>
              </Link>
            ) : (
              <>
                <Link href="/login">
                  <Button variant="secondary" fullWidth>
                    Log in
                  </Button>
                </Link>
                <Link href="/signup">
                  <Button fullWidth>Sign up</Button>
                </Link>
              </>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
