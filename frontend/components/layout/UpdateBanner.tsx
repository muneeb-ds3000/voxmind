'use client';

import { Download, RefreshCw, Sparkles, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { useNotificationsStore } from '@/lib/stores/notifications';
import type { DesktopUpdateState, VoxMindDesktopBridge } from '@/lib/utils/apiBaseUrl';
import { cn } from '@/lib/utils/cn';

function getDesktopBridge(): VoxMindDesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { voxmindDesktop?: VoxMindDesktopBridge }).voxmindDesktop;
}

export function UpdateBanner() {
  const [updateState, setUpdateState] = useState<DesktopUpdateState | null>(null);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);

  useEffect(() => {
    const updater = getDesktopBridge()?.updater;
    if (!updater) return;

    const recordUpdateNotice = (next: DesktopUpdateState) => {
      if (!next.supported || !next.availableVersion) return;
      if (next.status !== 'available' && next.status !== 'downloaded') return;
      useNotificationsStore.getState().pushNotification({
        kind: 'system',
        title:
          next.status === 'downloaded'
            ? `VoxMind v${next.availableVersion} ready to install`
            : `VoxMind v${next.availableVersion} available`,
        description:
          next.status === 'downloaded'
            ? 'Restart VoxMind to apply the update cleanly.'
            : 'A new desktop update is ready to download.',
        dedupeKey: `update:${next.status}:${next.availableVersion}`,
      });
    };

    let active = true;
    void updater.getState().then((next) => {
      if (active) {
        setUpdateState(next);
        recordUpdateNotice(next);
      }
    });
    const unsubscribe = updater.onStatus((next) => {
      if (active) {
        setUpdateState(next);
        recordUpdateNotice(next);
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  if (!updateState || !updateState.supported) return null;
  const { status, availableVersion, percent } = updateState;

  if (
    status !== 'available' &&
    status !== 'downloading' &&
    status !== 'downloaded'
  ) {
    return null;
  }

  if (
    status === 'available' &&
    availableVersion &&
    dismissedVersion === availableVersion
  ) {
    return null;
  }

  const updater = getDesktopBridge()?.updater;
  if (!updater) return null;

  const isReady = status === 'downloaded';
  const isDownloading = status === 'downloading';

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'border-b-[1.5px] border-line px-5 py-2.5 sm:px-8 lg:px-10',
        isReady ? 'bg-mint-wash/70' : 'bg-blue-wash/75',
      )}
    >
      <div className="mx-auto flex max-w-app flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={cn(
              'flex size-7 shrink-0 items-center justify-center rounded-full border border-line bg-card',
              isReady ? 'text-mint-ink' : 'text-blue-ink',
            )}
          >
            {isReady ? (
              <RefreshCw className="size-3.5" aria-hidden="true" />
            ) : (
              <Sparkles className="size-3.5" aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0">
            {status === 'available' && (
              <p className="text-body font-medium text-ink">
                VoxMind <span className="font-semibold">v{availableVersion}</span> is available.
              </p>
            )}
            {status === 'downloading' && (
              <div className="space-y-1">
                <p className="text-body font-medium text-ink">
                  Downloading VoxMind v{availableVersion ?? 'update'}… {percent}%
                </p>
                <div className="h-1.5 w-48 overflow-hidden rounded-full bg-card">
                  <div
                    className="h-full rounded-full bg-blue transition-all duration-300"
                    style={{ width: `${Math.max(4, percent)}%` }}
                  />
                </div>
              </div>
            )}
            {status === 'downloaded' && (
              <p className="text-body font-medium text-ink">
                VoxMind <span className="font-semibold">v{availableVersion}</span> is ready to install{' '}
                <span className="text-caption text-muted">
                  (your documents &amp; AI models stay untouched)
                </span>
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {status === 'available' && (
            <>
              <Button
                size="sm"
                leadingIcon={<Download className="size-3.5" aria-hidden="true" />}
                onClick={() => void updater.downloadUpdate()}
              >
                Download update
              </Button>
              <button
                type="button"
                aria-label="Dismiss update notification"
                onClick={() => setDismissedVersion(availableVersion ?? 'latest')}
                className="rounded-sm p-1.5 text-muted hover:bg-card hover:text-ink"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </>
          )}
          {isDownloading && (
            <Button size="sm" variant="secondary" disabled loading>
              Downloading…
            </Button>
          )}
          {isReady && (
            <Button
              size="sm"
              leadingIcon={<RefreshCw className="size-3.5" aria-hidden="true" />}
              onClick={() => void updater.installUpdate()}
            >
              Restart &amp; install
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
