'use client';

import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FilePlus2,
  FolderOpen,
  Loader2,
  Network,
  Pencil,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { DiagramMiniPreview } from '@/components/files/diagram/DiagramMiniPreview';
import { Button } from '@/components/ui/Button';
import { ApiError } from '@/lib/api/client';
import { type DiagramSummary, diagramsApi } from '@/lib/api/endpoints';
import {
  downloadVoxDiagramFile,
  parseVoxDiagramFile,
} from '@/lib/diagram/diagramFileFormat';
import { useTierValue } from '@/lib/hooks/queries';
import { fileDetailHref } from '@/lib/utils/routes';
import { cn } from '@/lib/utils/cn';
import { formatRelative } from '@/lib/utils/format';
import { hasLlm } from '@/types/api';

const DiagramStudioModal = dynamic(
  () =>
    import('@/components/files/diagram/DiagramStudioModal').then(
      (m) => m.DiagramStudioModal,
    ),
  { ssr: false },
);

type ScopeTab = 'all' | 'standalone' | 'linked';

export default function DiagramsLibraryPage() {
  const tier = useTierValue();
  const canGenerate = hasLlm(tier);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const [diagrams, setDiagrams] = useState<DiagramSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [scope, setScope] = useState<ScopeTab>('all');
  const [query, setQuery] = useState('');

  // Inline rename state
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // Studio Modal state
  const [studioState, setStudioState] = useState<{
    isOpen: boolean;
    diagramId: number | null;
    fileId: number | null;
    filename: string;
    startBlank: boolean;
  }>({
    isOpen: false,
    diagramId: null,
    fileId: null,
    filename: '',
    startBlank: false,
  });

  const loadDiagrams = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await diagramsApi.list();
      setDiagrams(rows);
    } catch (err) {
      toast.error(
        err instanceof ApiError ? err.message : 'Could not load diagrams.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadDiagrams();
    });
    return () => {
      active = false;
    };
  }, [loadDiagrams]);

  const counts = useMemo(() => {
    let standalone = 0;
    let linked = 0;
    for (const d of diagrams) {
      if (d.file_id == null) standalone += 1;
      else linked += 1;
    }
    return { all: diagrams.length, standalone, linked };
  }, [diagrams]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return diagrams.filter((d) => {
      if (scope === 'standalone' && d.file_id != null) return false;
      if (scope === 'linked' && d.file_id == null) return false;
      if (!q) return true;
      return (
        d.title.toLowerCase().includes(q) ||
        d.diagram_type.toLowerCase().includes(q) ||
        (d.filename || '').toLowerCase().includes(q)
      );
    });
  }, [diagrams, query, scope]);

  const handleOpenNewBlank = () => {
    setStudioState({
      isOpen: true,
      diagramId: null,
      fileId: null,
      filename: '',
      startBlank: true,
    });
  };

  const handleOpenExisting = (d: DiagramSummary) => {
    setStudioState({
      isOpen: true,
      diagramId: d.id,
      fileId: d.file_id ?? null,
      filename: d.filename ?? '',
      startBlank: false,
    });
  };

  const handleImportVoxDiagram = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseVoxDiagramFile(text, file.name);
      const created = await diagramsApi.create({
        title: parsed.title,
        diagram_type: parsed.diagram_type,
        state: parsed.state,
      });
      await loadDiagrams();
      toast.success(`Imported "${created.title}" into My Diagrams.`);
      setStudioState({
        isOpen: true,
        diagramId: created.id,
        fileId: created.file_id ?? null,
        filename: created.filename ?? '',
        startBlank: false,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not import diagram file.');
    }
  };

  const handleDownloadVoxFile = async (d: DiagramSummary) => {
    try {
      const detail = await diagramsApi.get(d.id);
      const outName = downloadVoxDiagramFile(
        detail.title,
        detail.diagram_type,
        detail.state,
      );
      toast.success(`Saved "${outName}".`);
    } catch {
      toast.error('Could not export .voxdiagram file.');
    }
  };

  const handleDuplicate = async (d: DiagramSummary) => {
    try {
      const dup = await diagramsApi.duplicate(d.id);
      await loadDiagrams();
      toast.success(`Duplicated "${dup.title}".`);
    } catch {
      toast.error('Could not duplicate diagram.');
    }
  };

  const handleDelete = async (d: DiagramSummary) => {
    try {
      await diagramsApi.remove(d.id);
      setDiagrams((prev) => prev.filter((item) => item.id !== d.id));
      toast.success(`Deleted "${d.title}".`);
    } catch {
      toast.error('Could not delete diagram.');
    }
  };

  const commitRename = async (d: DiagramSummary) => {
    const clean = renameDraft.trim();
    setRenamingId(null);
    if (!clean || clean === d.title) return;
    try {
      await diagramsApi.update(d.id, { title: clean });
      setDiagrams((prev) =>
        prev.map((item) => (item.id === d.id ? { ...item, title: clean } : item)),
      );
      toast.success(`Renamed to "${clean}".`);
    } catch {
      toast.error('Could not rename diagram.');
    }
  };

  return (
    <div className="mx-auto w-full max-w-app space-y-6 px-5 py-5 pb-12 sm:px-8 sm:py-6 lg:px-10">
      <input
        ref={fileInputRef}
        type="file"
        accept=".voxdiagram,.json,application/json"
        onChange={(e) => void handleImportVoxDiagram(e)}
        className="hidden"
      />

      {/* Page Header */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="flex size-11 items-center justify-center rounded-2xl border border-blue/30 bg-blue-wash text-blue-ink shadow-xs">
            <Network className="size-5.5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="font-display text-h1 font-extrabold tracking-tight text-ink">
              Diagrams
            </h1>
            <p className="text-caption text-muted">
              Create standalone architecture/flowchart diagrams, browse document diagrams, or open editable <code className="rounded bg-paper-alt px-1 py-0.5 text-[11px]">.voxdiagram</code> files.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="md"
            variant="secondary"
            onClick={() => fileInputRef.current?.click()}
            leadingIcon={<FolderOpen className="size-4" aria-hidden="true" />}
          >
            Import .voxdiagram
          </Button>
          <Button
            size="md"
            variant="primary"
            onClick={handleOpenNewBlank}
            leadingIcon={<FilePlus2 className="size-4" aria-hidden="true" />}
          >
            New Blank Diagram
          </Button>
        </div>
      </header>

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-[1.5px] border-line bg-card p-3 shadow-xs">
        <div className="flex flex-wrap items-center gap-1 rounded-xl border border-line bg-paper p-1">
          {(
            [
              { id: 'all', label: 'All Diagrams', count: counts.all },
              { id: 'standalone', label: 'Standalone', count: counts.standalone },
              { id: 'linked', label: 'From Documents', count: counts.linked },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setScope(tab.id)}
              className={cn(
                'rounded-lg px-3 py-1.5 text-caption font-semibold transition-colors',
                scope === tab.id
                  ? 'bg-card text-blue-ink shadow-xs'
                  : 'text-muted hover:text-ink',
              )}
            >
              {tab.label} ({tab.count})
            </button>
          ))}
        </div>

        <div className="relative min-w-[220px] flex-1 max-w-sm">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search saved diagrams…"
            className="w-full rounded-xl border border-line bg-paper py-2 pl-9 pr-8 text-caption text-ink placeholder:text-muted focus:border-blue focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted hover:text-ink"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Diagram Cards Grid or Empty State */}
      {loading ? (
        <div className="flex items-center justify-center py-20 text-muted">
          <Loader2 className="mr-2.5 size-5 animate-spin text-blue" />
          <span className="text-body font-medium">Loading Diagrams…</span>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border-2 border-dashed border-line bg-card/70 px-6 py-16 text-center">
          <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-2xl bg-blue-wash text-blue-ink">
            <Network className="size-6" aria-hidden="true" />
          </div>
          <h2 className="text-h3 font-bold text-ink">
            {diagrams.length === 0 ? 'No saved diagrams yet' : 'No matching diagrams'}
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-caption text-muted">
            {diagrams.length === 0
              ? 'Start a new blank canvas with 3,000+ technical shapes, 8,000+ icons, and Ink-to-Shape sketching, or import a .voxdiagram file.'
              : 'Try clearing the search box or switching between All, Standalone, and From Documents.'}
          </p>
          {diagrams.length === 0 && (
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <Button
                size="md"
                variant="primary"
                onClick={handleOpenNewBlank}
                leadingIcon={<FilePlus2 className="size-4" aria-hidden="true" />}
              >
                Create First Diagram
              </Button>
              <Button
                size="md"
                variant="secondary"
                onClick={() => fileInputRef.current?.click()}
                leadingIcon={<FolderOpen className="size-4" aria-hidden="true" />}
              >
                Import .voxdiagram
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((d) => {
            const isRenaming = renamingId === d.id;
            return (
              <article
                key={d.id}
                className="group flex flex-col justify-between rounded-2xl border-[1.5px] border-line bg-card p-4 shadow-xs transition-all hover:border-blue/45 hover:shadow-card"
              >
                <div>
                  <button
                    type="button"
                    onClick={() => handleOpenExisting(d)}
                    className="mb-3 block w-full text-left focus:outline-none"
                    title={`Open "${d.title}" in Diagram Studio`}
                  >
                    <DiagramMiniPreview
                      nodes={d.preview_nodes}
                      className="h-32 w-full transition-transform duration-150 group-hover:scale-[1.01]"
                    />
                  </button>

                  <div className="flex items-start justify-between gap-2">
                    {isRenaming ? (
                      <div className="flex flex-1 items-center gap-1">
                        <input
                          type="text"
                          value={renameDraft}
                          autoFocus
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void commitRename(d);
                            else if (e.key === 'Escape') setRenamingId(null);
                          }}
                          className="w-full rounded-lg border border-blue bg-paper px-2 py-1 text-caption font-bold text-ink focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => void commitRename(d)}
                          aria-label="Save name"
                          className="rounded-md bg-blue-wash p-1 text-blue-ink"
                        >
                          <Check className="size-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ) : (
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleOpenExisting(d)}
                          className="truncate text-left text-body font-bold text-ink hover:text-blue-ink"
                        >
                          {d.title}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingId(d.id);
                            setRenameDraft(d.title);
                          }}
                          title="Rename diagram"
                          aria-label={`Rename ${d.title}`}
                          className="shrink-0 rounded p-1 text-muted opacity-0 transition-opacity hover:bg-paper-alt hover:text-ink group-hover:opacity-100"
                        >
                          <Pencil className="size-3" aria-hidden="true" />
                        </button>
                      </div>
                    )}

                    <span className="shrink-0 rounded-md border border-line bg-paper-alt px-1.5 py-0.5 text-[10px] font-semibold uppercase text-muted">
                      {d.diagram_type}
                    </span>
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
                    <span>{d.node_count} shapes</span>
                    <span>·</span>
                    <span>{d.edge_count} links</span>
                    <span>·</span>
                    <span>{formatRelative(d.updated_at)}</span>
                    {d.ai_generated && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-blue-wash/75 px-1.5 py-0.5 text-[9.5px] font-bold text-blue-ink">
                        <Sparkles className="size-2.5" aria-hidden="true" /> AI
                      </span>
                    )}
                  </div>

                  <div className="mt-2">
                    {d.file_id && d.filename ? (
                      <Link
                        href={fileDetailHref(d.file_id)}
                        className="inline-flex max-w-full items-center gap-1 rounded-md border border-line/80 bg-paper-alt px-2 py-0.5 text-[10.5px] font-medium text-blue-ink hover:border-blue/40"
                      >
                        <ExternalLink className="size-2.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">{d.filename}</span>
                      </Link>
                    ) : (
                      <span className="inline-flex items-center rounded-md border border-line/70 bg-paper-alt px-2 py-0.5 text-[10.5px] font-medium text-muted">
                        Standalone Diagram
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-3.5 flex items-center justify-between gap-1.5 border-t border-line/70 pt-3">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => handleOpenExisting(d)}
                  >
                    Open Studio
                  </Button>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleDownloadVoxFile(d)}
                      title="Save editable .voxdiagram file"
                      aria-label={`Save ${d.title} as .voxdiagram`}
                      className="rounded-lg border border-line bg-paper p-1.5 text-muted hover:border-blue/40 hover:text-ink"
                    >
                      <Download className="size-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDuplicate(d)}
                      title="Duplicate diagram"
                      aria-label={`Duplicate ${d.title}`}
                      className="rounded-lg border border-line bg-paper p-1.5 text-muted hover:border-blue/40 hover:text-ink"
                    >
                      <Copy className="size-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(d)}
                      title="Delete diagram"
                      aria-label={`Delete ${d.title}`}
                      className="rounded-lg border border-line bg-paper p-1.5 text-muted hover:border-coral/40 hover:bg-coral-wash/35 hover:text-coral"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <DiagramStudioModal
        isOpen={studioState.isOpen}
        onClose={() =>
          setStudioState((prev) => ({ ...prev, isOpen: false }))
        }
        initialDiagramId={studioState.diagramId}
        fileId={studioState.fileId}
        filename={studioState.filename}
        startBlank={studioState.startBlank}
        canGenerate={canGenerate}
        onDiagramsChanged={() => void loadDiagrams()}
      />
    </div>
  );
}
