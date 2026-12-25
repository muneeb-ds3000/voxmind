'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'motion/react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Check, Copy, Download, KeyRound, Lock } from 'lucide-react';
import { AboutSettingsTab } from '@/components/settings/AboutSettingsTab';
import { AvatarPanel } from '@/components/settings/AvatarPanel';
import { ChangePasswordPanel } from '@/components/settings/ChangePasswordPanel';
import { PerformanceSettingsTab } from '@/components/settings/PerformanceSettingsTab';
import { ReadingSettingsTab } from '@/components/settings/ReadingSettingsTab';
import { Button } from '@/components/ui/Button';
import { Card, Chip } from '@/components/ui/Card';
import { Input, PasswordField } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { useMotionDisabled } from '@/components/ui/Motion';
import { Segmented } from '@/components/ui/Segmented';
import { Skeleton } from '@/components/ui/States';
import { Toggle } from '@/components/ui/Toggle';
import { ApiError } from '@/lib/api/client';
import { authApi, filesApi, systemApi, userApi } from '@/lib/api/endpoints';
import { queryKeys, useFiles } from '@/lib/hooks/queries';
import { useAudioStore } from '@/lib/stores/audio';
import { useAuthStore } from '@/lib/stores/auth';
import { useLockStore } from '@/lib/stores/lock';
import { setPref, usePrefs, type AutoLockMinutes, type AutoSignOutHours } from '@/lib/stores/prefs';
import { getDesktopBridge } from '@/lib/utils/apiBaseUrl';
import { cn } from '@/lib/utils/cn';
import { formatBytes } from '@/lib/utils/format';

type TabId = 'profile' | 'security' | 'reading' | 'performance' | 'data' | 'about';
const TABS: { id: TabId; label: string }[] = [
  { id: 'profile', label: 'Profile' },
  { id: 'security', label: 'Security' },
  { id: 'reading', label: 'Reading & audio' },
  { id: 'performance', label: 'Performance' },
  { id: 'data', label: 'Data' },
  { id: 'about', label: 'About' },
];

function SettingsFallback() {
  return (
    <div className="mx-auto w-full max-w-app px-5 py-5 sm:px-8 sm:py-6 lg:px-10">
      <h2 className="font-display text-h1 font-bold text-ink">Settings</h2>
      <div className="mt-5 h-11 w-96 max-w-full rounded-full border border-line bg-paper-alt p-1" />
      <Skeleton className="mt-6 h-72 max-w-xl" />
    </div>
  );
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<SettingsFallback />}>
      <SettingsInner />
    </Suspense>
  );
}

