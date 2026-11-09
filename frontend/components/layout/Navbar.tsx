'use client';

/**
 * App navbar (brief §4.2).
 *
 * Carries global STATE and context rather than destinations: the page title,
 * the tier chip, and the profile menu. The split from the sidebar is the point
 * — VoxMind's defining characteristic is asynchronous background work, and that
 * live state needs a persistent, always-visible home that isn't a nav list.
 */

import { Menu, ShieldCheck } from 'lucide-react';
import { usePathname } from 'next/navigation';

import { ProfileMenu } from '@/components/layout/ProfileMenu';
import { TierBadge } from '@/components/layout/TierBadge';

const TITLES: { match: (path: string) => boolean; title: string }[] = [
  { match: (p) => p === '/app', title: 'Home' },
  { match: (p) => p.startsWith('/app/files/'), title: 'Document' },
  { match: (p) => p === '/app/files', title: 'My Documents' },
  { match: (p) => p.startsWith('/app/history'), title: 'History' },
  { match: (p) => p.startsWith('/app/system'), title: 'System & Tier' },
  { match: (p) => p.startsWith('/app/settings'), title: 'Settings' },
];

export function Navbar({ onOpenSidebar }: { onOpenSidebar: () => void }) {
  const pathname = usePathname();
  const title = TITLES.find((entry) => entry.match(pathname))?.title ?? 'VoxMind';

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

      <div className="flex items-center gap-3">
        <div
          title="100% Offline: All OCR, LLM inference, and TTS run locally on this machine with 0 outbound network calls."
          className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-mint/40 bg-mint-wash px-3 py-1 text-xs font-semibold text-mint-ink cursor-default select-none shadow-2xs"
        >
          <ShieldCheck className="size-3.5 text-mint" />
          <span>100% Offline Verified</span>
        </div>
        <TierBadge className="hidden sm:inline-flex" />
        <ProfileMenu />
      </div>
    </header>
  );
}
