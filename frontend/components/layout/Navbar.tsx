'use client';

/**
 * App navbar (brief §4.2).
 *
 * Carries global STATE and context rather than destinations: the page title,
 * the tier chip, and the profile menu. The split from the sidebar is the point
 * — VoxMind's defining characteristic is asynchronous background work, and that
 * live state needs a persistent, always-visible home that isn't a nav list.
 */

import Link from 'next/link';
import { Keyboard, Menu, Moon, ShieldCheck, Sun } from 'lucide-react';
import { usePathname } from 'next/navigation';

import { ProfileMenu } from '@/components/layout/ProfileMenu';
import { TierBadge } from '@/components/layout/TierBadge';
import { useSystemTelemetry } from '@/lib/hooks/queries';
import { setPref, usePrefs, type AppTheme } from '@/lib/stores/prefs';
import { cn } from '@/lib/utils/cn';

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
}: {
  onOpenSidebar: () => void;
  onOpenShortcuts?: () => void;
}) {
  const pathname = usePathname() ?? '';
  const title = TITLES.find((entry) => entry.match(pathname))?.title ?? 'VoxMind';
  const prefs = usePrefs();
  const { data: telemetry } = useSystemTelemetry(30_000);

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
        <Link
          href="/app/system"
          title="100% Local Offline AI · Zero Cloud Calls · View Live Telemetry"
          className={cn(
            'hidden md:inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
            telemetry && !telemetry.ollama.reachable && telemetry.tier !== 'C'
              ? 'border-amber-ink/25 bg-amber-wash/50 text-amber-ink'
              : 'border-mint/30 bg-mint-wash/55 text-ink hover:bg-mint-wash',
          )}
        >
          <ShieldCheck className="size-3.5 text-mint shrink-0" aria-hidden="true" />
          <span>100% Local · Zero Cloud</span>
        </Link>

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