function SettingsInner() {
  const router = useRouter();
  const params = useSearchParams();
  const motionDisabled = useMotionDisabled();
  const rawTab = params.get('tab');
  const active: TabId = TABS.some((t) => t.id === rawTab)
    ? (rawTab as TabId)
    : 'profile';

  const setTab = (id: TabId) => router.replace(`/app/settings?tab=${id}`);

  return (
    <div className="mx-auto w-full max-w-app px-5 py-5 sm:px-8 sm:py-6 lg:px-10">
      <h2 className="font-display text-h1 font-bold text-ink">Settings</h2>

      {/* URL-synced tabs, so a tab is linkable and survives refresh. */}
      <div
        role="tablist"
        aria-label="Settings sections"
        className="mt-5 flex w-fit flex-wrap gap-1.5 rounded-full border border-line bg-paper-alt p-1"
      >
        {TABS.map((tab) => {
          const isSelected = active === tab.id;
          return (
            <button
              key={tab.id}
              role="tab"
              aria-selected={isSelected}
              onClick={() => setTab(tab.id)}
              className={cn(
                'relative whitespace-nowrap rounded-full px-4 py-2 text-body font-semibold transition-colors',
                isSelected ? 'text-white' : 'text-muted hover:text-ink',
              )}
            >
              {isSelected && (
                <motion.span
                  layoutId="settings-tab-indicator"
                  className="absolute inset-0 rounded-full bg-blue"
                  transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                />
              )}
              <span className="relative z-10">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {(() => {
        const tabPanel = (
          <>
            {active === 'profile' && <ProfileTab />}
            {active === 'security' && <SecurityTab />}
            {active === 'reading' && <ReadingSettingsTab />}
            {active === 'performance' && <PerformanceSettingsTab />}
            {active === 'data' && <DataTab />}
            {active === 'about' && <AboutSettingsTab />}
          </>
        );
        return motionDisabled ? (
          <div className="mt-6">{tabPanel}</div>
        ) : (
          <motion.div
            key={active}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="mt-6"
          >
            {tabPanel}
          </motion.div>
        );
      })()}
    </div>
  );
}

/* ------------------------------------------------------------------ Profile */
function ProfileTab() {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const [name, setName] = useState(user?.name ?? '');
  const [saving, setSaving] = useState(false);

  if (!user) return null;
  const dirty = name.trim() !== user.name && name.trim().length > 0;

  const save = async () => {
    setSaving(true);
    try {
      const updated = await userApi.updateName(name.trim());
      setUser(updated);
      toast.success('Name updated.');
    } catch {
      toast.error('Couldn’t update your name. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="max-w-xl p-6">
      {/* Picture, upload, and remove all live here — the panel owns its own
          fetch/preview state so this tab stays about the profile fields. */}
      <AvatarPanel />

      <div className="mt-6 border-t border-line pt-6">
        <p className="font-display text-h3 font-bold text-ink">{user.name}</p>
        <p className="text-caption text-muted">
          Joined {new Date(user.created_at).toLocaleDateString(undefined, {
            month: 'long',
            year: 'numeric',
          })}
        </p>
      </div>

      <div className="mt-6 space-y-4">
        <Input
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={255}
        />
        <Input
          label="Email"
          value={user.email}
          disabled
          // Read-only in v1 (§7.0 Q14): a verified email is the account's proof
          // of identity, and changing it would need a re-verification flow that
          // isn't in scope.
          hint="Changing your email would need re-verification, which isn’t available yet."
        />
        <Button loading={saving} disabled={!dirty} onClick={save}>
          Save changes
        </Button>
      </div>
    </Card>
  );
}

/* ----------------------------------------------------------------- Security */
function SecurityTab() {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const lockWorkspace = useLockStore((s) => s.lock);
  const prefs = usePrefs();
  const isDesktop = Boolean(getDesktopBridge());
  const authConfig = useQuery({
    queryKey: ['auth', 'config'],
    queryFn: () => authApi.config(),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const otpRequired = authConfig.data ? authConfig.data.otp_enabled : !isDesktop;

  const [keyPassword, setKeyPassword] = useState('');
  const [keyError, setKeyError] = useState<string | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);
  const [generatedKey, setGeneratedKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  const hasRecoveryKey = Boolean(user?.has_recovery_key);

  const handleGenerateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyPassword) {
      setKeyError('Enter your current password to confirm.');
      return;
    }
    setKeyError(null);
    setKeyBusy(true);
    try {
      const res = await userApi.rotateRecoveryKey(keyPassword);
      setGeneratedKey(res.recovery_key);
      setKeyPassword('');
      setCopiedKey(false);
      if (user) {
        setUser({ ...user, has_recovery_key: true });
      }
      toast.success(
        hasRecoveryKey ? 'New local recovery key generated' : 'Local recovery key generated',
      );
    } catch (err) {
      setKeyError(
        err instanceof ApiError
          ? err.message
          : 'Could not generate a recovery key.',
      );
    } finally {
      setKeyBusy(false);
    }
  };

  const handleCopyKey = async () => {
    if (!generatedKey) return;
    try {
      await navigator.clipboard.writeText(generatedKey);
      setCopiedKey(true);
      toast.success('Recovery key copied');
    } catch {
      toast.error('Could not copy automatically — please save it manually.');
    }
  };

  const handleDownloadKey = () => {
    if (!generatedKey) return;
    const text = [
      'VoxMind Local Recovery Key',
      '==========================',
      '',
      `Account: ${user?.email ?? 'Local profile'}`,
      `Recovery Key: ${generatedKey}`,
      '',
      'Keep this file somewhere safe offline.',
      'If you ever forget your password, enter this key on the Reset Password screen.',
      'Generating or using a key replaces the previous one.',
      '',
    ].join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'voxmind-recovery-key.txt';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleLockNow = () => {
    useAudioStore.getState().setPlaying(false);
    lockWorkspace();
  };

  return (
    <div className="grid max-w-5xl grid-cols-1 items-start gap-6 lg:grid-cols-2">
      <div className="space-y-6">
        <Card className="p-6">
          <h3 className="font-display text-h3 font-bold text-ink">Change password</h3>
          <p className="mt-1 text-caption text-muted">
            {otpRequired
              ? 'We’ll confirm it with a code sent to your email.'
              : 'Confirm your current password to set a new password locally on this device.'}
          </p>
          <div className="mt-5">
            <ChangePasswordPanel />
          </div>
        </Card>

        <Card className="bg-paper-alt p-5">
          <p className="text-caption text-muted">
            Locking or signing out protects access on this device without deleting your files.{' '}
            <span className="font-semibold text-ink">Changing your password refreshes your current session locally</span>{' '}
            (or signs out other sessions if email OTP is enabled).
          </p>
        </Card>
      </div>

      <div className="space-y-6">
        <Card className="p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 font-display text-h3 font-bold text-ink">
                <Lock className="size-4 text-blue-ink" aria-hidden="true" />
                Workspace lock &amp; auto-lock
              </h3>
              <p className="mt-1 text-caption text-muted">
                Lock your screen so your local documents stay private until you re-enter your password.
              </p>
            </div>
            <Button type="button" variant="secondary" size="sm" onClick={handleLockNow}>
              <Lock className="size-3.5" aria-hidden="true" />
              Lock now (Ctrl+Shift+L)
            </Button>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-body font-semibold text-ink">Auto-lock after inactivity</p>
              <p className="text-caption text-muted">
                Automatically locks after no mouse or keyboard activity.
              </p>
            </div>
            <Segmented<'0' | '5' | '15' | '30'>
              label="Auto-lock inactivity timeout"
              value={String(prefs.autoLockMinutes) as '0' | '5' | '15' | '30'}
              onChange={(v) => setPref('autoLockMinutes', Number(v) as AutoLockMinutes)}
              options={[
                { value: '0', label: 'Off' },
                { value: '5', label: '5m' },
                { value: '15', label: '15m' },
                { value: '30', label: '30m' },
              ]}
            />
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line/70 pt-4">
            <div>
              <p className="text-body font-semibold text-ink">Auto sign-out</p>
              <p className="text-caption text-muted">
                Signs out after extended inactivity. Never signs out while an AI or audio job is running.
              </p>
            </div>
            <Segmented<'0' | '1' | '8' | '24' | '168'>
              label="Auto sign-out inactivity timeout"
              value={String(prefs.autoSignOutHours) as '0' | '1' | '8' | '24' | '168'}
              onChange={(v) => setPref('autoSignOutHours', Number(v) as AutoSignOutHours)}
              options={[
                { value: '0', label: 'Never' },
                { value: '1', label: '1h' },
                { value: '8', label: '8h' },
                { value: '24', label: '24h' },
                { value: '168', label: '7d' },
              ]}
            />
          </div>
        </Card>

        <Card className="p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 font-display text-h3 font-bold text-ink">
                <KeyRound className="size-4 text-blue-ink" aria-hidden="true" />
                Local recovery key
              </h3>
              <p className="mt-1 text-caption text-muted">
                Lets you reset a forgotten password completely offline without email or internet.
              </p>
            </div>
            <Chip tone={hasRecoveryKey ? 'mint' : 'amber'}>
              {hasRecoveryKey ? 'Active' : 'Not generated'}
            </Chip>
          </div>

          {generatedKey && (
            <div className="mt-4 rounded-md border-[1.5px] border-sunny/50 bg-sunny-wash/40 p-4">
              <p className="text-caption font-semibold text-ink">
                Save this recovery key now — it won&rsquo;t be shown again.
              </p>
              <div className="mt-2 select-all rounded-sm border border-line bg-card px-3 py-2 font-mono text-body font-bold tracking-wider text-ink">
                {generatedKey}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button type="button" variant="secondary" size="sm" onClick={handleCopyKey}>
                  {copiedKey ? (
                    <Check className="size-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="size-3.5" aria-hidden="true" />
                  )}
                  {copiedKey ? 'Copied' : 'Copy key'}
                </Button>
                <Button type="button" variant="secondary" size="sm" onClick={handleDownloadKey}>
                  <Download className="size-3.5" aria-hidden="true" />
                  Download .txt
                </Button>
              </div>
            </div>
          )}

          <form onSubmit={handleGenerateKey} className="mt-4 space-y-3" noValidate>
            <PasswordField
              label="Current password"
              autoComplete="current-password"
              value={keyPassword}
              onChange={(e) => {
                setKeyPassword(e.target.value);
                if (keyError) setKeyError(null);
              }}
              error={keyError}
              placeholder="Confirm password to issue a key"
            />
            <Button type="submit" variant="secondary" loading={keyBusy}>
              <KeyRound className="size-4" aria-hidden="true" />
              {hasRecoveryKey || generatedKey
                ? 'Generate replacement key'
                : 'Generate recovery key'}
            </Button>
            <p className="text-caption text-muted">
              Generating a new key immediately replaces any previous recovery key.
            </p>
          </form>
        </Card>
      </div>
    </div>
  );
}



/* --------------------------------------------------------------------- Data */
function DataTab() {
  const { data: files } = useFiles();
  const queryClient = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [askDownloadLocation, setAskDownloadLocation] = useState(true);
  const [lastDownloadDir, setLastDownloadDir] = useState<string | null>(null);
  const [hasDesktopDownloads, setHasDesktopDownloads] = useState(false);

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge?.getDownloadPrefs) return;
    let active = true;
    void bridge
      .getDownloadPrefs()
      .then((res) => {
        if (!active || !res) return;
        setHasDesktopDownloads(true);
        setAskDownloadLocation(Boolean(res.askDownloadLocation));
        setLastDownloadDir(res.lastDownloadDir ?? null);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const cacheQuery = useQuery({
    queryKey: ['system', 'cache'],
    queryFn: systemApi.cacheStats,
    staleTime: 15_000,
  });

  const count = files?.length ?? 0;
  const totalBytes = (files ?? []).reduce((sum, f) => sum + f.size_bytes, 0);
  const cacheBytes = cacheQuery.data?.total_bytes ?? 0;
  const cacheEntries = cacheQuery.data?.total_entries ?? 0;

  const handleClearCaches = async () => {
    setClearingCache(true);
    try {
      const res = await systemApi.clearCaches();
      await queryClient.invalidateQueries({ queryKey: ['system', 'cache'] });
      toast.success(
        res.freed_bytes > 0
          ? `Cleared ${formatBytes(res.freed_bytes)} of temporary caches.`
          : 'Temporary caches are already empty.',
      );
    } catch {
      toast.error('Could not clear temporary caches. Try again.');
    } finally {
      setClearingCache(false);
    }
  };

  const deleteAll = async () => {
    setDeleting(true);
    try {
      const targetIds = (files ?? []).map((f) => f.id);
      await Promise.allSettled(targetIds.map((id) => filesApi.remove(id)));
      useAudioStore.getState().removeFiles(targetIds);
      await queryClient.invalidateQueries({ queryKey: queryKeys.files });
      await queryClient.invalidateQueries({ queryKey: ['history'] });
      toast.success('All documents deleted.');
      setConfirmOpen(false);
      setTyped('');
    } catch {
      toast.error('Something went wrong. Some documents may remain.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="max-w-xl space-y-6">
      <Card className="p-6">
        <h3 className="font-display text-h3 font-bold text-ink">Storage</h3>
        <div className="mt-4 flex gap-8">
          <div>
            <p className="font-display text-hero font-extrabold text-ink tabular">
              {count}
            </p>
            <p className="text-caption text-muted">documents</p>
          </div>
          <div>
            <p className="font-display text-hero font-extrabold text-ink tabular">
              {formatBytes(totalBytes)}
            </p>
            <p className="text-caption text-muted">uploaded files</p>
          </div>
        </div>
        <p className="mt-4 text-caption text-muted">
          Everything is stored on this computer. There is no cloud copy to export
          — your files are already local.
        </p>
      </Card>

      {hasDesktopDownloads && (
        <Card className="p-6">
          <h3 className="font-display text-h3 font-bold text-ink">Downloads</h3>
          <div className="mt-3">
            <Toggle
              label="Ask where to save each download"
              description="Opens Windows Save As whenever you export Word documents, audio, or diagrams so you can pick the folder. Turn off to save straight to Downloads."
              checked={askDownloadLocation}
              onChange={(next) => {
                setAskDownloadLocation(next);
                const bridge = getDesktopBridge();
                void bridge
                  ?.setAskDownloadLocation?.(next)
                  .then((updated) => {
                    if (updated) {
                      setAskDownloadLocation(Boolean(updated.askDownloadLocation));
                      setLastDownloadDir(updated.lastDownloadDir ?? null);
                    }
                  })
                  .catch(() => undefined);
              }}
            />
          </div>
          {lastDownloadDir && (
            <p className="mt-3 truncate text-caption text-muted" title={lastDownloadDir}>
              Last chosen folder: <span className="font-mono text-ink">{lastDownloadDir}</span>
            </p>
          )}
        </Card>
      )}

      <Card className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="font-display text-h3 font-bold text-ink">
              Temporary caches
            </h3>
            <p className="mt-1 text-caption text-muted">
              Cached audio segments, document extraction snapshots, and voice
              previews speed up repeat actions. Clearing them never deletes your
              documents or notes.
            </p>
          </div>
          <Button
            variant="secondary"
            loading={clearingCache}
            disabled={cacheEntries === 0 && cacheBytes === 0}
            onClick={() => void handleClearCaches()}
          >
            Clear cache
          </Button>
        </div>
        {cacheQuery.data && (
          <div className="mt-4 grid grid-cols-3 gap-3 rounded-xl border border-line bg-paper-alt/60 p-3 text-caption">
            <div>
              <p className="font-semibold text-ink tabular">
                {formatBytes(cacheQuery.data.tts_segments.bytes)}
              </p>
              <p className="text-[11px] text-muted">
                Audio cache ({cacheQuery.data.tts_segments.entries})
              </p>
            </div>
            <div>
              <p className="font-semibold text-ink tabular">
                {formatBytes(cacheQuery.data.extraction.bytes)}
              </p>
              <p className="text-[11px] text-muted">
                Extraction ({cacheQuery.data.extraction.entries})
              </p>
            </div>
            <div>
              <p className="font-semibold text-ink tabular">
                {formatBytes(cacheQuery.data.voice_samples.bytes)}
              </p>
              <p className="text-[11px] text-muted">
                Voice previews ({cacheQuery.data.voice_samples.entries})
              </p>
            </div>
          </div>
        )}
      </Card>

      <Card className="border-coral/30 p-6">
        <h3 className="font-display text-h3 font-bold text-coral-ink">
          Delete all documents
        </h3>
        <p className="mt-1 text-body text-muted">
          Removes every document and all generated audio. This can’t be undone.
        </p>
        <Button
          className="mt-4"
          variant="danger"
          disabled={count === 0}
          onClick={() => setConfirmOpen(true)}
        >
          Delete all my documents
        </Button>
      </Card>

      <Modal
        open={confirmOpen}
        onClose={() => {
          setConfirmOpen(false);
          setTyped('');
        }}
        tone="danger"
        title="Delete everything?"
        description={`This permanently deletes all ${count} documents and their audio.`}
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setConfirmOpen(false);
                setTyped('');
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={deleting}
              disabled={typed !== 'DELETE'}
              onClick={deleteAll}
            >
              Delete everything
            </Button>
          </>
        }
      >
        {/* Typed confirmation — a heavier gate than a single click for an
            irreversible bulk action. */}
        <label className="block text-caption font-semibold text-ink">
          Type <span className="font-mono text-coral-ink">DELETE</span> to confirm
        </label>
        <input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          className="mt-1.5 w-full rounded-md border-[1.5px] border-line bg-card px-3.5 py-2.5 text-body text-ink focus:border-coral"
          autoComplete="off"
        />
      </Modal>
    </div>
  );
}

