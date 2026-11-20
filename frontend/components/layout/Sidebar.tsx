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
 *
 * When viewing an active document on `/app/files/[id]`, the sidebar dynamically
 * hosts the Document Outline (Table of Contents) and Quick Study Telemetry
 * widget in the remaining vertical space, enabling instant section jumps.
 */

import {
  BookOpen,
  Clock,
  FileText,
  Home,
  Layers,
  ListTree,
  Settings,
  Zap,
} from 'lucide-react';
import { motion } from 'motion/react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { LogoMark } from '@/components/layout/Logo';
import { SidebarUpload } from '@/components/layout/SidebarUpload';
import { useTier } from '@/lib/hooks/queries';
import { useDocumentOutlineStore } from '@/lib/stores/documentOutline';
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
  const { data: tierInfo } = useTier();
  const {
    items: outlineItems,
    stats: docStats,
    activeHeading,
    scrollToHeading,
    setActiveHeading,
  } = useDocumentOutlineStore();

  const isDocumentPage =
    pathname.startsWith('/app/files/') && pathname !== '/app/files';
  const hasOutline = isDocumentPage && outlineItems.length > 0;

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

      <SidebarUpload collapsed={collapsed} onNavigate={onNavigate} />

      <ul className="flex shrink-0 flex-col gap-1">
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
                  'relative flex items-center gap-3 rounded-md px-3 py-2.5 text-body font-medium',
                  'transition-colors duration-[140ms]',
                  collapsed && 'justify-center px-0',
                  active
                    ? 'font-semibold text-blue-ink'
                    : 'text-muted hover:bg-paper-alt hover:text-ink',
                )}
              >
                {active && (
                  <motion.span
                    layoutId="app-sidebar-pill"
                    className="absolute inset-0 rounded-md border border-blue/20 bg-blue-wash"
                    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                  />
                )}
                <Icon className="relative z-10 size-4.5 shrink-0" aria-hidden="true" />
                {!collapsed && <span className="relative z-10">{label}</span>}
              </Link>
            </li>
          );
        })}
      </ul>

      {/* When active on a document with sections, render the Outline & Telemetry widget */}
      {hasOutline && !collapsed && (
        <div className="mt-4 flex min-h-0 flex-1 flex-col border-t border-line/70 pt-3">
          {/* Quick Study Telemetry */}
          {docStats && (
            <div className="mb-2.5 rounded-lg border border-line bg-paper-alt/80 p-2.5 text-caption">
              <div className="mb-1.5 text-[11px] font-semibold tracking-wider text-muted uppercase">
                <span>Study Telemetry</span>
              </div>
              <div className="grid grid-cols-2 gap-x-2 gap-y-1.5 text-[11px] font-medium text-ink">
                <div
                  className="flex items-center gap-1.5 text-muted"
                  title="Estimated reading time"
                >
                  <BookOpen className="size-3.5 shrink-0 text-blue-ink" />
                  <span className="truncate">~{docStats.readMins}m read</span>
                </div>
                <div
                  className="flex items-center gap-1.5 text-muted"
                  title="Spoken audio narration time"
                >
                  <Clock className="size-3.5 shrink-0 text-mint-ink" />
                  <span className="truncate">~{docStats.listenMins}m listen</span>
                </div>
                <div
                  className="flex items-center gap-1.5 text-muted"
                  title="Word count"
                >
                  <FileText className="size-3.5 shrink-0 text-muted" />
                  <span className="truncate">
                    {docStats.words.toLocaleString()} words
                  </span>
                </div>
                {docStats.pages ? (
                  <div
                    className="flex items-center gap-1.5 text-muted"
                    title="Page count"
                  >
                    <Layers className="size-3.5 shrink-0 text-muted" />
                    <span className="truncate">{docStats.pages} pages</span>
                  </div>
                ) : (
                  <div
                    className="flex items-center gap-1.5 text-muted"
                    title="Outline sections detected"
                  >
                    <ListTree className="size-3.5 shrink-0 text-muted" />
                    <span className="truncate">
                      {docStats.headingsCount} sections
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Document Outline / Table of Contents */}
          <div className="mb-1.5 flex items-center justify-between px-1">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
              <ListTree className="size-3.5 text-blue-ink" />
              <span>Outline</span>
            </div>
            <span className="rounded-full bg-blue-wash px-1.5 py-0.5 text-[10px] font-semibold text-blue-ink">
              {outlineItems.length}
            </span>
          </div>

          {/* Scrollable list of document sections */}
          <div className="flex-1 min-h-0 space-y-0.5 overflow-y-auto pr-1 py-1 [scrollbar-width:thin]">
            {outlineItems.map((item) => {
              const isActive =
                activeHeading &&
                (activeHeading.toLowerCase() === item.title.toLowerCase() ||
                  item.title.toLowerCase().includes(activeHeading.toLowerCase()));
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveHeading(item.title);
                    scrollToHeading?.(item.title);
                    onNavigate?.();
                  }}
                  title={item.title}
                  className={cn(
                    'group flex w-full items-center gap-2 rounded-md py-1.5 pr-2 text-left transition-all duration-150',
                    item.level === 1
                      ? 'pl-2 text-[12px] font-medium'
                      : item.level === 2
                      ? 'pl-3.5 text-[11px] font-normal'
                      : 'pl-5 text-[11px] font-normal text-muted',
                    isActive
                      ? 'border-l-2 border-blue-ink bg-blue-wash font-semibold text-blue-ink shadow-xs'
                      : 'border-l-2 border-transparent text-muted hover:border-line hover:bg-paper-alt hover:text-ink',
                  )}
                >
                  <span
                    className={cn(
                      'size-1.5 shrink-0 rounded-full transition-colors',
                      isActive ? 'bg-blue-ink' : 'bg-line group-hover:bg-muted',
                    )}
                  />
                  <span className="truncate">{item.title}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Collapsed rail outline indicator */}
      {hasOutline && collapsed && (
        <div className="mt-4 flex flex-col items-center border-t border-line/70 pt-3">
          <button
            type="button"
            title={`Document Outline (${outlineItems.length} sections)`}
            onClick={() => {
              if (outlineItems[0]) scrollToHeading?.(outlineItems[0].title);
            }}
            className="relative flex size-10 items-center justify-center rounded-lg border border-line bg-paper-alt text-blue-ink shadow-xs transition-colors hover:border-blue/40 hover:bg-blue-wash"
          >
            <ListTree className="size-5" />
            <span className="absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full bg-blue-ink text-[10px] font-bold text-white shadow-xs">
              {outlineItems.length}
            </span>
          </button>
        </div>
      )}

      {/* Spacer when no outline is present */}
      {!hasOutline && <div className="flex-1" />}

      {/* Bottom-left desktop engine readiness indicator */}
      <div
        className={cn(
          'mt-3 border-t border-line/80 pt-3',
          collapsed && 'flex justify-center',
        )}
      >
        {collapsed ? (
          <span
            title={
              tierInfo?.tier && tierInfo.tier !== 'BELOW_MIN'
                ? `Local Engine Ready · Tier ${tierInfo.tier}`
                : 'Local Engine Ready'
            }
            className="flex size-8 items-center justify-center rounded-full border border-line bg-paper-alt"
          >
            <span className="size-2.5 animate-pulse rounded-full bg-mint" />
          </span>
        ) : (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-paper-alt/80 px-2.5 py-2 text-[11px]">
            <span className="flex items-center gap-2 font-semibold text-ink">
              <span
                aria-hidden="true"
                className="size-2 shrink-0 animate-pulse rounded-full bg-mint"
              />
              <span className="truncate">Local Engine Ready</span>
            </span>
            {tierInfo?.tier && tierInfo.tier !== 'BELOW_MIN' && (
              <span className="shrink-0 rounded-full bg-mint-wash px-1.5 py-0.5 font-mono text-[10px] font-bold text-mint-ink">
                Tier {tierInfo.tier}
              </span>
            )}
          </div>
        )}
      </div>
    </nav>
  );
}
