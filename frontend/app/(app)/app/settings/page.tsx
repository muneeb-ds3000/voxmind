'use client';

import { useQueryClient } from '@tanstack/react-query';
import { motion } from 'motion/react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { AvatarPanel } from '@/components/settings/AvatarPanel';
import { ChangePasswordPanel } from '@/components/settings/ChangePasswordPanel';
import { PronunciationPanel } from '@/components/settings/PronunciationPanel';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { useMotionDisabled } from '@/components/ui/Motion';
import { Segmented } from '@/components/ui/Segmented';
import { Skeleton } from '@/components/ui/States';
import { Toggle } from '@/components/ui/Toggle';

import { filesApi, userApi } from '@/lib/api/endpoints';
import { queryKeys, useFiles, useVoices } from '@/lib/hooks/queries';
import { setPref, usePrefs } from '@/lib/stores/prefs';
import { useAuthStore } from '@/lib/stores/auth';
import type { DesktopUpdateState, VoxMindDesktopBridge } from '@/lib/utils/apiBaseUrl';
import { cn } from '@/lib/utils/cn';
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
  return (
    <div className="max-w-xl space-y-6">
      <Card className="p-6">
        <h3 className="font-display text-h3 font-bold text-ink">Change password</h3>
        <p className="mt-1 text-caption text-muted">
          We’ll confirm it with a code sent to your email.
        </p>
        <div className="mt-5">
          <ChangePasswordPanel />
        </div>
      </Card>

      <Card className="bg-paper-alt p-5">
        <p className="text-caption text-muted">
          Logging out signs you out on this device by discarding its access
          token. <span className="font-semibold text-ink">Changing your password
          signs you out everywhere</span> — including this device and any other
          you&rsquo;re still signed in on, so you&rsquo;ll log in again with the
          new password.
        </p>
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------- Reading/audio */
function ReadingTab() {
  const prefs = usePrefs();

  return (
    <Card className="max-w-xl space-y-6 p-6">
      <VoiceRow />

      <Row label="Color theme" hint="Switch between clean Paper white, warm Sepia for evening study, or Night Slate dark mode.">
        <Segmented
          label="Color theme"
          value={prefs.theme}
          onChange={(v) => setPref('theme', v)}
          options={[
            { value: 'paper', label: 'Paper' },
            { value: 'sepia', label: 'Warm Sepia' },
            { value: 'dark', label: 'Night Slate' },
          ]}
        />
      </Row>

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
        label="Assistive reading mode"
        hint="Standard for clean neutral typography, Bionic for bolded initial-letter fixation anchors (faster reading/ADHD), or Dyslexic for expanded letter and word spacing."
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

      <PronunciationPanel />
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
const CORE_MODULES: Array<[string, string]> = [
  ['Document input', 'Reads structured headings, tables, and fenced code from PDFs, Word, PowerPoint, EPUB, and Markdown.'],
  ['Image understanding', 'Runs local RapidOCR on scanned pages and describes embedded diagrams on Tier A/B setups.'],
  ['Text understanding', 'Summarizes key points, explains complex passages in plain language, and supports interactive Q&A.'],
  ['Audio generation', 'Synthesizes natural spoken audio locally with non-destructive per-line and phrase muting.'],
  ['History & study studio', 'Keeps a private, searchable record of files, flashcards, quizzes, and concept maps per profile.'],
];

function AboutTab() {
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
          ✦ 100% local-first · Multi-profile desktop architecture (FYP-F25-04)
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
            {updateState && (
              <span className="rounded-full border border-line bg-paper-alt px-3 py-1 text-caption font-semibold text-ink">
                {updateState.status === 'checking' && 'Checking…'}
                {updateState.status === 'not-available' && 'Up to date'}
                {updateState.status === 'available' && `v${updateState.availableVersion} available`}
                {updateState.status === 'downloading' && `Downloading ${updateState.percent}%`}
                {updateState.status === 'downloaded' && 'Ready to install'}
                {updateState.status === 'unsupported' && 'Dev mode'}
                {updateState.status === 'error' && 'Check failed'}
                {updateState.status === 'idle' && 'Auto-updates enabled'}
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
            <p className="mt-3 rounded-md border border-coral/30 bg-coral-wash/60 px-3 py-2 text-caption text-coral-ink">
              {updateState.error}
            </p>
          )}

          {updateState?.releaseNotes && (
            <p className="mt-3 rounded-md border border-line bg-paper-alt/70 px-3 py-2 text-caption text-muted">
              {updateState.releaseNotes}
            </p>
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

      <Card className="p-6">
        <h3 className="font-display text-h3 font-bold text-ink">Core local modules</h3>
        <ul className="mt-4 space-y-3">
          {CORE_MODULES.map(([title, desc], idx) => (
            <li
              key={title}
              className="flex gap-3 rounded-lg border border-line bg-paper-alt/70 p-3.5"
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-blue-wash text-caption font-bold text-blue-ink tabular">
                {idx + 1}
              </span>
              <div>
                <p className="font-display text-body font-bold text-ink">{title}</p>
                <p className="mt-0.5 text-caption text-muted">{desc}</p>
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
