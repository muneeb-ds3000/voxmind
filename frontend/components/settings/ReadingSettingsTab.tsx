'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Check } from 'lucide-react';
import { PronunciationPanel } from '@/components/settings/PronunciationPanel';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Segmented } from '@/components/ui/Segmented';
import { Toggle } from '@/components/ui/Toggle';
import { userApi } from '@/lib/api/endpoints';
import { useVoices } from '@/lib/hooks/queries';
import { useAuthStore } from '@/lib/stores/auth';
import { CURATED_THEMES, READ_ALONG_HIGHLIGHT_COLORS, setPref, usePrefs } from '@/lib/stores/prefs';
import { READING_LAYOUT_PRESETS } from '@/lib/utils/documentArchetype';
import { cn } from '@/lib/utils/cn';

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

        <Row
          label="Document layout"
          hint={
            READING_LAYOUT_PRESETS.find((p) => p.id === prefs.readingLayoutPreset)?.hint ??
            'Matches spacing & hierarchy automatically to study notes, papers, books, or slides.'
          }
        >
          <Segmented
            label="Document layout"
            value={prefs.readingLayoutPreset}
            onChange={(v) => setPref('readingLayoutPreset', v)}
            options={READING_LAYOUT_PRESETS.map((p) => ({
              value: p.id,
              label: p.shortLabel,
            }))}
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
          <NarrationStyleRow />
          <ReadAlongHighlightRow />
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
      </div>
    </div>
  );
}

function ReadAlongHighlightRow() {
  const prefs = usePrefs();
  return (
    <Row
      label="Audio read-along highlight"
      hint="Sentence & word highlight color while listening (Blue default)."
    >
      <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Audio read-along highlight color">
        {READ_ALONG_HIGHLIGHT_COLORS.map((color) => {
          const selected = prefs.readAlongHighlightColor === color.id;
          return (
            <button
              key={color.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => setPref('readAlongHighlightColor', color.id)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border-[1.5px] px-2.5 py-1 text-caption font-medium transition-colors',
                selected
                  ? 'border-blue bg-blue-wash/70 text-ink'
                  : 'border-line bg-paper-alt/60 text-muted hover:border-blue/45 hover:text-ink',
              )}
            >
              <span
                aria-hidden="true"
                className="size-3 rounded-full border border-ink/15"
                style={{ backgroundColor: color.darkSwatch }}
              />
              {color.label}
            </button>
          );
        })}
      </div>
    </Row>
  );
}

function NarrationStyleRow() {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const [saving, setSaving] = useState(false);

  if (!user) return null;

  const current = (user.tts_narration_style ?? 'auto') as 'auto' | 'standard' | 'story';

  const hints: Record<'auto' | 'standard' | 'story', string> = {
    auto: 'Automatically adds dramatic pauses, dynamic pacing, dialogue warmth, and multi-voice casts for novels and plays; keeps crisp pacing for study notes.',
    standard: 'Clean, steady studio pacing with natural breath pauses for textbooks, slides, and technical documents.',
    story: 'Expressive audiobook pauses, chapter beats, dialogue tone contrast, and multi-character voices for plays.',
  };

  const choose = async (nextStyle: 'auto' | 'standard' | 'story') => {
    if (nextStyle === current || saving) return;
    setSaving(true);
    const previous = user.tts_narration_style;
    setUser({ ...user, tts_narration_style: nextStyle });
    try {
      const updated = await userApi.updateNarrationStyle(user.name, nextStyle);
      setUser(updated);
      toast.success(
        nextStyle === 'story'
          ? 'Narration style set to Story & Play.'
          : nextStyle === 'standard'
            ? 'Narration style set to Standard.'
            : 'Narration style set to Auto.',
      );
    } catch {
      setUser({ ...user, tts_narration_style: previous });
      toast.error('Couldn’t update narration style. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Row label="Narration style" hint={hints[current]}>
      <Segmented<'auto' | 'standard' | 'story'>
        label="Narration style"
        value={current}
        onChange={choose}
        options={[
          { value: 'auto', label: 'Auto' },
          { value: 'standard', label: 'Standard' },
          { value: 'story', label: 'Story & Play' },
        ]}
      />
    </Row>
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

function VoicePreviewButton({ voiceId }: { voiceId: string }) {
  const [loading, setLoading] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);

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
