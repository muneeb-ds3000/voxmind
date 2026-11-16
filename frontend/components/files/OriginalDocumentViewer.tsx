'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  FileText,
  Layers,
  Loader2,
  Monitor,
  Presentation,
  RotateCw,
  ScrollText,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/Button';
import { tokenStore } from '@/lib/api/client';
import { filesApi, type PageSearchResult } from '@/lib/api/endpoints';
import { cn } from '@/lib/utils/cn';

interface OriginalDocumentViewerProps {
  fileId: number;
  filename: string;
  extractedText: string;
  fileType?: string | null;
  jumpToPageRequest?: { page?: number; query?: string; seq: number } | null;
}

interface SlideItem {
  id: number;
  title: string;
  lines: string[];
  images: Array<{ index: number; description: string }>;
}

export function OriginalDocumentViewer({
  fileId,
  filename,
  extractedText,
  fileType,
  jumpToPageRequest,
}: OriginalDocumentViewerProps) {
  const isPdf = filename.toLowerCase().endsWith('.pdf');
  const isPresentation =
    filename.toLowerCase().endsWith('.pptx') ||
    filename.toLowerCase().endsWith('.ppt') ||
    fileType?.toLowerCase().includes('presentation');
  const isWord =
    filename.toLowerCase().endsWith('.docx') ||
    filename.toLowerCase().endsWith('.doc') ||
    fileType?.toLowerCase().includes('word');

  // Token for authenticated media streaming
  const [token, setToken] = useState<string | null>(null);

  // High-fidelity page preview state
  const [pageCount, setPageCount] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(0);
  const [loadingPages, setLoadingPages] = useState<boolean>(true);
  const [zoomLevel, setZoomLevel] = useState<number>(100);
  const [rotation, setRotation] = useState<number>(0);

  // Layout mode: 'flip' (page by page from left to right) vs 'scroll' (continuous vertical scroll)
  const [readingLayout, setReadingLayout] = useState<'flip' | 'scroll'>('flip');

  // Search in document pages state
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<PageSearchResult[]>([]);
  const [currentMatchIdx, setCurrentMatchIdx] = useState(0);

  // In-memory page blob cache and safe ref (only revoked on UNMOUNT)
  const [pageBlobUrls, setPageBlobUrls] = useState<Record<number, string>>({});
  const blobUrlsRef = useRef<Record<number, string>>({});
  const viewerRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // Transient HUD indicator for Ctrl + wheel zooming
  const [showZoomIndicator, setShowZoomIndicator] = useState<boolean>(false);
  const zoomTimerRef = useRef<NodeJS.Timeout | null>(null);

  // Raw blob fallback URL
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  // View modes: 'pages' (clean native reader, zero external AI), 'notes' (slide notes), 'text' (extracted text)
  const [displayMode, setDisplayMode] = useState<'pages' | 'notes' | 'text'>('pages');
  const [activeSlide, setActiveSlide] = useState(0);

  // Sync ref with state
  useEffect(() => {
    blobUrlsRef.current = pageBlobUrls;
  }, [pageBlobUrls]);

  // Cleanup blob URLs ONLY on unmount (prevents broken image bug when flipping back and forth)
  useEffect(() => {
    return () => {
      Object.values(blobUrlsRef.current).forEach((url) => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          /* ignore */
        }
      });
    };
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      const activeToken = tokenStore.get();
      setToken(activeToken);
      setLoadingPages(true);

      filesApi
        .pagesInfo(fileId)
        .then((info) => {
          if (!active) return;
          if (info.has_preview && info.page_count > 0) {
            setPageCount(info.page_count);
            setCurrentPage(0);
          } else {
            setPageCount(0);
          }
        })
        .catch(() => {
          if (active) setPageCount(0);
        })
        .finally(() => {
          if (active) setLoadingPages(false);
        });

      // Also fetch raw blob in case needed
      filesApi
        .rawBlobUrl(fileId)
        .then((url) => {
          if (active) setPreviewBlobUrl(url);
        })
        .catch(() => {
          if (active) setPreviewBlobUrl(null);
        });
    });

    return () => {
      active = false;
    };
  }, [fileId]);

  useEffect(() => {
    return () => {
      if (previewBlobUrl) {
        URL.revokeObjectURL(previewBlobUrl);
      }
    };
  }, [previewBlobUrl]);

  // Helper to load blob on demand if direct URL fails
  const loadBlobForPage = useCallback(
    async (pageIdx: number) => {
      if (blobUrlsRef.current[pageIdx]) return;
      try {
        const url = await filesApi.pageBlobUrl(fileId, pageIdx);
        setPageBlobUrls((prev) => ({ ...prev, [pageIdx]: url }));
      } catch {
        /* ignore */
      }
    },
    [fileId],
  );

  // Preload current page blob
  useEffect(() => {
    if (pageCount <= 0) return;
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadBlobForPage(currentPage);
    });
    return () => {
      active = false;
    };
  }, [loadBlobForPage, currentPage, pageCount]);

  // Handle in-document keyword search
  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const query = searchQuery.trim();
    if (!query) {
      setSearchResults([]);
      return;
    }

    setSearching(true);
    try {
      const results = await filesApi.searchPages(fileId, query);
      setSearchResults(results);
      setCurrentMatchIdx(0);
      if (results.length > 0) {
        jumpToPage(results[0].page_index);
      } else {
        toast.info(`No matches found for "${query}"`);
      }
    } catch {
      toast.error('Search in document failed.');
    } finally {
      setSearching(false);
    }
  };

  const jumpToPage = (pageIdx: number) => {
    const validIdx = Math.max(0, Math.min(pageCount - 1, pageIdx));
    setCurrentPage(validIdx);

    if (readingLayout === 'scroll') {
      const el = document.getElementById(`doc-page-${validIdx}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  };

  const nextMatch = () => {
    if (searchResults.length === 0) return;
    const nextIdx = (currentMatchIdx + 1) % searchResults.length;
    setCurrentMatchIdx(nextIdx);
    jumpToPage(searchResults[nextIdx].page_index);
  };

  const prevMatch = () => {
    if (searchResults.length === 0) return;
    const nextIdx = (currentMatchIdx - 1 + searchResults.length) % searchResults.length;
    setCurrentMatchIdx(nextIdx);
    jumpToPage(searchResults[nextIdx].page_index);
  };

  const handleDownloadOriginal = async () => {
    setDownloading(true);
    try {
      const url = await filesApi.rawBlobUrl(fileId, true);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      toast.success(`Downloaded ${filename}`);
    } catch {
      toast.error('Could not download original file.');
    } finally {
      setDownloading(false);
    }
  };

  const handleZoomIn = () => setZoomLevel((z) => Math.min(300, z + 25));
  const handleZoomOut = () => setZoomLevel((z) => Math.max(50, z - 25));
  const handleResetZoom = () => setZoomLevel(100);
  const handleRotate = () => setRotation((r) => (r + 90) % 360);

  // Return best image source (blob cache if available, or direct query URL)
  const getPageImageSrc = (pageIdx: number) => {
    if (pageBlobUrls[pageIdx]) return pageBlobUrls[pageIdx];
    return filesApi.pageImageUrl(fileId, pageIdx, token);
  };

  // External citation jump request (e.g. [Page 4] / [Slide 2] / [Heading: ...] click from Copilot)
  useEffect(() => {
    if (!jumpToPageRequest || pageCount <= 0) return;
    let cancelled = false;
    let timer: number | undefined;
    const explicitPage =
      typeof jumpToPageRequest.page === 'number' && jumpToPageRequest.page >= 1
        ? Math.max(0, Math.min(pageCount - 1, jumpToPageRequest.page - 1))
        : null;
    const rawQuery = jumpToPageRequest.query?.trim();

    const scrollToTargetPage = (targetIdx: number) => {
      setDisplayMode('pages');
      setCurrentPage(targetIdx);
      timer = window.setTimeout(() => {
        const el = document.getElementById(`doc-page-${targetIdx}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }, 80);
    };

    const rafId = window.requestAnimationFrame(() => {
      if (explicitPage !== null) {
        scrollToTargetPage(explicitPage);
      }
      if (!rawQuery) return;

      void (async () => {
        try {
          let results = await filesApi.searchPages(fileId, rawQuery);
          if (results.length === 0) {
            // Fall back to strongest multi-character words from heading if exact phrase differs in PDF
            const keywords = rawQuery
              .replace(/[^\w\s-]/g, ' ')
              .split(/\s+/)
              .filter((w) => w.length >= 4)
              .slice(0, 3);
            for (const kw of keywords) {
              const partial = await filesApi.searchPages(fileId, kw);
              if (partial.length > 0) {
                results = partial;
                break;
              }
            }
          }
          if (cancelled) return;
          if (results.length > 0) {
            setSearchQuery(rawQuery);
            setSearchResults(results);
            setCurrentMatchIdx(0);
            setIsSearchOpen(true);
            scrollToTargetPage(explicitPage ?? results[0].page_index);
          } else if (explicitPage === null) {
            scrollToTargetPage(0);
          }
        } catch {
          if (!cancelled && explicitPage !== null) {
            scrollToTargetPage(explicitPage);
          }
        }
      })();
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [fileId, jumpToPageRequest, pageCount]);

  // Ctrl + Mouse Wheel zoom when hovering over the document viewer pane
  useEffect(() => {
    const el = viewerRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      // Intercept only when Ctrl (or Cmd) is pressed
      if (e.ctrlKey || e.metaKey) {
        if (displayMode !== 'pages' || pageCount === 0) return;
        e.preventDefault();

        const rawDelta = -e.deltaY;
        if (rawDelta === 0) return;

        let change = 0;
        if (Math.abs(rawDelta) >= 50) {
          // Discrete mouse wheel notch
          change = rawDelta > 0 ? 15 : -15;
        } else {
          // Smooth continuous trackpad pinch gesture or high-res wheel
          change = Math.round(rawDelta * 0.5);
          if (change === 0) change = rawDelta > 0 ? 2 : -2;
        }

        setZoomLevel((prev) => Math.min(300, Math.max(50, prev + change)));

        setShowZoomIndicator(true);
        if (zoomTimerRef.current) clearTimeout(zoomTimerRef.current);
        zoomTimerRef.current = setTimeout(() => {
          setShowZoomIndicator(false);
        }, 800);
      }
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleWheel);
      if (zoomTimerRef.current) clearTimeout(zoomTimerRef.current);
    };
  }, [displayMode, pageCount]);

  // Keyboard navigation for page flip (ArrowLeft / ArrowRight)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (displayMode !== 'pages' || readingLayout !== 'flip') return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      if (e.key === 'ArrowLeft') {
        setCurrentPage((p) => Math.max(0, p - 1));
      } else if (e.key === 'ArrowRight') {
        setCurrentPage((p) => Math.min(pageCount - 1, p + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [displayMode, readingLayout, pageCount]);

  // Parse presentation slides from extracted text for notes breakdown
  const slides: SlideItem[] = useMemo(() => {
    if (!extractedText) return [];
    const lines = extractedText.split('\n');
    const result: SlideItem[] = [];

    let current: SlideItem = {
      id: 1,
      title: 'Slide 1: Overview',
      lines: [],
      images: [],
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (line.startsWith('## ')) {
        if (current.lines.length > 0 || current.images.length > 0 || result.length > 0) {
          result.push(current);
        }
        current = {
          id: result.length + 1,
          title: line.replace(/^##\s*/, ''),
          lines: [],
          images: [],
        };
      } else if (line.startsWith('[Embedded image ')) {
        const match = line.match(/\[Embedded image (\d+):\s*(.*?)\]/);
        if (match) {
          current.images.push({
            index: Number.parseInt(match[1], 10),
            description: match[2] || '',
          });
        }
      } else if (line) {
        current.lines.push(line);
      }
    }

    if (current.lines.length > 0 || current.images.length > 0) {
      result.push(current);
    }

    return result.length > 0
      ? result
      : [
          {
            id: 1,
            title: filename,
            lines: lines.filter((l) => l.trim()),
            images: [],
          },
        ];
  }, [extractedText, filename]);

  return (
    <div ref={viewerRef} className="flex h-full flex-col">
      {/* Top Header bar with clean rectangular spacing */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5">
        <div className="flex items-center gap-2">
          {isPresentation ? (
            <Presentation className="size-4 text-blue shrink-0" />
          ) : isWord ? (
            <FileText className="size-4 text-blue shrink-0" />
          ) : (
            <BookOpen className="size-4 text-blue shrink-0" />
          )}
          <span className="text-xs font-semibold text-ink">
            {isPdf
              ? 'Original PDF Document'
              : isPresentation
                ? 'Original Slide Deck'
                : isWord
                  ? 'Original Word Document'
                  : 'Original Source Document'}
          </span>
          <span
            className="rounded border border-line bg-paper px-2 py-0.5 text-[10px] text-muted truncate max-w-[180px]"
            title={filename}
          >
            {filename}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {/* Presentation Mode Switcher */}
          {isPresentation && (
            <div className="flex items-center rounded border border-line bg-paper p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setDisplayMode('pages')}
                className={cn(
                  'flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors',
                  displayMode === 'pages'
                    ? 'bg-blue text-white shadow-2xs'
                    : 'text-muted hover:text-ink',
                )}
                title="View original slides cleanly"
              >
                <Monitor className="size-3" />
                <span>Original Slides</span>
              </button>
              <button
                type="button"
                onClick={() => setDisplayMode('notes')}
                className={cn(
                  'flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors',
                  displayMode === 'notes'
                    ? 'bg-blue text-white shadow-2xs'
                    : 'text-muted hover:text-ink',
                )}
                title="View slide-by-slide notes and figures"
              >
                <Layers className="size-3" />
                <span>Slide Notes</span>
              </button>
            </div>
          )}

          {/* Word Document Mode Switcher */}
          {isWord && (
            <div className="flex items-center rounded border border-line bg-paper p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setDisplayMode('pages')}
                className={cn(
                  'flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors',
                  displayMode === 'pages'
                    ? 'bg-blue text-white shadow-2xs'
                    : 'text-muted hover:text-ink',
                )}
                title="View original Word pages exactly as formatted"
              >
                <FileText className="size-3" />
                <span>Original Pages</span>
              </button>
              <button
                type="button"
                onClick={() => setDisplayMode('text')}
                className={cn(
                  'flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors',
                  displayMode === 'text'
                    ? 'bg-blue text-white shadow-2xs'
                    : 'text-muted hover:text-ink',
                )}
                title="View extracted document text"
              >
                <Layers className="size-3" />
                <span>Extracted Text</span>
              </button>
            </div>
          )}

          {/* PDF Mode Switcher */}
          {isPdf && (
            <div className="flex items-center rounded border border-line bg-paper p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setDisplayMode('pages')}
                className={cn(
                  'flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors',
                  displayMode === 'pages'
                    ? 'bg-blue text-white shadow-2xs'
                    : 'text-muted hover:text-ink',
                )}
                title="Clean offline document reader (no external AI)"
              >
                <BookOpen className="size-3" />
                <span>Original Pages</span>
              </button>
              <button
                type="button"
                onClick={() => setDisplayMode('text')}
                className={cn(
                  'flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors',
                  displayMode === 'text'
                    ? 'bg-blue text-white shadow-2xs'
                    : 'text-muted hover:text-ink',
                )}
                title="View extracted document text"
              >
                <Layers className="size-3" />
                <span>Extracted Text</span>
              </button>
            </div>
          )}

          <Button
            variant="secondary"
            size="sm"
            className="h-7 px-2 text-[11px] rounded"
            leadingIcon={<Download className="size-3 text-muted" />}
            onClick={() => void handleDownloadOriginal()}
            disabled={downloading}
          >
            Download
          </Button>
        </div>
      </div>

      {/* Main viewer body - square corners, zero clipping */}
      <div className="flex-1 overflow-hidden pt-2 flex flex-col">
        {loadingPages ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-muted">
            <Loader2 className="size-6 animate-spin text-blue" />
            <span className="text-xs">
              {isPresentation
                ? 'Rendering presentation slides…'
                : isWord
                  ? 'Rendering Word document pages…'
                  : 'Loading original document…'}
            </span>
          </div>
        ) : displayMode === 'pages' && pageCount > 0 ? (
          /* High-Fidelity Native Document Reader (Straight Edges, No Gemini Buttons) */
          <div className="flex h-full flex-col rounded-none border border-line bg-paper-alt shadow-2xs overflow-hidden">
            {/* Top Toolbar: Search, Layout Toggle (Flip vs Scroll), Page Nav, Zoom, Rotate */}
            <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-line bg-paper px-2.5 py-1.5 text-xs select-none">
              {/* Left Group: Page Navigation & Layout Switcher */}
              <div className="flex items-center gap-1.5">
                {/* Flip Mode Prev/Next (Page by Page) */}
                {readingLayout === 'flip' ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setCurrentPage((p) => Math.max(0, p - 1))}
                      disabled={currentPage === 0}
                      className="flex size-6 items-center justify-center rounded border border-line bg-paper-alt text-muted hover:text-ink hover:bg-paper disabled:opacity-40 transition-colors"
                      title="Previous Page (Left Arrow)"
                    >
                      <ChevronLeft className="size-3.5" />
                    </button>

                    <div className="flex items-center gap-1 px-1 text-[11px] font-semibold text-ink">
                      <span>Page</span>
                      <input
                        type="number"
                        min={1}
                        max={pageCount}
                        value={currentPage + 1}
                        onChange={(e) => {
                          const val = Number.parseInt(e.target.value, 10);
                          if (!Number.isNaN(val)) jumpToPage(val - 1);
                        }}
                        className="w-10 rounded border border-line bg-paper-alt py-0.5 text-center font-mono text-[11px] text-blue-ink focus:outline-none focus:border-blue"
                      />
                      <span className="text-muted">/ {pageCount}</span>
                    </div>

                    <button
                      type="button"
                      onClick={() => setCurrentPage((p) => Math.min(pageCount - 1, p + 1))}
                      disabled={currentPage >= pageCount - 1}
                      className="flex size-6 items-center justify-center rounded border border-line bg-paper-alt text-muted hover:text-ink hover:bg-paper disabled:opacity-40 transition-colors"
                      title="Next Page (Right Arrow)"
                    >
                      <ChevronRight className="size-3.5" />
                    </button>
                  </div>
                ) : (
                  /* Scroll Mode Page Counter Indicator */
                  <div className="flex items-center gap-1 text-[11px] font-semibold text-ink px-1">
                    <span className="text-muted">Total:</span>
                    <span className="font-mono text-blue-ink">{pageCount}</span>
                    <span>Pages</span>
                  </div>
                )}

                <div className="h-4 w-px bg-line mx-1" />

                {/* Layout Mode Toggle: Flip (Page-by-page) vs Scroll (Continuous vertical) */}
                <div className="flex items-center rounded border border-line bg-paper-alt p-0.5 text-[10px]">
                  <button
                    type="button"
                    onClick={() => setReadingLayout('flip')}
                    className={cn(
                      'flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors',
                      readingLayout === 'flip'
                        ? 'bg-blue text-white shadow-2xs'
                        : 'text-muted hover:text-ink',
                    )}
                    title="Single page flip mode (Left to Right)"
                  >
                    <FileText className="size-3" />
                    <span>Flip</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setReadingLayout('scroll')}
                    className={cn(
                      'flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors',
                      readingLayout === 'scroll'
                        ? 'bg-blue text-white shadow-2xs'
                        : 'text-muted hover:text-ink',
                    )}
                    title="Continuous vertical scroll mode"
                  >
                    <ScrollText className="size-3" />
                    <span>Scroll</span>
                  </button>
                </div>
              </div>

              {/* Right Group: Search Toggle, Zoom, Rotate */}
              <div className="flex items-center gap-1">
                {/* Search Toggle Button */}
                <button
                  type="button"
                  onClick={() => setIsSearchOpen((o) => !o)}
                  className={cn(
                    'flex size-6 items-center justify-center rounded border transition-colors',
                    isSearchOpen
                      ? 'border-blue bg-blue-wash text-blue-ink'
                      : 'border-line bg-paper-alt text-muted hover:text-ink hover:bg-paper',
                  )}
                  title="Search within document pages (Ctrl+F)"
                >
                  <Search className="size-3" />
                </button>

                <div className="h-4 w-px bg-line mx-0.5" />

                {/* Zoom Controls (Supports click and Ctrl + Mouse Wheel) */}
                <button
                  type="button"
                  onClick={handleZoomOut}
                  disabled={zoomLevel <= 50}
                  className="flex size-6 items-center justify-center rounded border border-line bg-paper-alt text-muted hover:text-ink hover:bg-paper disabled:opacity-40 transition-colors"
                  title="Zoom Out (or Ctrl + Scroll Down)"
                >
                  <ZoomOut className="size-3" />
                </button>

                <button
                  type="button"
                  onClick={handleResetZoom}
                  className="h-6 px-1.5 rounded border border-line bg-paper-alt text-[10px] font-mono text-muted hover:text-ink hover:bg-paper transition-colors"
                  title="Click to reset zoom to 100% (or Ctrl + Scroll to adjust)"
                >
                  {zoomLevel}%
                </button>

                <button
                  type="button"
                  onClick={handleZoomIn}
                  disabled={zoomLevel >= 300}
                  className="flex size-6 items-center justify-center rounded border border-line bg-paper-alt text-muted hover:text-ink hover:bg-paper disabled:opacity-40 transition-colors"
                  title="Zoom In (or Ctrl + Scroll Up)"
                >
                  <ZoomIn className="size-3" />
                </button>

                {/* Rotate 90 deg */}
                <button
                  type="button"
                  onClick={handleRotate}
                  className="flex size-6 items-center justify-center rounded border border-line bg-paper-alt text-muted hover:text-ink hover:bg-paper transition-colors ml-0.5"
                  title="Rotate 90 degrees clockwise"
                >
                  <RotateCw className="size-3" />
                </button>
              </div>
            </div>

            {/* In-Document Search Toolbar Bar */}
            {isSearchOpen && (
              <form
                onSubmit={handleSearch}
                className="flex items-center gap-2 border-b border-line bg-paper-alt px-3 py-1.5 text-xs animate-in slide-in-from-top-1"
              >
                <div className="relative flex-1">
                  <input
                    type="text"
                    placeholder="Search words in document…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    autoFocus
                    className="w-full rounded border border-line bg-paper px-2.5 py-1 text-xs text-ink placeholder:text-muted focus:border-blue focus:outline-none"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setSearchResults([]);
                      }}
                      className="absolute right-2 top-1.5 text-muted hover:text-ink"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </div>

                <Button
                  type="submit"
                  size="sm"
                  className="h-7 px-2.5 text-[11px] rounded"
                  loading={searching}
                >
                  Find
                </Button>

                {searchResults.length > 0 && (
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-ink">
                    <span>
                      {currentMatchIdx + 1} of {searchResults.length}
                    </span>
                    <button
                      type="button"
                      onClick={prevMatch}
                      className="flex size-6 items-center justify-center rounded border border-line bg-paper text-muted hover:text-ink"
                      title="Previous match"
                    >
                      <ChevronUp className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={nextMatch}
                      className="flex size-6 items-center justify-center rounded border border-line bg-paper text-muted hover:text-ink"
                      title="Next match"
                    >
                      <ChevronDown className="size-3.5" />
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setIsSearchOpen(false)}
                  className="text-muted hover:text-ink p-1"
                  title="Close search"
                >
                  <X className="size-3.5" />
                </button>
              </form>
            )}

            {/* Document Canvas Display with Straight Borders */}
            <div
              ref={scrollContainerRef}
              className="relative flex-1 overflow-auto p-4 bg-muted/10 min-h-[300px]"
            >
              {/* Floating Zoom Indicator HUD when zooming via Ctrl + Wheel */}
              {showZoomIndicator && (
                <div className="pointer-events-none sticky top-2 float-right z-30 mr-2 rounded border border-line bg-paper/95 backdrop-blur-xs px-2.5 py-1 text-xs font-mono font-semibold text-blue-ink shadow-md transition-all animate-in fade-in zoom-in-95 duration-100">
                  Zoom: {zoomLevel}%
                </div>
              )}

              {readingLayout === 'flip' ? (
                /* Single Page Flip View */
                <div className="flex flex-col items-center justify-center min-h-full">
                  <div
                    style={{
                      width: `${Math.round(620 * (zoomLevel / 100))}px`,
                      maxWidth: 'none',
                      transform: rotation !== 0 ? `rotate(${rotation}deg)` : undefined,
                      transition: 'width 0.12s ease-out',
                    }}
                    className={cn(
                      'relative shadow-md rounded-none border border-line bg-paper inline-block',
                      zoomLevel > 100 ? 'mt-3 mb-8' : 'my-auto',
                    )}
                  >
                    <img
                      key={`page-${currentPage}`}
                      src={getPageImageSrc(currentPage)}
                      alt={`Document Page ${currentPage + 1}`}
                      onError={() => {
                        void loadBlobForPage(currentPage);
                      }}
                      className="w-full h-auto object-contain block rounded-none select-none"
                      loading="eager"
                    />

                    {/* Exact highlighted text overlays for current page in Flip mode */}
                    {searchResults
                      .filter((m) => m.page_index === currentPage)
                      .map((match) => {
                        const isActive =
                          searchResults[currentMatchIdx]?.match_index === match.match_index;
                        return (
                          <div
                            key={`flip-match-${match.match_index}`}
                            className={cn(
                              'absolute pointer-events-none rounded-[2px] transition-all duration-200',
                              isActive
                                ? 'bg-amber-400/60 ring-2 ring-amber-600 shadow-md animate-pulse z-20'
                                : 'bg-yellow-300/45 border border-yellow-500/80 z-10',
                            )}
                            style={{
                              left: `${match.rect.x}%`,
                              top: `${match.rect.y}%`,
                              width: `${match.rect.w}%`,
                              height: `${match.rect.h}%`,
                            }}
                          />
                        );
                      })}
                  </div>

                  {/* Search Snippet banner if matching this page */}
                  {searchResults.length > 0 &&
                    searchResults[currentMatchIdx]?.page_index === currentPage && (
                      <div className="mt-3 rounded border border-blue/30 bg-blue-wash px-3 py-1.5 text-center text-xs text-blue-ink max-w-lg shadow-2xs">
                        <span className="font-semibold">
                          Match {currentMatchIdx + 1} of {searchResults.length} (Page {currentPage + 1}):{' '}
                        </span>
                        <span>{searchResults[currentMatchIdx].snippet}</span>
                      </div>
                    )}
                </div>
              ) : (
                /* Continuous Scroll Mode View (All Pages Stacked with Clean Page Anchors) */
                <div className="space-y-6 flex flex-col items-center py-2">
                  {Array.from({ length: pageCount }).map((_, idx) => (
                    <div
                      key={idx}
                      id={`doc-page-${idx}`}
                      className="flex flex-col items-center w-full"
                    >
                      <div
                        style={{ width: `${Math.round(620 * (zoomLevel / 100))}px` }}
                        className="mb-1 flex items-center justify-between px-1 text-[10px] text-muted font-mono"
                      >
                        <span>Page {idx + 1} of {pageCount}</span>
                        {searchResults.some((m) => m.page_index === idx) && (
                          <span className="rounded bg-blue-wash px-1.5 py-0.2 text-blue-ink font-sans font-semibold">
                            Search Match ({searchResults.filter((m) => m.page_index === idx).length})
                          </span>
                        )}
                      </div>

                      <div
                        style={{
                          width: `${Math.round(620 * (zoomLevel / 100))}px`,
                          maxWidth: 'none',
                          transform: rotation !== 0 ? `rotate(${rotation}deg)` : undefined,
                          transition: 'width 0.12s ease-out',
                        }}
                        className="relative shadow-md rounded-none border border-line bg-paper inline-block"
                      >
                        <img
                          src={getPageImageSrc(idx)}
                          alt={`Document Page ${idx + 1}`}
                          onError={() => {
                            void loadBlobForPage(idx);
                          }}
                          className="w-full h-auto object-contain block rounded-none select-none"
                          loading="lazy"
                        />

                        {/* Exact highlighted text overlays for this page in Scroll mode */}
                        {searchResults
                          .filter((m) => m.page_index === idx)
                          .map((match) => {
                            const isActive =
                              searchResults[currentMatchIdx]?.match_index === match.match_index;
                            return (
                              <div
                                key={`scroll-match-${match.match_index}`}
                                className={cn(
                                  'absolute pointer-events-none rounded-[2px] transition-all duration-200',
                                  isActive
                                    ? 'bg-amber-400/60 ring-2 ring-amber-600 shadow-md animate-pulse z-20'
                                    : 'bg-yellow-300/45 border border-yellow-500/80 z-10',
                                )}
                                style={{
                                  left: `${match.rect.x}%`,
                                  top: `${match.rect.y}%`,
                                  width: `${match.rect.w}%`,
                                  height: `${match.rect.h}%`,
                                }}
                              />
                            );
                          })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : isPresentation && displayMode === 'notes' ? (
          /* Interactive Slide Notes & Diagrams View */
          <div className="flex h-full flex-col">
            <div className="mb-2.5 flex items-center justify-between rounded border border-line bg-paper-alt px-3 py-1.5 text-xs">
              <button
                type="button"
                onClick={() => setActiveSlide((prev) => Math.max(0, prev - 1))}
                disabled={activeSlide === 0}
                className="flex items-center gap-1 font-medium text-muted hover:text-ink disabled:opacity-40 transition-opacity"
              >
                <ChevronLeft className="size-3.5" />
                <span>Prev</span>
              </button>

              <span className="font-semibold text-ink">
                Slide {activeSlide + 1} of {slides.length}
              </span>

              <button
                type="button"
                onClick={() => setActiveSlide((prev) => Math.min(slides.length - 1, prev + 1))}
                disabled={activeSlide >= slides.length - 1}
                className="flex items-center gap-1 font-medium text-muted hover:text-ink disabled:opacity-40 transition-opacity"
              >
                <span>Next</span>
                <ChevronRight className="size-3.5" />
              </button>
            </div>

            {slides[activeSlide] && (
              <div className="flex-1 overflow-y-auto rounded-none border border-blue/20 bg-paper p-5 shadow-xs">
                <div className="mb-3 flex items-center justify-between border-b border-line pb-2">
                  <h4 className="font-display text-base font-bold text-ink">
                    {slides[activeSlide].title}
                  </h4>
                  <span className="rounded bg-blue-wash px-2 py-0.5 text-[10px] font-bold text-blue-ink">
                    Slide #{slides[activeSlide].id}
                  </span>
                </div>

                <div className="space-y-2 text-xs text-ink leading-relaxed">
                  {slides[activeSlide].lines.map((l, i) => (
                    <p key={i} className={cn(l.startsWith('- ') && 'pl-2')}>
                      {l}
                    </p>
                  ))}
                </div>

                {slides[activeSlide].images.length > 0 && (
                  <div className="mt-4 space-y-3 border-t border-line pt-3">
                    <span className="text-[11px] font-semibold text-muted uppercase tracking-wider">
                      Slide Diagrams & Figures
                    </span>
                    {slides[activeSlide].images.map((img) => (
                      <div
                        key={img.index}
                        className="flex flex-col items-center rounded border border-line bg-paper-alt p-3 shadow-2xs"
                      >
                        <img
                          src={filesApi.embeddedImageUrl(fileId, `img_${img.index}.png`)}
                          alt={`Diagram ${img.index}`}
                          onError={(e) => {
                            const target = e.currentTarget;
                            if (!target.src.endsWith('.jpeg')) {
                              target.src = filesApi.embeddedImageUrl(fileId, `img_${img.index}.jpeg`);
                            }
                          }}
                          className="max-h-52 w-auto object-contain rounded border border-line/70 bg-paper p-1"
                        />
                        {img.description && (
                          <p className="mt-2 text-center text-[11px] text-muted">
                            {img.description}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          /* Extracted Text View */
          <div className="h-full overflow-y-auto p-4 space-y-3 rounded-none border border-line bg-paper">
            <div className="flex items-center justify-between rounded border border-line bg-paper-alt p-3 text-xs text-muted">
              <span>Original document text and layout for {filename}.</span>
              <Button size="sm" onClick={() => void handleDownloadOriginal()}>
                Download Original File
              </Button>
            </div>
            <div className="whitespace-pre-wrap text-xs text-ink leading-relaxed">
              {extractedText}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
