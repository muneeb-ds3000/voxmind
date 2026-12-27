'use client';

/**
 * Desktop `Ctrl+K` / `Cmd+K` Quick Document & Command Switcher.
 *
 * Searches local library filenames immediately and queries backend full-text
 * snippets via `searchApi.search()` for 2+ character queries, alongside instant
 * workspace navigation and theme cycling commands.
 */

import {
  BookOpen,
  ClipboardPaste,
  Clock,
  Columns2,
  Compass,
  Cpu,
  Download,
  FileText,
  Headphones,
  History,
  Home,
  MessageSquare,
  Network,
  Palette,
  Search,
  Settings,
  Sparkles,
  StickyNote,
  X,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';

import { searchApi, type FileSearchResult } from '@/lib/api/endpoints';
import { useFiles } from '@/lib/hooks/queries';
import { useDocumentActionsStore } from '@/lib/stores/documentActions';
import { useAuthStore } from '@/lib/stores/auth';
import { usePasteTextModalStore } from '@/lib/stores/pasteTextModal';
import { setPref, usePrefs, type AppTheme } from '@/lib/stores/prefs';
import { useTourStore } from '@/lib/stores/tour';
import { requestGuardedNavigate } from '@/lib/stores/unsavedGuard';
import { cn } from '@/lib/utils/cn';
import { formatFileType, formatRelative } from '@/lib/utils/format';
import { fileDetailHref } from '@/lib/utils/routes';

interface CommandItem {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  icon: typeof FileText;
  run: () => void;
}

export function CommandPaletteModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  if (!open) return null;
  return <CommandPaletteInner onClose={onClose} />;
}

