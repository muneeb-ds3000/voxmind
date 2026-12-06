'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'motion/react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { Check, Copy, Download, KeyRound, Lock, Trash2 } from 'lucide-react';
import { AvatarPanel } from '@/components/settings/AvatarPanel';
import { ChangePasswordPanel } from '@/components/settings/ChangePasswordPanel';
import { PronunciationPanel } from '@/components/settings/PronunciationPanel';
import { Button } from '@/components/ui/Button';
import { Card, Chip } from '@/components/ui/Card';
import { Input, PasswordField } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { useMotionDisabled } from '@/components/ui/Motion';
import { Segmented } from '@/components/ui/Segmented';
import { ProgressBar, Skeleton } from '@/components/ui/States';
import { Toggle } from '@/components/ui/Toggle';

import { ApiError } from '@/lib/api/client';
import { authApi, filesApi, systemApi, userApi } from '@/lib/api/endpoints';
import {
  queryKeys,
  useDownloadProgress,
  useFiles,
  useTier,
  useVoices,
} from '@/lib/hooks/queries';
import { useAudioStore } from '@/lib/stores/audio';
import { useAuthStore } from '@/lib/stores/auth';
import { useLockStore } from '@/lib/stores/lock';
import {
  CURATED_THEMES,
  setPref,
  usePrefs,
  type AutoLockMinutes,
  type AutoSignOutHours,
} from '@/lib/stores/prefs';
import { getDesktopBridge } from '@/lib/utils/apiBaseUrl';
import type {
  CudaDownloadState,
  DesktopUpdateState,
  OllamaAccelState,
  VoxMindDesktopBridge,
} from '@/lib/utils/apiBaseUrl';
import { cn } from '@/lib/utils/cn';
import {
  formatEta,
  formatTransferSize,
  formatTransferSpeed,
} from '@/lib/utils/downloadProgress';
import { formatBytes } from '@/lib/utils/format';

