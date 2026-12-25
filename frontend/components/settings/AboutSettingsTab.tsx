'use client';

import { Compass } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Toggle } from '@/components/ui/Toggle';
import { useAuthStore } from '@/lib/stores/auth';
import { useTourStore } from '@/lib/stores/tour';
import type { DesktopUpdateState, VoxMindDesktopBridge } from '@/lib/utils/apiBaseUrl';
import { cn } from '@/lib/utils/cn';

/* -------------------------------------------------------------------- About */
export function AboutSettingsTab() {
  const router = useRouter();
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const [desktopVersion, setDesktopVersion] = useState<string | null>(null);
  const [updateState, setUpdateState] = useState<DesktopUpdateState | null>(null);

  useEffect(() => {
    const bridge = (window as Window & { voxmindDesktop?: VoxMindDesktopBridge }).voxmindDesktop;
    if (!bridge?.isDesktop) return;

    let active = true;
    const updater = bridge.updater;
    if (!updater) {
      Promise.resolve(bridge.version ?? '1.0.0').then((ver) => {
        if (active) setDesktopVersion(ver);
      });
      return () => {
        active = false;
      };
    }

    void updater.getState().then((next) => {
      if (!active) return;
      setDesktopVersion(bridge.version ?? next.currentVersion);
      setUpdateState(next);
    });
    const unsubscribe = updater.onStatus((next) => {
      if (active) setUpdateState(next);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const bridge =
    typeof window !== 'undefined'
      ? (window as Window & { voxmindDesktop?: VoxMindDesktopBridge }).voxmindDesktop
      : undefined;
  const updater = bridge?.updater;

  const badgeLabel =
    updateState?.status === 'checking'
      ? 'Checking…'
      : updateState?.status === 'not-available'
        ? 'Up to date'
        : updateState?.status === 'available'
          ? `v${updateState.availableVersion} available`
          : updateState?.status === 'downloading'
            ? `Downloading ${updateState.percent}%`
            : updateState?.status === 'downloaded'
              ? 'Ready to install'
              : null;

  const isNeutralNotice =
    updateState?.error === 'No published updates found yet.';

  return (
    <div className="max-w-3xl space-y-6">
      <Card className="p-6">
        <h3 className="font-display text-h2 font-bold text-ink">
          VoxMind Desktop Workspace
        </h3>
        <p className="mt-2 text-body text-muted">
          VoxMind turns the documents and images on your computer into structured study
          notes and natural spoken audio. Extraction, OCR, reasoning, and speech
          synthesis all run locally on your machine — nothing you upload leaves your device.
        </p>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p className="text-caption font-semibold text-mint-ink">
            ✦ 100% local-first · Multi-profile desktop architecture
          </p>
          {userId !== null && (
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<Compass className="size-3.5" aria-hidden="true" />}
              onClick={() => {
                router.push('/app');
                window.setTimeout(() => {
                  useTourStore.getState().replay(userId);
                }, 150);
              }}
            >
              Replay workspace tour
            </Button>
          )}
        </div>
      </Card>

      {desktopVersion && (
        <Card className="p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-h3 font-bold text-ink">
                Desktop App &amp; Updates
              </h3>
              <p className="mt-0.5 text-caption text-muted">
                Installed version v{desktopVersion}
                {updateState?.checkedAt
                  ? ` · Last checked ${new Date(updateState.checkedAt).toLocaleString()}`
                  : ''}
              </p>
            </div>
            {badgeLabel && (
              <span className="rounded-full border border-line bg-paper-alt px-3 py-1 text-caption font-semibold text-ink">
                {badgeLabel}
              </span>
            )}
          </div>

          {updateState?.status === 'downloading' && (
            <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-paper-alt">
              <div
                className="h-full rounded-full bg-blue transition-all duration-300"
                style={{ width: `${Math.max(4, updateState.percent)}%` }}
              />
            </div>
          )}

          {updateState?.error && (
            <p
              className={cn(
                'mt-3 rounded-md border px-3 py-2 text-caption',
                isNeutralNotice
                  ? 'border-line bg-paper-alt/70 text-muted'
                  : 'border-coral/30 bg-coral-wash/60 text-coral-ink',
              )}
            >
              {updateState.error}
            </p>
          )}

          {updateState?.releaseNotes && (
            <p className="mt-3 rounded-md border border-line bg-paper-alt/70 px-3 py-2 text-caption text-muted">
              {updateState.releaseNotes}
            </p>
          )}

          {updater?.setAutoCheckEnabled && (
            <div className="mt-4 border-t border-line/70 pt-4">
              <Toggle
                label="Check for updates automatically"
                description="Check for new VoxMind releases on startup. You still decide when to download and install."
                checked={updateState?.autoCheckEnabled ?? true}
                onChange={(next) => {
                  void updater.setAutoCheckEnabled?.(next).then((s) => {
                    if (s) setUpdateState(s);
                  });
                }}
              />
            </div>
          )}

          <div className="mt-4 flex flex-wrap gap-2.5">
            {updater && updateState?.status === 'available' && (
              <Button size="sm" onClick={() => void updater.downloadUpdate()}>
                Download v{updateState.availableVersion}
              </Button>
            )}
            {updater && updateState?.status === 'downloaded' && (
              <Button size="sm" onClick={() => void updater.installUpdate()}>
                Restart &amp; install
              </Button>
            )}
            {updater &&
              updateState?.status !== 'available' &&
              updateState?.status !== 'downloaded' && (
                <Button
                  size="sm"
                  loading={updateState?.status === 'checking' || updateState?.status === 'downloading'}
                  disabled={!updateState?.supported}
                  onClick={() => void updater.checkForUpdates()}
                >
                  Check for updates
                </Button>
              )}
            {bridge?.openDataFolder && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void bridge.openDataFolder?.()}
              >
                Open Data Folder
              </Button>
            )}
            {bridge?.openLogsFolder && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void bridge.openLogsFolder?.()}
              >
                Open Logs
              </Button>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