function CommandPaletteInner({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const { data: files } = useFiles();
  const activeDoc = useDocumentActionsStore((s) => s.active);
  const prefs = usePrefs();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [snippetHits, setSnippetHits] = useState<FileSearchResult[]>([]);
  const [searching, setSearching] = useState(false);

  const trimmed = query.trim();

  // Debounced full-text content search for 2+ character queries
  useEffect(() => {
    if (trimmed.length < 2) {
      const raf = window.requestAnimationFrame(() => {
        setSnippetHits([]);
        setSearching(false);
      });
      return () => window.cancelAnimationFrame(raf);
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      setSearching(true);
      searchApi
        .search(trimmed)
        .then((res) => {
          if (!cancelled) {
            setSnippetHits(res.slice(0, 6));
          }
        })
        .catch(() => {
          if (!cancelled) setSnippetHits([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [trimmed]);

  const items = useMemo<CommandItem[]>(() => {
    const q = trimmed.toLowerCase();
    const list: CommandItem[] = [];

    if (activeDoc) {
      const docActions: Array<
        Omit<CommandItem, 'run'> & { keywords: string; show?: boolean; run: () => void }
      > = [
        {
          id: 'doc-split-view',
          title: activeDoc.isSplitView
            ? 'Close Split View (Original vs AI)'
            : 'Open Split View (Original vs AI)',
          subtitle: `${activeDoc.filename} · Shortcut S`,
          badge: 'This doc',
          icon: Columns2,
          keywords: 'split view original source side by side pdf preview s',
          run: () => {
            onClose();
            activeDoc.toggleSplitView();
          },
        },
        {
          id: 'doc-copilot',
          title: 'Toggle AI Copilot Q&A Drawer',
          subtitle: `${activeDoc.filename} · Shortcut C`,
          badge: 'This doc',
          icon: MessageSquare,
          keywords: 'copilot chat ask question qa drawer refine c',
          run: () => {
            onClose();
            activeDoc.toggleCopilot();
          },
        },
        {
          id: 'doc-diagram',
          title: 'Open Diagram Studio',
          subtitle: `Build or AI-generate diagrams for ${activeDoc.filename}`,
          badge: 'This doc',
          icon: Network,
          keywords: 'diagram studio flowchart concept map uml erd architecture',
          run: () => {
            onClose();
            activeDoc.openDiagramStudio();
          },
        },
        {
          id: 'doc-study-pack',
          title: 'Open Study Pack (Flashcards & Quiz)',
          subtitle: `Review cards and self-test quiz for ${activeDoc.filename}`,
          badge: 'This doc',
          icon: BookOpen,
          keywords: 'study pack flashcards quiz sm2 exam cards review',
          show: activeDoc.canUseAi,
          run: () => {
            onClose();
            activeDoc.openStudyPack();
          },
        },
        {
          id: 'doc-podcast',
          title: 'Open Two-Host Study Podcast',
          subtitle: `Synthesize or play Alex & Jordan podcast for ${activeDoc.filename}`,
          badge: 'This doc',
          icon: Headphones,
          keywords: 'podcast two host audio dialogue alex jordan listen',
          show: activeDoc.canUseAi,
          run: () => {
            onClose();
            activeDoc.openPodcast();
          },
        },
        {
          id: 'doc-notes',
          title: 'Open Study Notes & Highlights',
          subtitle: `Inspect highlights, margin notes, and bookmarks for ${activeDoc.filename}`,
          badge: 'This doc',
          icon: StickyNote,
          keywords: 'study notes highlights margin bookmarks export',
          run: () => {
            onClose();
            activeDoc.openStudyNotes();
          },
        },
        {
          id: 'doc-history',
          title: 'Open Version History',
          subtitle: `Compare word diffs and restore earlier edits`,
          badge: 'This doc',
          icon: History,
          keywords: 'version history restore diff edits rollback',
          run: () => {
            onClose();
            activeDoc.openVersionHistory();
          },
        },
        {
          id: 'doc-export-docx',
          title: 'Export Active View to Word (.docx)',
          subtitle: `Download formatted Word document for ${activeDoc.filename}`,
          badge: 'This doc',
          icon: Download,
          keywords: 'export download word docx save document',
          show: activeDoc.canExport,
          run: () => {
            onClose();
            activeDoc.exportDocx();
          },
        },
      ];

      for (const act of docActions) {
        if (act.show === false) continue;
        if (!q || act.title.toLowerCase().includes(q) || act.keywords.includes(q)) {
          list.push({
            id: act.id,
            title: act.title,
            subtitle: act.subtitle,
            badge: act.badge,
            icon: act.icon,
            run: act.run,
          });
        }
      }
    }

    const matchedFiles = (files ?? [])
      .filter((f) => !q || f.original_filename.toLowerCase().includes(q))
      .slice(0, q ? 6 : 5);

    const seenFileIds = new Set<number>();
    for (const file of matchedFiles) {
      seenFileIds.add(file.id);
      list.push({
        id: `file-${file.id}`,
        title: file.original_filename,
        subtitle: `${formatFileType(file.file_type)} · ${formatRelative(file.created_at)}`,
        badge: file.status === 'COMPLETED' ? 'Ready' : 'Document',
        icon: FileText,
        run: () => {
          onClose();
          requestGuardedNavigate(() => router.push(fileDetailHref(file.id)));
        },
      });
    }

    for (const hit of snippetHits) {
      if (seenFileIds.has(hit.file_id)) continue;
      seenFileIds.add(hit.file_id);
      list.push({
        id: `hit-${hit.file_id}`,
        title: hit.filename,
        subtitle: hit.snippet || `Matched in ${hit.matched_field}`,
        badge: 'Content match',
        icon: Sparkles,
        run: () => {
          onClose();
          requestGuardedNavigate(() => router.push(fileDetailHref(hit.file_id)));
        },
      });
    }

    const staticActions: Array<Omit<CommandItem, 'run'> & { keywords: string; run: () => void }> = [
      {
        id: 'act-paste-text',
        title: 'Paste text as new document',
        subtitle: 'Create a formatted VoxMind document directly from pasted text or clipboard',
        badge: 'Action',
        icon: ClipboardPaste,
        keywords: 'paste text note clipboard markdown create new document upload',
        run: () => {
          onClose();
          usePasteTextModalStore.getState().open();
        },
      },
      {
        id: 'nav-home',
        title: 'Go to Home Workspace',
        subtitle: 'Upload dropzone and recent documents',
        badge: 'Navigation',
        icon: Home,
        keywords: 'home workspace dashboard upload',
        run: () => {
          onClose();
          requestGuardedNavigate(() => router.push('/app'));
        },
      },
      {
        id: 'nav-files',
        title: 'Go to My Documents',
        subtitle: 'Browse full document library & subject folders',
        badge: 'Navigation',
        icon: FileText,
        keywords: 'library documents folders files',
        run: () => {
          onClose();
          requestGuardedNavigate(() => router.push('/app/files'));
        },
      },
      {
        id: 'nav-diagrams',
        title: 'Go to Diagrams',
        subtitle: 'Browse, create, and open saved Diagram Studio workspaces',
        badge: 'Navigation',
        icon: Network,
        keywords: 'diagrams flowchart erd uml architecture studio voxdiagram',
        run: () => {
          onClose();
          requestGuardedNavigate(() => router.push('/app/diagrams'));
        },
      },
      {
        id: 'nav-history',
        title: 'Go to History',
        subtitle: 'Past extractions and spoken audio exports',
        badge: 'Navigation',
        icon: Clock,
        keywords: 'history activity logs',
        run: () => {
          onClose();
          requestGuardedNavigate(() => router.push('/app/history'));
        },
      },
      {
        id: 'nav-system',
        title: 'Go to System & Hardware Tier',
        subtitle: 'Inspect Tier A–D pipeline & supported formats',
        badge: 'Navigation',
        icon: Cpu,
        keywords: 'system hardware tier gpu cpu pipeline',
        run: () => {
          onClose();
          requestGuardedNavigate(() => router.push('/app/system'));
        },
      },
      {
        id: 'nav-settings',
        title: 'Go to Settings & About',
        subtitle: 'Profile, reading preferences, and offline posture',
        badge: 'Navigation',
        icon: Settings,
        keywords: 'settings about profile security reading audio',
        run: () => {
          onClose();
          requestGuardedNavigate(() => router.push('/app/settings'));
        },
      },
      {
        id: 'nav-settings-performance',
        title: 'Go to Performance & Boosters',
        subtitle: 'GPU acceleration, Express Voice, Quick-Reply AI, and smart search',
        badge: 'Navigation',
        icon: Sparkles,
        keywords: 'performance speed gpu cuda openvino piper turbo fast mode voice acceleration boost',
        run: () => {
          onClose();
          requestGuardedNavigate(() => router.push('/app/settings?tab=performance'));
        },
      },
      {
        id: 'act-theme',
        title: 'Switch Theme (Paper / Sepia / Night)',
        subtitle: `Current theme: ${prefs.theme}`,
        badge: 'Action',
        icon: Palette,
        keywords: 'theme paper sepia dark night appearance',
        run: () => {
          const order: AppTheme[] = ['paper', 'sepia', 'dark'];
          const next = order[(order.indexOf(prefs.theme) + 1) % order.length] ?? 'paper';
          setPref('theme', next);
          onClose();
        },
      },
      {
        id: 'act-tour',
        title: 'Replay Workspace Guided Tour',
        subtitle: 'Walk through Home, Library, Diagrams, Shortcuts, and Performance',
        badge: 'Action',
        icon: Compass,
        keywords: 'tour guide onboarding walkthrough help tutorial',
        run: () => {
          onClose();
          const uid = useAuthStore.getState().user?.id;
          if (uid !== undefined) {
            useTourStore.getState().replay(uid);
          }
        },
      },
    ];

    for (const act of staticActions) {
      if (
        !q ||
        act.title.toLowerCase().includes(q) ||
        act.keywords.includes(q)
      ) {
        list.push({
          id: act.id,
          title: act.title,
          subtitle: act.subtitle,
          badge: act.badge,
          icon: act.icon,
          run: act.run,
        });
      }
    }

    return list;
  }, [activeDoc, files, snippetHits, trimmed, prefs.theme, onClose, router]);

  const safeIndex = Math.min(activeIndex, Math.max(0, items.length - 1));

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (items.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % items.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
      } else if (e.key === 'Enter') {
        const target = items[safeIndex];
        if (target) {
          e.preventDefault();
          target.run();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [items, safeIndex, onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-ink/45 p-4 pt-[12vh] backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Quick document and command switcher"
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border-[1.5px] border-line bg-card shadow-2xl animate-rise"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b-[1.5px] border-line bg-paper-alt px-4 py-3">
          <Search className="size-4 shrink-0 text-blue-ink" aria-hidden="true" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Jump to document, content snippet, or workspace view…"
            aria-label="Search documents and commands"
            className="w-full bg-transparent text-body text-ink placeholder:text-muted focus:outline-none"
          />
          {searching && (
            <span className="shrink-0 text-[11px] font-medium text-blue-ink">
              Searching…
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close quick switcher"
            className="rounded-md p-1 text-muted hover:bg-paper hover:text-ink"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-2">
          {items.length === 0 ? (
            <p className="px-4 py-8 text-center text-body text-muted">
              No matching documents or commands.
            </p>
          ) : (
            <ul role="listbox" className="space-y-1">
              {items.map((item, idx) => {
                const Icon = item.icon;
                const active = idx === safeIndex;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={active}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={item.run}
                      className={cn(
                        'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors',
                        active
                          ? 'bg-blue-wash text-ink'
                          : 'text-ink hover:bg-paper-alt',
                      )}
                    >
                      <span
                        className={cn(
                          'flex size-8 shrink-0 items-center justify-center rounded-lg border',
                          active
                            ? 'border-blue/30 bg-card text-blue-ink'
                            : 'border-line bg-paper-alt text-muted',
                        )}
                      >
                        <Icon className="size-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-display text-body font-bold text-ink">
                          {item.title}
                        </p>
                        <p className="truncate text-caption text-muted">
                          {item.subtitle}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-full border border-line bg-paper px-2 py-0.5 text-[10px] font-semibold text-muted">
                        {item.badge}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-line bg-paper-alt/70 px-4 py-2 text-[11px] text-muted">
          <span>↑↓ Navigate · Enter Open · Esc Close</span>
          <span className="font-semibold text-mint-ink">Local search</span>
        </div>
      </div>
    </div>
  );
}
