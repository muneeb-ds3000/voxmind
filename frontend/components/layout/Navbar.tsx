'use client';

/**
 * App navbar (brief §4.2).
 *
 * Carries global STATE and context rather than destinations: the page title,
 * the tier chip, and the profile menu. The split from the sidebar is the point
 * — VoxMind's defining characteristic is asynchronous background work, and that
 * live state needs a persistent, always-visible home that isn't a nav list.
 */

import { Keyboard, Menu, Moon, Search, Sun } from 'lucide-react';
import { usePathname } from 'next/navigation';

import { ProfileMenu } from '@/components/layout/ProfileMenu';
import { TierBadge } from '@/components/layout/TierBadge';
import { setPref, usePrefs, type AppTheme } from '@/lib/stores/prefs';

const TITLES: { match: (path: string) => boolean; title: string }[] = [
  { match: (p) => p === '/app', title: 'Home' },
  { match: (p) => p.startsWith('/app/files/'), title: 'Document' },
  { match: (p) => p === '/app/files', title: 'My Documents' },
  { match: (p) => p.startsWith('/app/history'), title: 'History' },
  { match: (p) => p.startsWith('/app/system'), title: 'System & Tier' },
  { match: (p) => p.startsWith('/app/settings'), title: 'Settings' },
];

export function Navbar({
  onOpenSidebar,
  onOpenShortcuts,
  onOpenCommandPalette,
}: {
  onOpenSidebar: () => void;
  onOpenShortcuts?: () => void;
  onOpenCommandPalette?: () => void;
}) {
  const pathname = usePathname() ?? '';
  const title = TITLES.find((entry) => entry.match(pathname))?.title ?? 'VoxMind';
  const prefs = usePrefs();

  const cycleTheme = () => {
    const order: AppTheme[] = ['paper', 'sepia', 'dark'];
    const idx = order.indexOf(prefs.theme);
    const next = order[(idx + 1) % order.length] ?? 'paper';
    setPref('theme', next);
  };

  const themeLabel =
    prefs.theme === 'sepia' ? 'Sepia' : prefs.theme === 'dark' ? 'Night' : 'Paper';

  return (
    <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b-[1.5px] border-line bg-paper/95 px-4 backdrop-blur sm:px-6">
      <button
        type="button"
        onClick={onOpenSidebar}
        aria-label="Open menu"
        className="rounded-md p-2 text-muted transition-colors hover:text-ink lg:hidden"
      >
        <Menu className="size-5" aria-hidden="true" />
      </button>

      <h1 className="flex-1 truncate font-display text-h2 font-bold text-ink">
        {title}
      </h1>

      <div className="flex items-center gap-2 sm:gap-2.5">
        {onOpenCommandPalette && (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title="Quick document switcher (Ctrl+K)"
            aria-label="Search documents"
            className="inline-flex items-center gap-2 rounded-lg border border-line bg-card px-2.5 py-1 text-xs font-medium text-muted transition-colors hover:border-blue/45 hover:text-ink"
          >
            <Search className="size-3.5 text-blue-ink" aria-hidden="true" />
            <span className="hidden md:inline">Search documents…</span>
            <kbd className="hidden rounded border border-line bg-paper-alt px-1.5 py-0.5 font-mono text-[10px] font-semibold text-muted sm:inline">
              Ctrl K
            </kbd>
          </button>
        )}

        <button
          type="button"
          onClick={cycleTheme}
          title={`Theme: ${themeLabel} (Click to switch Paper / Sepia / Night Slate)`}
          aria-label={`Switch theme (current: ${themeLabel})`}
          className="inline-flex items-center gap-1 rounded-lg border border-line bg-card px-2 py-1 text-xs font-medium text-muted hover:text-ink transition-colors"
        >
          {prefs.theme === 'dark' ? (
            <Moon className="size-3.5 text-blue" aria-hidden="true" />
          ) : (
            <Sun className="size-3.5 text-sunny" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">{themeLabel}</span>
        </button>

        {onOpenShortcuts && (
          <button
            type="button"
            onClick={onOpenShortcuts}
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
            className="flex size-8 items-center justify-center rounded-lg border border-line bg-card text-muted hover:text-ink transition-colors"
          >
            <Keyboard className="size-3.5" aria-hidden="true" />
          </button>
        )}

        <TierBadge className="hidden sm:inline-flex" />
        <ProfileMenu />
      </div>
    </header>
  );
}
