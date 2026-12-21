'use client';

import {
  Bookmark,
  Check,
  Copy,
  Download,
  LocateFixed,
  Pencil,
  Play,
  Plus,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { Button } from '@/components/ui/Button';
import { ApiError } from '@/lib/api/client';
import { notesApi } from '@/lib/api/endpoints';
import {
  useAddStudyNote,
  useDeleteStudyNote,
  useStudyNotes,
  useUpdateStudyNote,
} from '@/lib/hooks/queries';
import { useAudioStore } from '@/lib/stores/audio';
import { cn } from '@/lib/utils/cn';
import {
  collectFileBookmarks,
  compileStudyNotesMarkdown,
  isSavedStudyNote,
  NOTE_COLOR_META,
  NOTE_COLORS,
  toBookmarkExportItems,
  type NoteColorKey,
} from '@/lib/utils/studyHighlights';
import { copyFormattedForWord } from '@/lib/utils/wordClipboard';
import type { NoteColor, OutputMode, StudyNote } from '@/types/api';

const MODE_LABELS: Record<OutputMode, string> = {
  full_text: 'Full Text',
  summarize: 'Summary',
  explain: 'Explanation',
};

export interface StudyNotesDrawerProps {
  fileId: number;
  filename: string;
  currentMode: OutputMode;
  isOpen: boolean;
  onClose: () => void;
  onJumpToNote: (note: StudyNote) => void;
  /** Non-null when user clicked "+ Note" directly on an inline highlight badge or opened from text. */
  initialEditNoteId?: string | null;
  onClearInitialEdit?: () => void;
}

export function StudyNotesDrawer({
  fileId,
  filename,
  currentMode,
  isOpen,
  onClose,
  onJumpToNote,
  initialEditNoteId,
  onClearInitialEdit,
}: StudyNotesDrawerProps) {
  const { data, isLoading } = useStudyNotes(fileId, true);
  const addNote = useAddStudyNote(fileId);
  const updateNote = useUpdateStudyNote(fileId);
  const deleteNote = useDeleteStudyNote(fileId);

  const bookmarksByTrack = useAudioStore((s) => s.bookmarksByTrack);
  const activeTrack = useAudioStore((s) => s.track);
  const loadAudio = useAudioStore((s) => s.load);
  const seekAudio = useAudioStore((s) => s.seekTo);
  const removeBookmark = useAudioStore((s) => s.removeBookmark);

  const [modeFilter, setModeFilter] = useState<'all' | OutputMode>('all');
  const [composerOpen, setComposerOpen] = useState(false);
  const [newNoteText, setNewNoteText] = useState('');
  const [newNoteColor, setNewNoteColor] = useState<NoteColor>('sunny');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editColor, setEditColor] = useState<NoteColor>('sunny');

  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);

  const savedNotes = useMemo(
    () => (data?.notes ?? []).filter(isSavedStudyNote),
    [data?.notes],
  );
  const quickHighlights = useMemo(
    () => (data?.notes ?? []).filter((n) => !isSavedStudyNote(n)),
    [data?.notes],
  );
  const effectiveEditingId = editingId ?? initialEditNoteId ?? null;

  const filteredNotes = useMemo(() => {
    const base =
      modeFilter === 'all'
        ? savedNotes
        : savedNotes.filter((n) => n.mode === modeFilter);
    return [...base].reverse();
  }, [savedNotes, modeFilter]);

  const filteredQuickHighlights = useMemo(() => {
    const base =
      modeFilter === 'all'
        ? quickHighlights
        : quickHighlights.filter((n) => n.mode === modeFilter);
    return [...base].reverse();
  }, [quickHighlights, modeFilter]);

  const fileBookmarks = useMemo(
    () => collectFileBookmarks(fileId, bookmarksByTrack),
    [fileId, bookmarksByTrack],
  );
  const bookmarkExportItems = useMemo(
    () => toBookmarkExportItems(fileId, bookmarksByTrack),
    [fileId, bookmarksByTrack],
  );

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || typeof document === 'undefined') return null;

  const hasAnyExportable =
    savedNotes.length > 0 || quickHighlights.length > 0 || fileBookmarks.length > 0;

  const startEditing = (note: StudyNote) => {
    onClearInitialEdit?.();
    setEditingId(note.id);
    setEditDraft(note.note);
    setEditColor(note.color);
  };

  const cancelEditing = () => {
    onClearInitialEdit?.();
    setEditingId(null);
    setEditDraft('');
  };

  const handleSaveNewNote = async () => {
    if (!newNoteText.trim()) return;
    try {
      await addNote.mutateAsync({
        mode: currentMode,
        quote: '',
        note: newNoteText.trim(),
        color: newNoteColor,
      });
      setNewNoteText('');
      setComposerOpen(false);
      toast.success('Study note saved.');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not save study note.');
    }
  };

  const handleSaveEdit = async (note: StudyNote) => {
    const nextColor = editingId === note.id ? editColor : note.color;
    const nextText = editingId === note.id ? editDraft : note.note;
    if (!nextText.trim()) {
      toast.error('Study note text cannot be empty. Use Delete to remove this note.');
      return;
    }
    try {
      await updateNote.mutateAsync({
        noteId: note.id,
        payload: { note: nextText.trim(), color: nextColor },
      });
      cancelEditing();
      toast.success('Note updated.');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not update note.');
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    try {
      await deleteNote.mutateAsync(noteId);
      if (effectiveEditingId === noteId) cancelEditing();
      toast.success('Study note deleted.');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not delete note.');
    }
  };

  const handleCopyNotes = async () => {
    if (!hasAnyExportable) return;
    const notesForCopy = savedNotes.length > 0 ? savedNotes : quickHighlights;
    const md = compileStudyNotesMarkdown(filename, notesForCopy, bookmarkExportItems);
    try {
      await copyFormattedForWord(md);
      setCopied(true);
      toast.success('Study notes copied — ready to paste into Word.');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error('Clipboard access denied.');
    }
  };

  const handleExportDocx = async () => {
    if (!hasAnyExportable) return;
    setExporting(true);
    try {
      const url = await notesApi.exportDocxUrl(fileId, {
        include_bookmarks: true,
        include_highlights_only: quickHighlights.length > 0,
        bookmarks: bookmarkExportItems,
      });
      try {
        const a = document.createElement('a');
        a.href = url;
        a.download = `${filename.replace(/\.[^.]+$/, '')} - Study Notes.docx`;
        a.click();
      } finally {
        URL.revokeObjectURL(url);
      }
      toast.success('Compiled Study Notes .docx downloaded.');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not export Study Notes .docx.');
    } finally {
      setExporting(false);
    }
  };

  const handleJumpToBookmark = async (
    bmMode: OutputMode,
    time: number,
  ) => {
    if (activeTrack && activeTrack.fileId === fileId && activeTrack.mode === bmMode) {
      seekAudio(time);
      return;
    }
    await loadAudio({
      fileId,
      filename,
      mode: bmMode,
      autoPlay: true,
      ignoreSavedResume: true,
    });
    seekAudio(time);
  };

  return createPortal(
    <div
      className="fixed inset-x-0 bottom-0 top-[var(--desktop-tb-h,0px)] z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Study Notes"
    >
      <div
        className="fixed inset-x-0 bottom-0 top-[var(--desktop-tb-h,0px)] bg-ink/25 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-line bg-paper shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <StickyNote className="h-4 w-4 shrink-0 text-amber-ink" aria-hidden="true" />
              <h2 className="text-body font-semibold text-ink">
                Study Notes
              </h2>
              <span className="rounded-full bg-paper-alt px-2 py-0.5 text-[11px] font-semibold text-muted ring-1 ring-line">
                {savedNotes.length + quickHighlights.length + fileBookmarks.length}
              </span>
            </div>
            <p className="mt-0.5 truncate text-caption text-muted">{filename}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close study notes"
            className="rounded-md p-1.5 text-muted hover:bg-paper-alt hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Actions & Mode Filters */}
        <div className="space-y-3 border-b border-line bg-paper-alt/80 px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setComposerOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md bg-sunny-wash px-2.5 py-1.5 text-caption font-semibold text-amber-ink ring-1 ring-sunny/45 hover:brightness-95"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add note ({MODE_LABELS[currentMode]})
            </button>
            <div className="ml-auto flex items-center gap-1.5">
              <button
                type="button"
                disabled={!hasAnyExportable}
                onClick={() => void handleCopyNotes()}
                title="Copy formatted study notes (ready to paste into Word)"
                className="inline-flex items-center gap-1 rounded-md border border-line bg-paper px-2.5 py-1.5 text-caption font-medium text-ink hover:border-blue hover:text-blue-ink disabled:opacity-45"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-mint-ink" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={!hasAnyExportable || exporting}
                loading={exporting}
                leadingIcon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => void handleExportDocx()}
              >
                Export .docx
              </Button>
            </div>
          </div>

          {composerOpen && (
            <div className="space-y-2 rounded-lg border border-line bg-paper p-3 shadow-xs">
              <textarea
                value={newNoteText}
                onChange={(e) => setNewNoteText(e.target.value)}
                rows={3}
                maxLength={4000}
                placeholder={`Write a study note for ${MODE_LABELS[currentMode]}…`}
                className="w-full resize-none rounded-md border border-line bg-card px-2.5 py-2 text-caption text-ink placeholder:text-muted/60 focus:border-blue focus:outline-none"
              />
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {NOTE_COLORS.map((c) => {
                    const meta = NOTE_COLOR_META[c];
                    const active = newNoteColor === c;
                    return (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setNewNoteColor(c)}
                        title={meta.label}
                        aria-label={`Highlight tag ${meta.label}`}
                        className={cn(
                          'size-5 rounded-full border-2 transition-transform',
                          meta.dotClass,
                          active ? 'scale-110 border-ink' : 'border-paper opacity-70 hover:opacity-100',
                        )}
                      />
                    );
                  })}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setComposerOpen(false);
                      setNewNoteText('');
                    }}
                    className="rounded px-2 py-1 text-caption text-muted hover:text-ink"
                  >
                    Cancel
                  </button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!newNoteText.trim()}
                    loading={addNote.isPending}
                    onClick={() => void handleSaveNewNote()}
                  >
                    Save
                  </Button>
                </div>
              </div>
            </div>
          )}

          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {(['all', 'full_text', 'summarize', 'explain'] as const).map((tab) => {
              const count =
                tab === 'all'
                  ? savedNotes.length
                  : savedNotes.filter((n) => n.mode === tab).length;
              const active = modeFilter === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setModeFilter(tab)}
                  className={cn(
                    'rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap',
                    active
                      ? 'bg-ink text-paper'
                      : 'bg-paper text-muted ring-1 ring-line hover:text-ink',
                  )}
                >
                  {tab === 'all' ? 'All' : MODE_LABELS[tab]} ({count})
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {isLoading ? (
            <p className="text-caption text-muted">Loading study notes…</p>
          ) : filteredNotes.length === 0 ? (
            <div className="rounded-lg border border-dashed border-line bg-paper-alt/50 px-4 py-5 text-center">
              <p className="text-label font-medium text-ink">No study notes yet</p>
              <p className="mt-1 text-caption text-muted">
                Quick-highlighted passages stay in the document. Select text and click &ldquo;+ Note&rdquo;, click an existing highlight to attach a note, or click &ldquo;Add note&rdquo; above.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredNotes.map((entry) => {
                const meta = NOTE_COLOR_META[(entry.color as NoteColorKey) ?? 'sunny'] ?? NOTE_COLOR_META.sunny;
                const isEditing = effectiveEditingId === entry.id;
                const currentEditText = editingId === entry.id ? editDraft : entry.note;
                const currentEditColor = editingId === entry.id ? editColor : entry.color;

                return (
                  <div
                    key={entry.id}
                    className={cn(
                      'rounded-lg border border-line border-l-4 bg-card p-3 shadow-2xs transition-colors',
                      meta.borderClass,
                    )}
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            'rounded-full border px-2 py-0.5 text-[10px] font-semibold',
                            meta.badgeClass,
                          )}
                        >
                          {meta.label}
                        </span>
                        <span className="rounded-full bg-paper px-2 py-0.5 text-[10px] font-medium text-muted ring-1 ring-line">
                          {MODE_LABELS[entry.mode]}
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        {entry.quote && (
                          <button
                            type="button"
                            onClick={() => onJumpToNote(entry)}
                            title="Jump to highlighted passage"
                            aria-label="Jump to highlighted passage"
                            className="rounded p-1 text-muted hover:bg-paper-alt hover:text-blue-ink"
                          >
                            <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => startEditing(entry)}
                          title="Edit note or highlight color"
                          aria-label="Edit study note"
                          className="rounded p-1 text-muted hover:bg-paper-alt hover:text-ink"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteNote(entry.id)}
                          title="Delete highlight"
                          aria-label="Delete highlight"
                          className="rounded p-1 text-muted hover:bg-coral-wash hover:text-coral-ink"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {entry.quote && (
                      <button
                        type="button"
                        onClick={() => onJumpToNote(entry)}
                        className="mb-2 block w-full rounded bg-paper/80 px-2.5 py-1.5 text-left text-caption italic text-ink/90 hover:bg-paper"
                      >
                        &ldquo;{entry.quote}&rdquo;
                      </button>
                    )}

                    {isEditing ? (
                      <div className="space-y-2 pt-1">
                        <textarea
                          value={currentEditText}
                          onChange={(e) => {
                            if (editingId !== entry.id) {
                              setEditingId(entry.id);
                              setEditColor(entry.color);
                            }
                            setEditDraft(e.target.value);
                          }}
                          rows={2}
                          maxLength={4000}
                          placeholder="Add a margin note (optional when passage is highlighted)…"
                          className="w-full resize-none rounded-md border border-line bg-paper px-2.5 py-1.5 text-caption text-ink focus:border-blue focus:outline-none"
                        />
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            {NOTE_COLORS.map((c) => {
                              const cMeta = NOTE_COLOR_META[c];
                              return (
                                <button
                                  key={c}
                                  type="button"
                                  onClick={() => {
                                    if (editingId !== entry.id) {
                                      setEditingId(entry.id);
                                      setEditDraft(entry.note);
                                    }
                                    setEditColor(c);
                                  }}
                                  title={cMeta.label}
                                  className={cn(
                                    'size-4 rounded-full border-2',
                                    cMeta.dotClass,
                                    currentEditColor === c ? 'border-ink scale-110' : 'border-paper opacity-70',
                                  )}
                                />
                              );
                            })}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={cancelEditing}
                              className="rounded px-2 py-0.5 text-caption text-muted hover:text-ink"
                            >
                              Cancel
                            </button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={!currentEditText.trim()}
                              loading={updateNote.isPending}
                              onClick={() => void handleSaveEdit(entry)}
                            >
                              Save
                            </Button>
                          </div>
                        </div>
                      </div>
                    ) : entry.note ? (
                      <p className="whitespace-pre-wrap text-caption leading-relaxed text-ink">
                        {entry.note}
                      </p>
                    ) : (
                      <button
                        type="button"
                        onClick={() => startEditing(entry)}
                        className="text-[11px] font-medium text-blue-ink hover:underline"
                      >
                        + Add margin note
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Quick Highlights section (also surfaces color-only & edited/orphaned highlights for cleanup) */}
          {filteredQuickHighlights.length > 0 && (
            <div className="border-t border-line pt-4">
              <div className="mb-2.5 flex items-center justify-between">
                <h3 className="text-caption font-semibold uppercase tracking-wide text-muted">
                  Quick Highlights ({filteredQuickHighlights.length})
                </h3>
                <span className="text-[11px] text-muted">Included in .docx export</span>
              </div>
              <div className="space-y-2">
                {filteredQuickHighlights.map((hl) => {
                  const meta =
                    NOTE_COLOR_META[(hl.color as NoteColorKey) ?? 'sunny'] ??
                    NOTE_COLOR_META.sunny;
                  return (
                    <div
                      key={hl.id}
                      className={cn(
                        'flex items-start justify-between gap-2 rounded-lg border border-line border-l-4 bg-card px-3 py-2',
                        meta.borderClass,
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-caption text-ink">
                          “{hl.quote || 'Highlighted passage'}”
                        </p>
                        <div className="mt-1 flex items-center gap-2 text-[11px]">
                          <span className="text-muted">
                            {MODE_LABELS[hl.mode] ?? hl.mode}
                          </span>
                          <button
                            type="button"
                            onClick={() => startEditing(hl)}
                            className="font-medium text-blue-ink hover:underline"
                          >
                            + Add note
                          </button>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteNote(hl.id)}
                        aria-label="Delete highlight"
                        title="Delete highlight"
                        className="shrink-0 rounded p-1 text-muted hover:bg-coral-wash/50 hover:text-coral-ink"
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Unified Audio Bookmarks section */}
          <div className="border-t border-line pt-4">
            <div className="mb-2.5 flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Bookmark className="h-3.5 w-3.5 text-blue" aria-hidden="true" />
                <h3 className="text-caption font-semibold uppercase tracking-wide text-muted">
                  Audio Bookmarks ({fileBookmarks.length})
                </h3>
              </div>
              <span className="text-[11px] text-muted">Included in .docx export</span>
            </div>

            {fileBookmarks.length === 0 ? (
              <p className="text-caption text-muted">
                No audio bookmarks yet — use the Bookmark button on the audio player while listening.
              </p>
            ) : (
              <div className="space-y-1.5">
                {fileBookmarks.map((bm) => (
                  <div
                    key={`${bm.mode}:${bm.id}`}
                    className="flex items-center gap-2 rounded-md border border-line bg-card px-2.5 py-1.5"
                  >
                    <button
                      type="button"
                      onClick={() => void handleJumpToBookmark(bm.mode, bm.time)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left hover:text-blue-ink"
                    >
                      <Play className="h-3 w-3 shrink-0 fill-current text-blue" aria-hidden="true" />
                      <span className="rounded bg-blue-wash px-1.5 py-0.5 font-mono text-[11px] font-semibold text-blue-ink">
                        {bm.timeLabel}
                      </span>
                      <span className="rounded bg-paper px-1.5 py-0.5 text-[10px] font-medium text-muted ring-1 ring-line">
                        {MODE_LABELS[bm.mode]}
                      </span>
                      <span className="truncate text-caption text-ink">{bm.label}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => removeBookmark(bm.id, { fileId, mode: bm.mode })}
                      aria-label={`Remove audio bookmark ${bm.label}`}
                      className="rounded p-1 text-muted hover:bg-coral-wash hover:text-coral-ink"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </aside>
    </div>,
    document.body,
  );
}
