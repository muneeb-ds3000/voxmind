'use client';

import { BookA, Check, Plus, RotateCcw, Sparkles, Square, Trash2, Volume2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/Button';
import { userApi } from '@/lib/api/endpoints';
import {
  usePronunciationLexicon,
  useUpdatePronunciationLexicon,
} from '@/lib/hooks/queries';
import { ApiError } from '@/lib/api/client';
import type { PronunciationRule } from '@/types/api';

const STARTER_PRESETS: PronunciationRule[] = [
  { term: 'k8s', spoken: 'Kubernetes' },
  { term: 'PyTorch', spoken: 'pie torch' },
  { term: 'FastAPI', spoken: 'fast A P I' },
  { term: 'PostgreSQL', spoken: 'post gres Q L' },
  { term: 'UML', spoken: 'U M L' },
  { term: 'O(1)', spoken: 'constant time O of 1' },
];

export function PronunciationPanel() {
  const { data, isLoading, isError } = usePronunciationLexicon();
  const updateLexicon = useUpdatePronunciationLexicon();

  const [draftEntries, setDraftEntries] = useState<PronunciationRule[] | null>(null);
  const [newTerm, setNewTerm] = useState('');
  const [newSpoken, setNewSpoken] = useState('');
  const [sampleText, setSampleText] = useState(
    'FastAPI uses PyTorch tensors and O(1) lookups e.g. k8s.',
  );
  const [previewSpoken, setPreviewSpoken] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [playingAudio, setPlayingAudio] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const previewSeqRef = useRef(0);

  const stopPreviewAudio = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
    setPlayingAudio(false);
  };

  useEffect(
    () => () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    },
    [],
  );

  const entries = draftEntries ?? data?.entries ?? [];
  const defaultsCount = data?.defaults_count ?? 0;
  const isDirty = draftEntries !== null;

  const commitDraft = (next: PronunciationRule[]) => {
    setDraftEntries(next);
    setPreviewSpoken(null);
  };

  const upsertRule = (termRaw: string, spokenRaw: string) => {
    const term = termRaw.trim();
    const spoken = spokenRaw.trim();
    if (!term || !spoken) {
      toast.error('Enter both the written term and how VoxMind should speak it.');
      return false;
    }
    if (entries.length >= 100 && !entries.some((e) => e.term.toLowerCase() === term.toLowerCase())) {
      toast.error('You can save up to 100 custom pronunciation rules.');
      return false;
    }
    const idx = entries.findIndex((e) => e.term.toLowerCase() === term.toLowerCase());
    const next = [...entries];
    if (idx >= 0) {
      next[idx] = { term, spoken };
    } else {
      next.push({ term, spoken });
    }
    commitDraft(next);
    return true;
  };

  const handleAddRule = () => {
    if (upsertRule(newTerm, newSpoken)) {
      setNewTerm('');
      setNewSpoken('');
    }
  };

  const handleUpdateSpoken = (index: number, spoken: string) => {
    const next = entries.map((e, idx) => (idx === index ? { ...e, spoken } : e));
    commitDraft(next);
  };

  const handleRemoveRule = (index: number) => {
    commitDraft(entries.filter((_, idx) => idx !== index));
  };

  const handleSave = async () => {
    const cleaned = entries
      .map((e) => ({ term: e.term.trim(), spoken: e.spoken.trim() }))
      .filter((e) => e.term.length > 0 && e.spoken.length > 0);
    try {
      await updateLexicon.mutateAsync(cleaned);
      setDraftEntries(null);
      toast.success('Pronunciation dictionary saved — newly generated audio will use these rules.');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not save pronunciation rules.');
    }
  };

  const handlePreview = async () => {
    if (playingAudio) {
      previewSeqRef.current += 1;
      stopPreviewAudio();
      return;
    }
    if (!sampleText.trim()) return;
    const seq = ++previewSeqRef.current;
    stopPreviewAudio();
    setPreviewing(true);
    try {
      const [res, audioUrl] = await Promise.all([
        userApi.previewLexicon(sampleText, entries),
        userApi.previewLexiconAudio(sampleText, entries).catch((err) => {
          toast.error(
            err instanceof ApiError
              ? err.message
              : 'Text preview is ready, but audio playback is unavailable right now.',
          );
          return null;
        }),
      ]);
      if (seq !== previewSeqRef.current) {
        if (audioUrl) URL.revokeObjectURL(audioUrl);
        return;
      }
      setPreviewSpoken(res.spoken);
      if (audioUrl) {
        blobUrlRef.current = audioUrl;
        const audio = new Audio(audioUrl);
        audio.onended = () => setPlayingAudio(false);
        audio.onerror = () => setPlayingAudio(false);
        audioRef.current = audio;
        setPlayingAudio(true);
        try {
          await audio.play();
        } catch {
          setPlayingAudio(false);
          toast.error('Could not start audio playback for this preview.');
        }
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not preview pronunciation.');
    } finally {
      if (seq === previewSeqRef.current) {
        setPreviewing(false);
      }
    }
  };

  const existingLower = new Set(entries.map((e) => e.term.toLowerCase()));
  const availablePresets = STARTER_PRESETS.filter((p) => !existingLower.has(p.term.toLowerCase()));

  return (
    <div className="space-y-4 border-t border-line/70 pt-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <BookA className="h-4 w-4 text-blue" aria-hidden="true" />
            <h3 className="text-label font-semibold text-ink">
              Custom Pronunciation Dictionary
            </h3>
            {defaultsCount > 0 && (
              <span className="rounded-full bg-paper px-2 py-0.5 text-[11px] font-medium text-muted ring-1 ring-line">
                +{defaultsCount} built-in rules active
              </span>
            )}
          </div>
          <p className="mt-1 text-caption leading-relaxed text-muted">
            Override how technical acronyms, symbols, or proper nouns sound in document audio and podcasts across all hardware tiers.
          </p>
        </div>

        {isDirty && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setDraftEntries(null);
                setPreviewSpoken(null);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-line bg-card px-2.5 py-1.5 text-caption font-medium text-muted hover:text-ink"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Discard
            </button>
            <Button
              type="button"
              size="sm"
              loading={updateLexicon.isPending}
              onClick={() => void handleSave()}
            >
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              Save rules
            </Button>
          </div>
        )}
      </div>

      {/* Add new pronunciation rule */}
      <div className="rounded-lg border border-line bg-paper-alt/80 p-3 space-y-2.5">
        <div className="grid gap-2 sm:grid-cols-[1fr_1.2fr_auto]">
          <input
            type="text"
            value={newTerm}
            onChange={(e) => setNewTerm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddRule();
              }
            }}
            placeholder="Written term (e.g. PyTorch, k8s)"
            aria-label="Written term"
            maxLength={80}
            className="h-9 rounded-md border border-line bg-card px-3 text-caption text-ink placeholder:text-muted/60 focus:border-blue focus:outline-none"
          />
          <input
            type="text"
            value={newSpoken}
            onChange={(e) => setNewSpoken(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddRule();
              }
            }}
            placeholder="Spoken pronunciation (e.g. pie torch)"
            aria-label="Spoken pronunciation"
            maxLength={160}
            className="h-9 rounded-md border border-line bg-card px-3 text-caption text-ink placeholder:text-muted/60 focus:border-blue focus:outline-none"
          />
          <button
            type="button"
            onClick={handleAddRule}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md bg-blue-wash px-3 text-caption font-semibold text-blue-ink transition-colors hover:bg-blue/15"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add rule
          </button>
        </div>

        {availablePresets.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted">
              <Sparkles className="h-3 w-3 text-blue" aria-hidden="true" />
              Quick add:
            </span>
            {availablePresets.map((preset) => (
              <button
                key={preset.term}
                type="button"
                onClick={() => {
                  upsertRule(preset.term, preset.spoken);
                }}
                className="rounded-full border border-line bg-card px-2.5 py-0.5 text-[11px] font-medium text-ink transition-colors hover:border-blue hover:text-blue-ink"
              >
                + {preset.term} → {preset.spoken}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Saved / draft rules list */}
      {isLoading ? (
        <p className="text-caption text-muted">Loading pronunciation dictionary…</p>
      ) : isError ? (
        <p className="text-caption text-coral-ink">Could not load saved pronunciation rules.</p>
      ) : entries.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-3 py-3 text-caption text-muted">
          No custom overrides yet. Built-in technical &amp; math pronunciations are still active automatically.
        </p>
      ) : (
        <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
          {entries.map((entry, idx) => (
            <div
              key={`${entry.term}-${idx}`}
              className="flex items-center gap-2 rounded-md border border-line bg-card px-3 py-1.5"
            >
              <span className="min-w-[110px] max-w-[160px] truncate font-mono text-[12px] font-semibold text-ink">
                {entry.term}
              </span>
              <span className="text-caption text-muted" aria-hidden="true">
                →
              </span>
              <input
                type="text"
                value={entry.spoken}
                onChange={(e) => handleUpdateSpoken(idx, e.target.value)}
                aria-label={`Spoken form for ${entry.term}`}
                maxLength={160}
                className="min-w-0 flex-1 rounded bg-transparent px-1.5 py-0.5 text-caption text-ink focus:bg-paper focus:outline-none focus:ring-1 focus:ring-blue"
              />
              <button
                type="button"
                onClick={() => handleRemoveRule(idx)}
                aria-label={`Remove ${entry.term}`}
                className="rounded p-1 text-muted hover:bg-coral-wash hover:text-coral-ink"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Live Speech Preview */}
      <div className="rounded-lg border border-line bg-paper-alt/60 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-caption font-medium text-ink">
            <Volume2 className="h-3.5 w-3.5 text-blue" aria-hidden="true" />
            Live Pronunciation Preview
          </span>
          <span className="text-[11px] text-muted">Plays with your selected narration voice</span>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={sampleText}
            onChange={(e) => setSampleText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handlePreview();
              }
            }}
            placeholder="Paste a sentence with acronyms or symbols to test…"
            aria-label="Sample phrase for pronunciation preview"
            maxLength={500}
            className="h-9 flex-1 rounded-md border border-line bg-card px-3 text-caption text-ink placeholder:text-muted/60 focus:border-blue focus:outline-none"
          />
          <button
            type="button"
            disabled={previewing || (!playingAudio && !sampleText.trim())}
            onClick={() => void handlePreview()}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-md border border-line bg-card px-3 text-caption font-medium text-ink transition-colors hover:border-blue hover:text-blue-ink disabled:opacity-50"
          >
            {playingAudio ? (
              <>
                <Square className="size-3 fill-current" aria-hidden="true" />
                Stop preview
              </>
            ) : previewing ? (
              'Generating audio…'
            ) : (
              'Preview spoken text'
            )}
          </button>
        </div>
        {previewSpoken !== null && (
          <div className="rounded-md bg-card px-3 py-2 text-caption text-ink ring-1 ring-line">
            <span className="font-semibold text-blue-ink">Will speak: </span>
            <span>{previewSpoken}</span>
          </div>
        )}
      </div>
    </div>
  );
}
