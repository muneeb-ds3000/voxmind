'use client';

/**
 * App sidebar (brief §4.2).
 *
 * Carries the five stable destinations plus the primary action. The reasoning,
 * since it's a judgment call worth defending: there are only five destinations
 * and they never change, so a sidebar shows all of them at zero interaction
 * cost; Upload is what people came to do, so it gets a permanent home; and the
 * orb gets a place to live that never overlaps the reading column.
 *
 * Responsive: 240px expanded ≥1280, 72px icons-only 1024–1279, and a drawer
 * below 1024 (owned by the shell, which passes `onNavigate` to close it).
 */

import { Clock, FileText, Home, Plus, Settings, Zap } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { Companion } from '@/components/companion/Companion';
import { LogoMark } from '@/components/layout/Logo';
import { cn } from '@/lib/utils/cn';

const DESTINATIONS = [
  { href: '/app', label: 'Home', icon: Home, exact: true },
  { href: '/app/files', label: 'My Documents', icon: FileText, exact: false },
  { href: '/app/history', label: 'History', icon: Clock, exact: false },
  { href: '/app/system', label: 'System & Tier', icon: Zap, exact: false },
  { href: '/app/settings', label: 'Settings', icon: Settings, exact: false },
] as const;

export function Sidebar({
  collapsed = false,
  onNavigate,
}: {
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();

  const isActive = (href: string, exact: boolean) =>
    exact ? pathname === href : pathname.startsWith(href);

  return (
    <nav
      aria-label="Main"
      className={cn(
        'flex h-full flex-col border-r-[1.5px] border-line bg-card',
        collapsed ? 'w-18 px-2 py-5' : 'w-60 px-4 py-5',
      )}
    >
      <Link
        href="/app"
        onClick={onNavigate}
        className={cn(
          'mb-6 flex items-center gap-2 rounded-sm',
          collapsed && 'justify-center',
        )}
      >
        {/* Collapsed rail has no room for the full waveform, so it drops to the
            5-bar variant — the silhouette survives where the detail would not. */}
        <LogoMark
          bars={collapsed ? 'compact' : 'full'}
          className={cn('shrink-0', collapsed ? 'h-5 w-auto' : 'h-6 w-auto')}
        />
        {!collapsed && (
          <span className="font-display text-h3 font-extrabold tracking-tight text-ink">
            VoxMind
          </span>
        )}
      </Link>

      <Link
        href="/app?upload=1"
        onClick={onNavigate}
        title={collapsed ? 'Upload' : undefined}
        className={cn(
          'mb-6 inline-flex items-center justify-center gap-2 rounded-md bg-blue',
          'font-display font-bold text-white transition-all duration-[140ms]',
          'ease-[var(--ease-spring)] hover:bg-blue-ink active:scale-[0.97]',
          collapsed ? 'h-11 w-full' : 'h-11 w-full px-4',
        )}
      >
        <Plus className="size-4" aria-hidden="true" />
        {!collapsed && 'Upload'}
      </Link>

      <ul className="flex flex-1 flex-col gap-1">
        {DESTINATIONS.map(({ href, label, icon: Icon, exact }) => {
          const active = isActive(href, exact);
          return (
            <li key={href}>
              <Link
                href={href}
                onClick={onNavigate}
                title={collapsed ? label : undefined}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-3 rounded-md px-3 py-2.5 text-body font-medium',
                  'transition-colors duration-[140ms]',
                  collapsed && 'justify-center px-0',
                  active
                    ? 'bg-blue-wash text-blue-ink'
                    : 'text-muted hover:bg-paper-alt hover:text-ink',
                )}
              >
                <Icon className="size-4.5 shrink-0" aria-hidden="true" />
                {!collapsed && label}
              </Link>
            </li>
          );
        })}
      </ul>

      {/* Brand presence that never steals content space (§4.2 point 3). */}
      <div
        className={cn(
          'mt-4 flex flex-col items-center gap-2 border-t-[1.5px] border-line pt-4',
        )}
      >
        <Companion mood="idle" size={collapsed ? 'xs' : 'sm'} />
        {/* The tier deliberately does NOT appear here: it already sits in the
            navbar beside the profile menu, and showing it in two corners at once
            read as a duplicate rather than as reinforcement. "On device" stays —
            that is the offline promise, not the tier. */}
        {!collapsed && <p className="text-caption text-muted">✦ On device</p>}
      </div>
    </nav>
  );
}
