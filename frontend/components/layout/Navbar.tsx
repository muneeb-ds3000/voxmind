'use client';

/**
 * App navbar (brief §4.2).
 *
 * Carries global state and context: the page title, theme popover,
 * keyboard shortcuts trigger, hardware tier chip, and profile menu.
 */

import { Check, Keyboard, Menu, Monitor, Moon, Sun } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { NotificationCenter } from '@/components/layout/NotificationCenter';
import { ProfileMenu } from '@/components/layout/ProfileMenu';
import { TierBadge } from '@/components/layout/TierBadge';
import {
  CURATED_THEMES,
  DARK_THEMES,
  resolveThemeName,
  setPref,
  usePrefs,
} from '@/lib/stores/prefs';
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
  const [themeOpen, setThemeOpen] = useState(false);
  const themeWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!themeOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setThemeOpen(false);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!themeWrapRef.current?.contains(e.target as Node)) {
        setThemeOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [themeOpen]);

  const activeThemeMeta =
    CURATED_THEMES.find((t) => t.id === prefs.theme) ?? CURATED_THEMES[0];
  const isDark = DARK_THEMES.has(resolveThemeName(prefs.theme));

  return (
    <header className="sticky top-[var(--desktop-tb-h,0px)] z-20 flex h-14 items-center gap-3 border-b-[1.5px] border-line bg-paper/95 px-4 backdrop-blur sm:px-6">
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

      <div className="flex items-center gap-2 sm:gap-2.5" data-tour="topbar-actions">
        <div className="relative" ref={themeWrapRef}>
          <button
            type="button"
            onClick={() => setThemeOpen((v) => !v)}
            aria-expanded={themeOpen}
            aria-haspopup="dialog"
            aria-label={`Choose appearance theme (current: ${activeThemeMeta.label})`}
            title="Switch appearance theme"
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors',
              themeOpen
                ? 'border-blue bg-blue-wash text-blue-ink'
                : 'border-line bg-card text-muted hover:text-ink',
            )}
          >
            {prefs.theme === 'system' ? (
              <Monitor className="size-3.5 text-blue-ink" aria-hidden="true" />
            ) : isDark ? (
              <Moon className="size-3.5 text-blue" aria-hidden="true" />
            ) : (
              <Sun className="size-3.5 text-sunny" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">{activeThemeMeta.label}</span>
          </button>

          {themeOpen && (
            <div
              role="dialog"
              aria-label="Theme selection"
              className="absolute right-0 top-[calc(100%+8px)] z-40 w-64 rounded-xl border-[1.5px] border-line bg-card p-3 shadow-lg"
            >
              <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-muted">
                Appearance themes
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                {CURATED_THEMES.map((item) => {
                  const selected = prefs.theme === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setPref('theme', item.id);
                        setThemeOpen(false);
                      }}
                      className={cn(
                        'flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors',
                        item.id === 'system' && 'col-span-2',
                        selected
                          ? 'border-blue bg-blue-wash/70 text-ink'
                          : 'border-line bg-paper-alt/60 text-ink hover:border-blue/45',
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className="flex size-5 shrink-0 items-center justify-center rounded-full border border-line/80 shadow-xs"
                        style={{
                          background:
                            item.id === 'system'
                              ? 'linear-gradient(135deg, #FFFDF7 50%, #0F141B 50%)'
                              : item.swatchBg,
                        }}
                      >
                        <span
                          className="size-2 rounded-full"
                          style={{ backgroundColor: item.swatchAccent }}
                        />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-caption font-semibold">
                        {item.label}
                      </span>
                      {selected && (
                        <Check className="size-3 shrink-0 text-blue-ink" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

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
        <NotificationCenter />
        <ProfileMenu />
      </div>
    </header>
  );
}