type TabId = 'profile' | 'security' | 'reading' | 'data' | 'about';
const TABS: { id: TabId; label: string }[] = [
  { id: 'profile', label: 'Profile' },
  { id: 'security', label: 'Security' },
  { id: 'reading', label: 'Reading & audio' },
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
            {active === 'reading' && <ReadingTab />}
            {active === 'data' && <DataTab />}
            {active === 'about' && <AboutTab />}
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

/* ------------------------------------------------------------- Reading/audio */
function ReadingTab() {
  const prefs = usePrefs();

  return (
    <div className="grid max-w-5xl grid-cols-1 items-start gap-6 lg:grid-cols-2">
      <Card className="space-y-6 p-6">
        <div>
          <p className="text-body font-medium text-ink">Color theme</p>
          <p className="mt-0.5 text-caption text-muted">
            Choose from six curated light and dark palettes, or follow Windows.
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {CURATED_THEMES.map((item) => {
              const selected = prefs.theme === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setPref('theme', item.id)}
                  className={cn(
                    'flex items-center gap-2.5 rounded-lg border-[1.5px] px-3 py-2 text-left transition-colors',
                    item.id === 'system' && 'col-span-2 sm:col-span-3',
                    selected
                      ? 'border-blue bg-blue-wash/70 text-ink'
                      : 'border-line bg-paper-alt/60 text-ink hover:border-blue/45',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="flex size-6 shrink-0 items-center justify-center rounded-full border border-line/80 shadow-xs"
                    style={{
                      background:
                        item.id === 'system'
                          ? 'linear-gradient(135deg, #FFFDF7 50%, #0F141B 50%)'
                          : item.swatchBg,
                    }}
                  >
                    <span
                      className="size-2.5 rounded-full"
                      style={{ backgroundColor: item.swatchAccent }}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-caption font-semibold text-ink">
                      {item.label}
                    </span>
                    <span className="block truncate text-[11px] text-muted">
                      {item.description}
                    </span>
                  </span>
                  {selected && (
                    <Check className="size-3.5 shrink-0 text-blue-ink" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <Row label="Reading text size" hint="Applies to the document text only, not the interface.">
          <Segmented
            label="Reading text size"
            value={prefs.readingSize}
            onChange={(v) => setPref('readingSize', v)}
            options={[
              { value: 'S', label: 'S' },
              { value: 'M', label: 'M' },
              { value: 'L', label: 'L' },
              { value: 'XL', label: 'XL' },
            ]}
          />
        </Row>

        <Row
          label="Reading font"
          hint="Clean sans-serif for clarity or classic book serif for long study sessions."
        >
          <Segmented
            label="Reading font"
            value={prefs.readingFont}
            onChange={(v) => setPref('readingFont', v)}
            options={[
              { value: 'sans', label: 'Clean Sans' },
              { value: 'serif', label: 'Book Serif' },
            ]}
          />
        </Row>

        <Row
          label="Reading column width"
          hint="Focused caps line length for comfortable eye tracking; Wide fills the card."
        >
          <Segmented
            label="Reading column width"
            value={prefs.readingWidth}
            onChange={(v) => setPref('readingWidth', v)}
            options={[
              { value: 'focused', label: 'Focused' },
              { value: 'wide', label: 'Wide' },
            ]}
          />
        </Row>

        <Row
          label="Assistive reading mode"
          hint="Neutral typography, Bionic bold fixation anchors, or Dyslexic letter spacing."
        >
          <Segmented
            label="Assistive reading mode"
            value={prefs.readingMode}
            onChange={(v) => setPref('readingMode', v)}
            options={[
              { value: 'standard', label: 'Standard' },
              { value: 'bionic', label: '⚡ Bionic' },
              { value: 'dyslexic', label: '👓 Dyslexic' },
            ]}
          />
        </Row>

        <Row label="Line spacing">
          <Segmented
            label="Line spacing"
            value={prefs.lineSpacing}
            onChange={(v) => setPref('lineSpacing', v)}
            options={[
              { value: '1.0', label: 'Tight' },
              { value: '1.5', label: 'Normal' },
              { value: '2.0', label: 'Loose' },
            ]}
          />
        </Row>
      </Card>

      <div className="space-y-6">
        <Card className="space-y-6 p-6">
          <VoiceRow />
          <CodeNarrationRow />

          <Row label="Default playback speed">
            <Segmented
              label="Default playback speed"
              value={String(prefs.playbackSpeed)}
              onChange={(v) => setPref('playbackSpeed', Number(v))}
              options={[
                { value: '0.75', label: '0.75×' },
                { value: '1', label: '1×' },
                { value: '1.5', label: '1.5×' },
                { value: '2', label: '2×' },
              ]}
            />
          </Row>

          <Row label="Default output mode">
            <Segmented
              label="Default output mode"
              value={prefs.defaultMode}
              onChange={(v) => setPref('defaultMode', v)}
              options={[
                { value: 'full_text', label: 'Full text' },
                { value: 'summarize', label: 'Summary' },
                { value: 'explain', label: 'Explain' },
              ]}
            />
          </Row>

          <div className="border-t-[1.5px] border-line pt-5">
            <Toggle
              label="Analyze images automatically after upload"
              description="Off by default — describing images inside a document uses your computer’s AI model. The required text-reading step always runs regardless."
              checked={prefs.autoAnalyzeImages}
              onChange={(v) => setPref('autoAnalyzeImages', v)}
            />
          </div>

          <div className="border-t-[1.5px] border-line pt-5">
            <Toggle
              label="Reduce motion"
              description="Overrides your system setting. Turns off animations across the app."
              checked={prefs.reduceMotion === 'reduced'}
              onChange={(v) => setPref('reduceMotion', v ? 'reduced' : 'system')}
            />
          </div>
        </Card>

        <Card className="p-6">
          <div className="[&>div]:border-t-0 [&>div]:pt-0">
            <PronunciationPanel />
          </div>
        </Card>

        <FastModeCard />

        <TtsAccelCard />
      </div>
    </div>
  );
}

function CodeNarrationRow() {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const [saving, setSaving] = useState(false);

  if (!user) return null;

  const current = (user.tts_code_narration_mode ?? 'ai') as 'ai' | 'fast';

  const choose = async (nextMode: 'ai' | 'fast') => {
    if (nextMode === current || saving) return;
    setSaving(true);
    const previous = user.tts_code_narration_mode;
    setUser({ ...user, tts_code_narration_mode: nextMode });
    try {
      const updated = await userApi.updateCodeNarrationMode(user.name, nextMode);
      setUser(updated);
      toast.success(
        nextMode === 'fast'
          ? 'Code narration set to fast cue.'
          : 'Code narration set to AI summary.',
      );
    } catch {
      setUser({ ...user, tts_code_narration_mode: previous });
      toast.error('Couldn’t update code narration mode. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Row label="Code block narration">
      <Segmented<'ai' | 'fast'>
        label="Code block narration"
        value={current}
        onChange={choose}
        options={[
          { value: 'ai', label: 'AI summary' },
          { value: 'fast', label: 'Fast cue' },
        ]}
      />
      <p className="mt-1.5 text-caption text-muted">
        {current === 'fast'
          ? 'Speaks a short structural cue immediately without calling local AI.'
          : 'Describes fenced code blocks in plain spoken language using local AI.'}
      </p>
    </Row>
  );
}

function FastModeCard() {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const [startingDownload, setStartingDownload] = useState(false);
  const [downloadRequested, setDownloadRequested] = useState(false);
  const [toggling, setToggling] = useState(false);
  const handledOutcomeRef = useRef<string | null>(null);

  const fastStatus = useQuery({
    queryKey: ['system', 'fast-mode'],
    queryFn: systemApi.fastModeStatus,
  });

  const status = fastStatus.data;
  const activeDownload = Boolean(status?.downloading || downloadRequested);
  const progress = useDownloadProgress(activeDownload);

  useEffect(() => {
    if (!activeDownload || !progress.data) return;
    const outcomeKey = `${progress.data.started_at ?? 'active'}:${progress.data.finished ? 'done' : progress.data.failed ? 'failed' : ''}`;
    if (progress.data.finished) {
      if (handledOutcomeRef.current === outcomeKey) return;
      handledOutcomeRef.current = outcomeKey;
      setDownloadRequested(false);
      void queryClient.invalidateQueries({ queryKey: ['system', 'fast-mode'] });
      toast.success('Fast Mode model (Qwen 3.5 2B) is ready.');
    } else if (progress.data.failed) {
      if (handledOutcomeRef.current === outcomeKey) return;
      handledOutcomeRef.current = outcomeKey;
      setDownloadRequested(false);
      void queryClient.invalidateQueries({ queryKey: ['system', 'fast-mode'] });
      toast.error('Fast Mode download failed. Check your connection and try again.');
    }
  }, [activeDownload, progress.data, queryClient]);

  if (!status?.eligible) return null;

  const handleDownload = async () => {
    setStartingDownload(true);
    try {
      const initial = await systemApi.downloadFastMode();
      queryClient.setQueryData(queryKeys.setupProgress, initial);
      handledOutcomeRef.current = null;
      setDownloadRequested(true);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        handledOutcomeRef.current = null;
        setDownloadRequested(true);
      } else {
        toast.error(
          error instanceof ApiError
            ? error.message
            : 'Couldn’t start the Fast Mode model download.',
        );
      }
    } finally {
      setStartingDownload(false);
    }
  };

  const handleToggle = async (nextEnabled: boolean) => {
    if (!user || toggling) return;
    setToggling(true);
    const previous = user.ai_fast_mode;
    setUser({ ...user, ai_fast_mode: nextEnabled });
    try {
      const updated = await userApi.updateFastMode(user.name, nextEnabled);
      setUser(updated);
      void queryClient.invalidateQueries({ queryKey: ['system', 'fast-mode'] });
      toast.success(
        nextEnabled
          ? 'Fast Mode enabled for summaries, explanations, diagrams, and chat.'
          : 'Fast Mode turned off. Using your full tier model.',
      );
    } catch (error) {
      setUser({ ...user, ai_fast_mode: previous });
      void queryClient.invalidateQueries({ queryKey: ['system', 'fast-mode'] });
      toast.error(
        error instanceof ApiError ? error.message : 'Couldn’t update Fast Mode setting.',
      );
    } finally {
      setToggling(false);
    }
  };

  const pct = Math.round(progress.data?.overall_percent ?? 0);
  const transferred = formatTransferSize(progress.data?.downloaded_bytes ?? 0);
  const total = formatTransferSize(progress.data?.total_bytes ?? 0);
  const speed = formatTransferSpeed(progress.data?.bytes_per_second ?? 0);
  const eta = formatEta(progress.data?.eta_seconds);

  return (
    <Card className="space-y-4 p-6">
      <div>
        <p className="text-body font-medium text-ink">Fast Mode (Qwen 3.5 2B)</p>
        <p className="mt-0.5 text-caption text-muted">
          Optional lightweight AI model for quicker summaries, explanations, diagrams, and chat.
          Off by default — your full tier model stays untouched when you switch back.
        </p>
      </div>

      {status.available ? (
        <Toggle
          label="Use Fast Mode (Qwen 3.5 2B)"
          description="Generates much faster responses with simpler depth. Turn off anytime to restore your full tier model."
          checked={Boolean(user?.ai_fast_mode ?? status.enabled)}
          onChange={handleToggle}
        />
      ) : activeDownload ? (
        <div className="space-y-2 rounded-lg border border-line bg-paper-alt/60 p-3.5">
          <div className="flex items-center justify-between text-caption font-medium text-ink">
            <span>Downloading Qwen 3.5 2B…</span>
            <span className="font-mono tabular">{pct}%</span>
          </div>
          <ProgressBar value={pct} />
          <p className="text-[11px] text-muted">
            {[
              progress.data?.total_bytes ? `${transferred} / ${total}` : null,
              speed || null,
              eta,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
      ) : (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          loading={startingDownload}
          leadingIcon={<Download className="size-3.5" aria-hidden="true" />}
          onClick={handleDownload}
        >
          Download Qwen 3.5 2B (~{Math.round(status.approx_size_mb)} MB)
        </Button>
      )}
    </Card>
  );
}

function TtsAccelCard() {
  const queryClient = useQueryClient();
  const [precisionChoice, setPrecisionChoice] = useState<'fp32' | 'fp16' | null>(null);
  const [startingDownload, setStartingDownload] = useState(false);
  const [downloadRequested, setDownloadRequested] = useState(false);
  const [busy, setBusy] = useState(false);
  const handledOutcomeRef = useRef<string | null>(null);

  const ttsQuery = useQuery({
    queryKey: ['system', 'tts-accel'],
    queryFn: systemApi.ttsAccelStatus,
  });

  const status = ttsQuery.data;
  const activeDownload = Boolean(status?.downloading || downloadRequested);
  const progress = useDownloadProgress(activeDownload);

  useEffect(() => {
    if (!activeDownload || !progress.data) return;
    const outcomeKey = `${progress.data.started_at ?? 'active'}:${progress.data.finished ? 'done' : progress.data.failed ? 'failed' : ''}`;
    if (progress.data.finished) {
      if (handledOutcomeRef.current === outcomeKey) return;
      handledOutcomeRef.current = outcomeKey;
      setDownloadRequested(false);
      void queryClient.invalidateQueries({ queryKey: ['system', 'tts-accel'] });
      toast.success('Kokoro ONNX voice acceleration weights are ready.');
    } else if (progress.data.failed) {
      if (handledOutcomeRef.current === outcomeKey) return;
      handledOutcomeRef.current = outcomeKey;
      setDownloadRequested(false);
      void queryClient.invalidateQueries({ queryKey: ['system', 'tts-accel'] });
      toast.error('TTS accelerator download failed. Check your connection and try again.');
    }
  }, [activeDownload, progress.data, queryClient]);

  if (!status) return null;

  const selectedPrecision: 'fp32' | 'fp16' = precisionChoice ?? status.precision ?? 'fp32';
  const selectedInstalled = Boolean(
    status.voices_installed &&
      (selectedPrecision === 'fp16' ? status.fp16_installed : status.fp32_installed),
  );
  const anyInstalled = Boolean(
    status.voices_installed && (status.fp32_installed || status.fp16_installed),
  );
  const selectedSizeMb =
    selectedPrecision === 'fp16'
      ? (status.fp16_size_mb ?? 196)
      : (status.fp32_size_mb ?? 338);

  const handlePrecisionChange = async (next: 'fp32' | 'fp16') => {
    setPrecisionChoice(next);
    const nextInstalled = Boolean(
      status.voices_installed &&
        (next === 'fp16' ? status.fp16_installed : status.fp32_installed),
    );
    if (!nextInstalled || busy) return;
    setBusy(true);
    try {
      const updated = await systemApi.configureTtsAccel({ precision: next });
      queryClient.setQueryData(['system', 'tts-accel'], updated);
      toast.success(`Switched ONNX TTS precision to ${next.toUpperCase()}.`);
    } catch (error) {
      toast.error(
        error instanceof ApiError ? error.message : 'Could not switch TTS precision.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDownload = async () => {
    setStartingDownload(true);
    try {
      const initial = await systemApi.downloadTtsAccel(selectedPrecision);
      queryClient.setQueryData(queryKeys.setupProgress, initial);
      handledOutcomeRef.current = null;
      setDownloadRequested(true);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        handledOutcomeRef.current = null;
        setDownloadRequested(true);
      } else {
        toast.error(
          error instanceof ApiError
            ? error.message
            : 'Couldn’t start Kokoro ONNX download.',
        );
      }
    } finally {
      setStartingDownload(false);
    }
  };

  const handleConfigure = async (
    payload: { enabled?: boolean; use_gpu?: boolean },
    successMessage: string,
  ) => {
    if (busy) return;
    setBusy(true);
    try {
      const updated = await systemApi.configureTtsAccel(payload);
      queryClient.setQueryData(['system', 'tts-accel'], updated);
      toast.success(successMessage);
    } catch (error) {
      toast.error(
        error instanceof ApiError ? error.message : 'Could not update TTS acceleration setting.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async () => {
    if (busy || activeDownload) return;
    setBusy(true);
    try {
      const updated = await systemApi.removeTtsAccel();
      queryClient.setQueryData(['system', 'tts-accel'], updated);
      toast.success('Removed Kokoro ONNX voice weights.');
    } catch (error) {
      toast.error(
        error instanceof ApiError ? error.message : 'Could not remove Kokoro ONNX weights.',
      );
    } finally {
      setBusy(false);
    }
  };

  const pct = Math.round(progress.data?.overall_percent ?? 0);
  const transferred = formatTransferSize(progress.data?.downloaded_bytes ?? 0);
  const total = formatTransferSize(progress.data?.total_bytes ?? 0);
  const speed = formatTransferSpeed(progress.data?.bytes_per_second ?? 0);
  const eta = formatEta(progress.data?.eta_seconds);

  return (
    <Card className="space-y-4 p-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-body font-medium text-ink">
            GPU Speech Acceleration (Kokoro ONNX + DirectML)
          </p>
          <p className="mt-0.5 text-caption text-muted">
            Synthesizes narration faster using DirectML GPU acceleration when available, with automatic CPU and standard Kokoro fallbacks.
          </p>
        </div>
        <span className="shrink-0 rounded-full border border-line bg-paper-alt px-2.5 py-0.5 text-[11px] font-semibold text-ink">
          Active: {status.active_backend}
        </span>
      </div>

      {!status.package_installed && (
        <p className="rounded-md border border-line bg-paper-alt/70 px-3 py-2 text-caption text-muted">
          <code>kokoro-onnx</code> is bundled in VoxMind desktop releases and is not active in this environment.
        </p>
      )}

      <Row label="ONNX model precision">
        <Segmented<'fp32' | 'fp16'>
          label="Kokoro ONNX precision"
          value={selectedPrecision}
          onChange={(v) => void handlePrecisionChange(v)}
          options={[
            {
              value: 'fp32',
              label: `FP32 (~${status.fp32_size_mb ?? 338} MB, default)`,
            },
            {
              value: 'fp16',
              label: `FP16 (~${status.fp16_size_mb ?? 196} MB, compact)`,
            },
          ]}
        />
      </Row>

      {activeDownload ? (
        <div className="space-y-2 rounded-lg border border-line bg-paper-alt/60 p-3.5">
          <div className="flex items-center justify-between text-caption font-medium text-ink">
            <span>Downloading Kokoro ONNX ({selectedPrecision.toUpperCase()})…</span>
            <span className="font-mono tabular">{pct}%</span>
          </div>
          <ProgressBar value={pct} />
          <p className="text-[11px] text-muted">
            {[
              progress.data?.total_bytes ? `${transferred} / ${total}` : null,
              speed || null,
              eta,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
      ) : !selectedInstalled ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          loading={startingDownload}
          leadingIcon={<Download className="size-3.5" aria-hidden="true" />}
          onClick={() => void handleDownload()}
        >
          Download {selectedPrecision.toUpperCase()} ONNX model (~{selectedSizeMb} MB)
        </Button>
      ) : null}

      {anyInstalled && (
        <div className={cn('space-y-3 border-t border-line/70 pt-3', busy && 'pointer-events-none opacity-60')}>
          <Toggle
            label="Use accelerated Kokoro ONNX"
            description="Uses downloaded ONNX voice weights for lower-latency speech generation."
            checked={status.enabled}
            onChange={(next) =>
              void handleConfigure(
                { enabled: next },
                next ? 'Kokoro ONNX acceleration enabled.' : 'Using standard Kokoro speech synthesis.',
              )
            }
          />
          {status.directml_available && (
            <Toggle
              label="Use GPU (DirectML)"
              description="Runs ONNX speech synthesis on your GPU via DirectML when possible."
              checked={status.use_gpu}
              onChange={(next) =>
                void handleConfigure(
                  { use_gpu: next },
                  next ? 'DirectML GPU enabled for ONNX speech.' : 'ONNX speech set to CPU execution.',
                )
              }
            />
          )}
          <div className="pt-1">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy || activeDownload}
              leadingIcon={<Trash2 className="size-3.5" aria-hidden="true" />}
              onClick={() => void handleRemove()}
            >
              Remove ONNX weights
            </Button>
          </div>
        </div>
      )}

      {status.dml_fallback_active && (
        <p className="rounded-md border border-sunny/45 bg-sunny-wash px-3 py-2 text-caption text-amber-ink">
          Switched back to ONNX CPU mode automatically after a DirectML GPU error
          {status.dml_fallback_reason ? ` (${status.dml_fallback_reason})` : ''}.
        </p>
      )}
    </Card>
  );
}

/**
 * Narration voice.
 *
 * A server-side preference, unlike the rest of this tab: the others are display
 * settings the browser can apply on its own, but this one has to be known by
 * the backend at synthesis time, so it lives on the account rather than in
 * localStorage — and follows the user to another machine as a result.
 */
function VoiceRow() {
  const { data: voices } = useVoices();
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const [saving, setSaving] = useState(false);

  if (!user || !voices?.length) return null;

  const current = user.tts_voice ?? voices[0].id;

  const choose = async (voiceId: string) => {
    if (voiceId === current) return;
    setSaving(true);
    // Optimistic: the picker should feel instant, and a failure rolls back
    // below rather than leaving the UI ahead of the server.
    const previous = user.tts_voice;
    setUser({ ...user, tts_voice: voiceId });
    try {
      const updated = await userApi.updateVoice(user.name, voiceId);
      setUser(updated);
      toast.success('Voice updated. New audio will use it.');
    } catch {
      setUser({ ...user, tts_voice: previous });
      toast.error('Couldn’t change the voice. Try again.');
    } finally {
      setSaving(false);
    }
  };

  // Grouped, because a flat list of 28 names is a wall. Accent then sex is the
  // order people actually choose in.
  const groups = ['American', 'British'].flatMap((accent) =>
    ['female', 'male'].map((sex) => ({
      label: `${accent} · ${sex}`,
      items: voices.filter((v) => v.accent === accent && v.sex === sex),
    })),
  );

  return (
    <Row
      label="Narration voice"
      hint="Used for new audio. Documents you already converted keep their voice."
    >
      <div className="flex items-center gap-2">
        <select
          aria-label="Narration voice"
          value={current}
          disabled={saving}
          onChange={(e) => void choose(e.target.value)}
          className={cn(
            'h-10 min-w-[13rem] rounded-md border-[1.5px] border-line bg-card px-3',
            'text-body text-ink transition-colors hover:border-muted',
            'focus:border-blue focus:outline-none disabled:opacity-60',
          )}
        >
          {groups
            .filter((group) => group.items.length > 0)
            .map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.items.map((voice) => (
                  <option key={voice.id} value={voice.id}>
                    {voice.label}
                  </option>
                ))}
              </optgroup>
            ))}
        </select>
        <VoicePreviewButton voiceId={current} />
      </div>
    </Row>
  );
}

/**
 * Plays a short sample of one voice.
 *
 * Its own `<audio>` element rather than the app's player dock: this is a
 * two-second audition inside Settings, and hijacking the dock would interrupt a
 * document someone is listening to.
 */
function VoicePreviewButton({ voiceId }: { voiceId: string }) {
  const [loading, setLoading] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);

  // Blob URLs are leaked memory until revoked, and this button can be pressed
  // many times while someone auditions voices.
  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      audioRef.current?.pause();
    },
    [],
  );

  const play = async () => {
    setLoading(true);
    try {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      const url = await userApi.voiceSampleUrl(voiceId);
      urlRef.current = url;
      audioRef.current ??= new Audio();
      audioRef.current.src = url;
      await audioRef.current.play();
    } catch {
      toast.error('Couldn’t play a sample of that voice.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Button
      variant="secondary"
      size="sm"
      loading={loading}
      onClick={() => void play()}
      title="Hear this voice"
    >
      Preview
    </Button>
  );
}

function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <p className="text-body font-medium text-ink">{label}</p>
        {hint && <p className="mt-0.5 text-caption text-muted">{hint}</p>}
      </div>
      {children}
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

  const count = files?.length ?? 0;
  const totalBytes = (files ?? []).reduce((sum, f) => sum + f.size_bytes, 0);

  const deleteAll = async () => {
    setDeleting(true);
    try {
      await Promise.allSettled((files ?? []).map((f) => filesApi.remove(f.id)));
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

/* -------------------------------------------------------------------- About */
function AboutTab() {
  const { data: tierData } = useTier();
  const [desktopVersion, setDesktopVersion] = useState<string | null>(null);
  const [updateState, setUpdateState] = useState<DesktopUpdateState | null>(null);
  const [accelState, setAccelState] = useState<OllamaAccelState | null>(null);
  const [cudaDownload, setCudaDownload] = useState<CudaDownloadState | null>(null);
  const [togglingAccel, setTogglingAccel] = useState(false);
  const [cudaBusy, setCudaBusy] = useState(false);

  useEffect(() => {
    const bridge = (window as Window & { voxmindDesktop?: VoxMindDesktopBridge }).voxmindDesktop;
    if (!bridge?.isDesktop) return;

    let active = true;
    void bridge.getOllamaAccelState?.().then((state) => {
      if (!active || !state) return;
      setAccelState(state);
      if (state.cudaDownload) setCudaDownload(state.cudaDownload);
    });
    const unsubCuda = bridge.onCudaRunnerProgress?.((dlState) => {
      if (!active) return;
      setCudaDownload(dlState);
      if (
        dlState.status === 'installed' ||
        dlState.status === 'error' ||
        dlState.status === 'cancelled'
      ) {
        void bridge.getOllamaAccelState?.().then((state) => {
          if (active && state) setAccelState(state);
        });
      }
    });
    const updater = bridge.updater;
    if (!updater) {
      Promise.resolve(bridge.version ?? '1.0.0').then((ver) => {
        if (active) setDesktopVersion(ver);
      });
      return () => {
        active = false;
        unsubCuda?.();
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
      unsubCuda?.();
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

  const signals = tierData?.signals;
  const isNvidiaGpu = signals?.gpu_vendor?.toLowerCase() === 'nvidia';
  const cudaDriverMajor = signals?.cuda_driver_major ?? null;
  const cudaDriverSupported = cudaDriverMajor === null || cudaDriverMajor >= 12;
  const recommendedCudaBackend: 'cuda_v13' | 'cuda_v12' =
    cudaDriverMajor !== null && cudaDriverMajor < 13 ? 'cuda_v12' : 'cuda_v13';
  const cudaDownloadLabel =
    recommendedCudaBackend === 'cuda_v13' ? 'CUDA 13 (~610 MB)' : 'CUDA 12 (~894 MB)';
  const activeDl = cudaDownload ?? accelState?.cudaDownload ?? null;
  const isCudaDownloading =
    activeDl?.status === 'downloading' || activeDl?.status === 'extracting';
  const activeBackendLabel =
    accelState?.activeBackend === 'cuda'
      ? 'NVIDIA CUDA'
      : accelState?.activeBackend === 'vulkan'
        ? 'Vulkan'
        : accelState?.activeBackend === 'cpu'
          ? 'CPU'
          : null;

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
        <p className="mt-3 text-caption font-semibold text-mint-ink">
          ✦ 100% local-first · Multi-profile desktop architecture
        </p>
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
            <div className="flex flex-wrap items-center gap-2">
              {accelState?.managed && activeBackendLabel && (
                <span className="rounded-full border border-blue/30 bg-blue-wash px-3 py-1 text-caption font-semibold text-blue-ink">
                  AI Runtime: {activeBackendLabel}
                </span>
              )}
              {badgeLabel && (
                <span className="rounded-full border border-line bg-paper-alt px-3 py-1 text-caption font-semibold text-ink">
                  {badgeLabel}
                </span>
              )}
            </div>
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

          {accelState?.managed &&
            (isNvidiaGpu || accelState.cudaInstalled) &&
            bridge?.downloadCudaRunner && (
              <div
                className={cn(
                  'mt-4 space-y-3 border-t border-line/70 pt-4',
                  cudaBusy && 'pointer-events-none opacity-60',
                )}
              >
                <div>
                  <p className="text-body font-medium text-ink">
                    NVIDIA CUDA Ollama Accelerator
                  </p>
                  <p className="mt-0.5 text-caption text-muted">
                    Downloads native NVIDIA CUDA libraries into your local app data for maximum LLM &amp; Vision throughput alongside the bundled Vulkan runtime.
                  </p>
                </div>

                {isCudaDownloading && activeDl ? (
                  <div className="space-y-2 rounded-lg border border-line bg-paper-alt/60 p-3.5">
                    <div className="flex items-center justify-between gap-2 text-caption font-medium text-ink">
                      <span className="truncate">
                        {activeDl.currentFile ?? 'Downloading NVIDIA CUDA runner…'}
                      </span>
                      <span className="shrink-0 font-mono tabular">
                        {Math.round(activeDl.percent)}%
                      </span>
                    </div>
                    <ProgressBar value={Math.round(activeDl.percent)} />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-muted">
                        {[
                          activeDl.totalBytes
                            ? `${formatTransferSize(activeDl.downloadedBytes)} / ${formatTransferSize(activeDl.totalBytes)}`
                            : null,
                          activeDl.bytesPerSecond > 0
                            ? formatTransferSpeed(activeDl.bytesPerSecond)
                            : null,
                          formatEta(activeDl.etaSeconds),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      {bridge.cancelCudaRunnerDownload && (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => void bridge.cancelCudaRunnerDownload?.()}
                        >
                          Cancel
                        </Button>
                      )}
                    </div>
                  </div>
                ) : accelState.cudaInstalled && accelState.cudaVersionMatches !== false ? (
                  <div className="space-y-2.5">
                    <Toggle
                      label="Use NVIDIA CUDA runner"
                      description={
                        cudaBusy
                          ? 'Restarting local AI runtime…'
                          : 'Routes local Ollama LLM & Vision calls through your NVIDIA CUDA accelerator with automatic Vulkan fallback.'
                      }
                      checked={Boolean(accelState.cudaEnabled)}
                      onChange={(next) => {
                        if (cudaBusy) return;
                        setCudaBusy(true);
                        void bridge
                          .setCudaRunnerEnabled?.(next)
                          .then((updated) => {
                            if (updated) setAccelState(updated);
                            toast.success(
                              updated?.cudaEnabled
                                ? 'NVIDIA CUDA runner enabled.'
                                : 'Switched local AI runtime back to Vulkan.',
                            );
                          })
                          .catch(() => {
                            toast.error('Could not update NVIDIA CUDA runner setting.');
                          })
                          .finally(() => setCudaBusy(false));
                      }}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                      <span>
                        {[
                          accelState.cudaBackend === 'cuda_v12' ? 'CUDA 12' : 'CUDA 13',
                          accelState.cudaVersion ? `Ollama v${accelState.cudaVersion}` : null,
                          accelState.cudaSizeBytes ? formatBytes(accelState.cudaSizeBytes) : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      {bridge.removeCudaRunner && (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          leadingIcon={<Trash2 className="size-3.5" aria-hidden="true" />}
                          onClick={() => {
                            if (cudaBusy) return;
                            setCudaBusy(true);
                            void bridge
                              .removeCudaRunner?.()
                              .then((updated) => {
                                if (updated) {
                                  setAccelState(updated);
                                  if (updated.cudaDownload) setCudaDownload(updated.cudaDownload);
                                }
                                toast.success('Removed NVIDIA CUDA runner.');
                              })
                              .catch(() => {
                                toast.error('Could not remove NVIDIA CUDA runner.');
                              })
                              .finally(() => setCudaBusy(false));
                          }}
                        >
                          Remove CUDA runner
                        </Button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {accelState.cudaInstalled && accelState.cudaVersionMatches === false && (
                      <p className="rounded-md border border-sunny/45 bg-sunny-wash px-3 py-2 text-caption text-amber-ink">
                        Installed CUDA runner (v{accelState.cudaVersion}) does not match bundled Ollama (v{accelState.bundledOllamaVersion}). Update or remove it to re-enable CUDA.
                      </p>
                    )}
                    {!cudaDriverSupported ? (
                      <p className="rounded-md border border-line bg-paper-alt/70 px-3 py-2 text-caption text-muted">
                        NVIDIA GPU detected, but driver CUDA {cudaDriverMajor}.x is older than CUDA 12. Update your NVIDIA driver to enable the optional CUDA runner.
                      </p>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          leadingIcon={<Download className="size-3.5" aria-hidden="true" />}
                          onClick={() => {
                            if (cudaBusy) return;
                            setCudaBusy(true);
                            void bridge
                              .downloadCudaRunner?.({ backend: recommendedCudaBackend })
                              .then((res) => {
                                if (res?.state) setCudaDownload(res.state);
                                if (res?.accel) setAccelState(res.accel);
                                toast.success('NVIDIA CUDA Ollama accelerator installed.');
                              })
                              .catch(() => {
                                toast.error('NVIDIA CUDA download failed.');
                              })
                              .finally(() => setCudaBusy(false));
                          }}
                        >
                          {accelState.cudaInstalled && accelState.cudaVersionMatches === false
                            ? `Update CUDA runner (${cudaDownloadLabel})`
                            : `Download NVIDIA CUDA accelerator (${cudaDownloadLabel})`}
                        </Button>
                        {accelState.cudaInstalled && bridge.removeCudaRunner && (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            leadingIcon={<Trash2 className="size-3.5" aria-hidden="true" />}
                            onClick={() => {
                              if (cudaBusy) return;
                              setCudaBusy(true);
                              void bridge
                                .removeCudaRunner?.()
                                .then((updated) => {
                                  if (updated) setAccelState(updated);
                                  toast.success('Removed outdated CUDA runner.');
                                })
                                .finally(() => setCudaBusy(false));
                            }}
                          >
                            Remove
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {activeDl?.status === 'error' && activeDl.error && (
                  <p className="rounded-md border border-coral/30 bg-coral-wash/60 px-3 py-2 text-caption text-coral-ink">
                    {activeDl.error}
                  </p>
                )}

                {accelState.cudaFallbackActive && (
                  <p className="rounded-md border border-sunny/45 bg-sunny-wash px-3 py-2 text-caption text-amber-ink">
                    Switched back to Vulkan automatically after an NVIDIA CUDA error
                    {accelState.cudaFallbackReason ? ` (${accelState.cudaFallbackReason})` : ''}.
                  </p>
                )}
              </div>
            )}

          {accelState?.managed &&
            accelState.vulkanEnabled &&
            accelState.activeBackend !== 'cuda' &&
            bridge?.setIgpuAcceleration && (
            <div
              className={cn(
                'mt-4 border-t border-line/70 pt-4',
                togglingAccel && 'pointer-events-none opacity-60',
              )}
            >
              <Toggle
                label="Hardware acceleration (integrated GPU)"
                description={
                  togglingAccel
                    ? 'Restarting local AI runtime…'
                    : 'Uses Intel Iris Xe / AMD integrated GPU via Vulkan for faster local AI inference with automatic CPU fallback.'
                }
                checked={accelState.igpuAcceleration}
                onChange={(next) => {
                  if (togglingAccel) return;
                  setTogglingAccel(true);
                  void bridge
                    .setIgpuAcceleration?.(next)
                    .then((updated) => {
                      if (updated) setAccelState(updated);
                      toast.success(
                        updated?.igpuAcceleration
                          ? 'Integrated GPU acceleration enabled.'
                          : 'Switched local AI runtime to CPU mode.',
                      );
                    })
                    .catch(() => {
                      toast.error('Could not update integrated GPU acceleration setting.');
                    })
                    .finally(() => setTogglingAccel(false));
                }}
              />
              {accelState.igpuFallbackActive && (
                <p className="mt-2 rounded-md border border-sunny/45 bg-sunny-wash px-3 py-2 text-caption text-amber-ink">
                  Switched back to CPU mode automatically after an integrated GPU error
                  {accelState.igpuFallbackReason ? ` (${accelState.igpuFallbackReason})` : ''}. You can re-enable it above after updating graphics drivers.
                </p>
              )}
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
