'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Check, Download, Trash2 } from 'lucide-react';
import { PronunciationPanel } from '@/components/settings/PronunciationPanel';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Segmented } from '@/components/ui/Segmented';
import { ProgressBar } from '@/components/ui/States';
import { Toggle } from '@/components/ui/Toggle';
import { ApiError } from '@/lib/api/client';
import { systemApi, userApi } from '@/lib/api/endpoints';
import { queryKeys, useDownloadProgress, useVoices } from '@/lib/hooks/queries';
import { useAuthStore } from '@/lib/stores/auth';
import { CURATED_THEMES, setPref, usePrefs } from '@/lib/stores/prefs';
import { cn } from '@/lib/utils/cn';
import { formatEta, formatTransferSize, formatTransferSpeed } from '@/lib/utils/downloadProgress';

/* ------------------------------------------------------------- Reading/audio */
export function ReadingSettingsTab() {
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
  children: ReactNode;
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
