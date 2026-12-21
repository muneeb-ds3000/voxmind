'use client';

import {
  Bell,
  CheckCheck,
  FileDown,
  FileText,
  FolderOpen,
  Headphones,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import {
  type AppNotification,
  type NotificationKind,
  formatRelativeTime,
  useNotificationsStore,
} from '@/lib/stores/notifications';
import { requestGuardedNavigate } from '@/lib/stores/unsavedGuard';
import { getDesktopBridge } from '@/lib/utils/apiBaseUrl';
import { cn } from '@/lib/utils/cn';

type NotificationFilter = 'all' | 'downloads' | 'activity';

function KindBadge({ kind }: { kind: NotificationKind }) {
  if (kind === 'download') {
    return (
      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-mint/40 bg-mint-wash text-mint-ink">
        <FileDown className="size-3.5" aria-hidden="true" />
      </span>
    );
  }
  if (kind === 'audio') {
    return (
      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-blue/35 bg-blue-wash text-blue-ink">
        <Headphones className="size-3.5" aria-hidden="true" />
      </span>
    );
  }
  if (kind === 'system') {
    return (
      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-line bg-paper-alt text-ink">
        <RefreshCw className="size-3.5" aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-blue/35 bg-blue-wash text-blue-ink">
      <Sparkles className="size-3.5" aria-hidden="true" />
    </span>
  );
}

/**
 * Top-right Notification Center mounted beside the profile avatar in Navbar.
 * Keeps persistent download history (with Open file / Open location shortcuts)
 * plus AI, audio, and system updates.
 */
export function NotificationCenter() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<NotificationFilter>('all');
  const rootRef = useRef<HTMLDivElement>(null);

  const items = useNotificationsStore((s) => s.items);
  const markRead = useNotificationsStore((s) => s.markRead);
  const markAllRead = useNotificationsStore((s) => s.markAllRead);
  const removeNotification = useNotificationsStore((s) => s.removeNotification);
  const clearAll = useNotificationsStore((s) => s.clearAll);

  useEffect(() => {
    useNotificationsStore.getState().hydrate();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const unreadCount = useMemo(
    () => items.reduce((count, item) => (item.read ? count : count + 1), 0),
    [items],
  );

  const filteredItems = useMemo(() => {
    if (filter === 'downloads') {
      return items.filter((item) => item.kind === 'download');
    }
    if (filter === 'activity') {
      return items.filter((item) => item.kind !== 'download');
    }
    return items;
  }, [items, filter]);

  const handleOpenFile = async (item: AppNotification) => {
    if (!item.filePath) return;
    markRead(item.id);
    const bridge = getDesktopBridge();
    if (!bridge?.openFile) return;
    const res = await bridge.openFile(item.filePath);
    if (!res.ok) {
      toast.error(res.error || 'Could not open file.');
    }
  };

  const handleShowInFolder = async (item: AppNotification) => {
    if (!item.filePath) return;
    markRead(item.id);
    const bridge = getDesktopBridge();
    if (!bridge?.showInFolder) return;
    const res = await bridge.showInFolder(item.filePath);
    if (!res.ok) {
      toast.error(res.error || 'Could not open folder.');
    }
  };

  const handleNavigate = (item: AppNotification) => {
    markRead(item.id);
    if (item.href) {
      const targetHref = item.href;
      setOpen(false);
      requestGuardedNavigate(() => router.push(targetHref));
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label={
          unreadCount > 0
            ? `Notifications (${unreadCount} unread)`
            : 'Notifications'
        }
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Notifications"
        className={cn(
          'relative flex size-8 items-center justify-center rounded-lg border transition-colors',
          open
            ? 'border-blue bg-blue-wash/70 text-blue-ink'
            : 'border-line bg-card text-muted hover:text-ink',
        )}
      >
        <Bell className="size-3.5" aria-hidden="true" />
        {unreadCount > 0 && (
          <span className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-blue px-1 text-[10px] font-bold leading-none text-white shadow-xs">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notification center"
          className="absolute right-0 top-full z-50 mt-2 w-[340px] max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border-[1.5px] border-line bg-card shadow-xl sm:w-[390px]"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 border-b border-line/70 px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <span className="text-body font-semibold text-ink">Notifications</span>
              {unreadCount > 0 && (
                <span className="rounded-full bg-blue-wash px-2 py-0.5 text-[11px] font-semibold text-blue-ink">
                  {unreadCount} new
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={markAllRead}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-muted transition-colors hover:bg-paper-alt hover:text-ink"
                  title="Mark all notifications as read"
                >
                  <CheckCheck className="size-3" aria-hidden="true" />
                  <span>Mark read</span>
                </button>
              )}
              {items.length > 0 && (
                <button
                  type="button"
                  onClick={clearAll}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-muted transition-colors hover:bg-paper-alt hover:text-ink"
                  title="Clear notification history"
                >
                  <Trash2 className="size-3" aria-hidden="true" />
                  <span>Clear</span>
                </button>
              )}
            </div>
          </div>

          {/* Filter pills */}
          <div className="flex items-center gap-1 border-b border-line/60 bg-paper-alt/40 px-3 py-2">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'downloads', label: 'Downloads' },
                { id: 'activity', label: 'Activity' },
              ] as const
            ).map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors',
                    active
                      ? 'bg-card text-ink shadow-xs border border-line'
                      : 'text-muted hover:text-ink',
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* List */}
          <div className="max-h-[410px] divide-y divide-line/60 overflow-y-auto [scrollbar-width:thin]">
            {filteredItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
                <span className="flex size-10 items-center justify-center rounded-full border border-line bg-paper-alt text-muted">
                  <Bell className="size-4" aria-hidden="true" />
                </span>
                <p className="mt-2.5 text-caption font-semibold text-ink">
                  You&apos;re all caught up
                </p>
                <p className="mt-1 text-[11px] text-muted">
                  {filter === 'downloads'
                    ? 'Downloaded Word docs, podcasts, and PDFs appear here with quick file actions.'
                    : 'Downloads, completed AI tasks, and desktop alerts will show up here.'}
                </p>
              </div>
            ) : (
              filteredItems.map((item) => {
                const canOpenDesktopFile =
                  item.kind === 'download' &&
                  Boolean(item.filePath) &&
                  Boolean(getDesktopBridge()?.openFile);
                const isNavigable = Boolean(item.href);

                return (
                  <div
                    key={item.id}
                    className={cn(
                      'group relative px-3.5 py-3 transition-colors hover:bg-paper-alt/50',
                      !item.read && 'bg-blue-wash/25',
                    )}
                  >
                    <div className="flex items-start gap-2.5">
                      <KindBadge kind={item.kind} />

                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            {isNavigable ? (
                              <button
                                type="button"
                                onClick={() => handleNavigate(item)}
                                className="block w-full truncate text-left text-caption font-semibold text-ink hover:text-blue-ink"
                                title={item.title}
                              >
                                {item.title}
                              </button>
                            ) : (
                              <p
                                className="truncate text-caption font-semibold text-ink"
                                title={item.title}
                              >
                                {item.title}
                              </p>
                            )}
                            {item.description && (
                              <p className="mt-0.5 truncate text-[11px] text-muted">
                                {item.description}
                              </p>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {!item.read && (
                              <span
                                className="size-2 rounded-full bg-blue"
                                title="Unread"
                              />
                            )}
                            <span className="text-[10px] text-muted">
                              {formatRelativeTime(item.createdAt)}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeNotification(item.id)}
                              aria-label="Remove notification"
                              className="rounded p-0.5 text-muted opacity-0 transition-opacity hover:bg-paper-alt hover:text-ink group-hover:opacity-100 focus:opacity-100"
                            >
                              <X className="size-3" aria-hidden="true" />
                            </button>
                          </div>
                        </div>

                        {canOpenDesktopFile && (
                          <div className="mt-2 flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleOpenFile(item)}
                              className="inline-flex items-center gap-1 rounded-md border border-blue/35 bg-blue-wash/60 px-2 py-1 text-[11px] font-semibold text-blue-ink transition-colors hover:bg-blue-wash"
                            >
                              <FileText className="size-3" aria-hidden="true" />
                              <span>Open file</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleShowInFolder(item)}
                              className="inline-flex items-center gap-1 rounded-md border border-line bg-paper-alt px-2 py-1 text-[11px] font-medium text-ink transition-colors hover:border-blue/45 hover:bg-paper"
                            >
                              <FolderOpen className="size-3 text-muted" aria-hidden="true" />
                              <span>Open location</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
