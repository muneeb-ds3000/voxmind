'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Layers,
  Loader2,
  Monitor,
  Presentation,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/Button';
import { tokenStore } from '@/lib/api/client';
import { filesApi } from '@/lib/api/endpoints';
import { cn } from '@/lib/utils/cn';

interface OriginalDocumentViewerProps {
  fileId: number;
  filename: string;
  extractedText: string;
  fileType?: string | null;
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
  const [loadingPageImage, setLoadingPageImage] = useState<boolean>(false);
  const [pageBlobUrls, setPageBlobUrls] = useState<Record<number, string>>({});
  const [zoomLevel, setZoomLevel] = useState<number>(100);
  const [rotation, setRotation] = useState<number>(0);

  // Raw blob fallback URL
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  // View modes: 'pages' (clean native reader, zero external AI), 'notes' (slide notes), 'text' (extracted text), 'browser' (raw iframe)
  const [displayMode, setDisplayMode] = useState<'pages' | 'notes' | 'text' | 'browser'>('pages');
  const [activeSlide, setActiveSlide] = useState(0);

  useEffect(() => {
    const activeToken = tokenStore.get();
    setToken(activeToken);

    setLoadingPages(true);
    filesApi
      .pagesInfo(fileId)
      .then((info) => {
        if (info.has_preview && info.page_count > 0) {
          setPageCount(info.page_count);
          setCurrentPage(0);
        } else {
          setPageCount(0);
        }
      })
      .catch(() => {
        setPageCount(0);
      })
      .finally(() => {
        setLoadingPages(false);
      });

    // Also fetch raw blob in case raw browser PDF is needed
    filesApi
      .rawBlobUrl(fileId)
      .then((url) => {
        setPreviewBlobUrl(url);
      })
      .catch(() => {
        setPreviewBlobUrl(null);
      });
  }, [fileId]);

  // Fetch page image blob whenever currentPage changes
  useEffect(() => {
    if (pageCount === 0) return;
    if (pageBlobUrls[currentPage]) return;

    let cancelled = false;
    setLoadingPageImage(true);
    filesApi
      .pageBlobUrl(fileId, currentPage)
      .then((url) => {
        if (!cancelled) {
          setPageBlobUrls((prev) => ({ ...prev, [currentPage]: url }));
        }
      })
      .catch((err) => {
        console.error('Failed to load page image blob:', err);
      })
      .finally(() => {
        if (!cancelled) setLoadingPageImage(false);
      });

    return () => {
      cancelled = true;
    };
  }, [fileId, currentPage, pageCount, pageBlobUrls]);

  // Clean up blob URLs when component unmounts
  useEffect(() => {
    return () => {
      Object.values(pageBlobUrls).forEach((url) => URL.revokeObjectURL(url));
    };
  }, [pageBlobUrls]);

  useEffect(() => {
    return () => {
      if (previewBlobUrl) {
        URL.revokeObjectURL(previewBlobUrl);
      }
    };
  }, [previewBlobUrl]);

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

  const handleZoomIn = () => setZoomLevel((z) => Math.min(250, z + 25));
  const handleZoomOut = () => setZoomLevel((z) => Math.max(50, z - 25));
  const handleResetZoom = () => setZoomLevel(100);
  const handleRotate = () => setRotation((r) => (r + 90) % 360);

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
    <div className="flex h-full flex-col">
      {/* Top Header bar with clean spacing */}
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
            className="rounded border border-line bg-paper px-2 py-0.5 text-[10px] text-muted truncate max-w-[190px]"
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
            {/* Controls Bar - Completely Square / Straight Edges so no icons are cut off */}
            <div className="flex items-center justify-between border-b border-line bg-paper px-3 py-1.5 text-xs select-none">
              {/* Page Flipping */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.max(0, p - 1))}
                  disabled={currentPage === 0}
                  className="flex size-7 items-center justify-center rounded border border-line bg-paper-alt text-muted hover:text-ink hover:bg-paper disabled:opacity-40 transition-colors"
                  title="Previous Page"
                >
                  <ChevronLeft className="size-4" />
                </button>

                <div className="flex items-center gap-1 px-1.5 text-[11px] font-semibold text-ink">
                  <span>Page</span>
                  <span className="rounded bg-paper-alt px-1.5 py-0.5 border border-line font-mono text-blue-ink">
                    {currentPage + 1}
                  </span>
                  <span className="text-muted">of {pageCount}</span>
                </div>

                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.min(pageCount - 1, p + 1))}
                  disabled={currentPage >= pageCount - 1}
                  className="flex size-7 items-center justify-center rounded border border-line bg-paper-alt text-muted hover:text-ink hover:bg-paper disabled:opacity-40 transition-colors"
                  title="Next Page"
                >
                  <ChevronRight className="size-4" />
                </button>
              </div>

              {/* Zoom & Rotation Controls */}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleZoomOut}
                  disabled={zoomLevel <= 50}
                  className="flex size-7 items-center justify-center rounded border border-line bg-paper-alt text-muted hover:text-ink hover:bg-paper disabled:opacity-40 transition-colors"
                  title="Zoom Out"
                >
                  <ZoomOut className="size-3.5" />
                </button>

                <button
                  type="button"
                  onClick={handleResetZoom}
                  className="h-7 px-2 rounded border border-line bg-paper-alt text-[10px] font-mono text-muted hover:text-ink hover:bg-paper transition-colors"
                  title="Click to reset zoom to 100%"
                >
                  {zoomLevel}%
                </button>

                <button
                  type="button"
                  onClick={handleZoomIn}
                  disabled={zoomLevel >= 250}
                  className="flex size-7 items-center justify-center rounded border border-line bg-paper-alt text-muted hover:text-ink hover:bg-paper disabled:opacity-40 transition-colors"
                  title="Zoom In"
                >
                  <ZoomIn className="size-3.5" />
                </button>

                <button
                  type="button"
                  onClick={handleRotate}
                  className="flex size-7 items-center justify-center rounded border border-line bg-paper-alt text-muted hover:text-ink hover:bg-paper transition-colors ml-1"
                  title="Rotate 90 degrees"
                >
                  <RotateCw className="size-3.5" />
                </button>
              </div>
            </div>

            {/* Document Canvas Display with Straight Borders */}
            <div className="flex-1 overflow-auto p-4 flex items-center justify-center bg-muted/10 min-h-[300px]">
              {loadingPageImage && !pageBlobUrls[currentPage] ? (
                <div className="flex flex-col items-center justify-center gap-2 text-muted py-24">
                  <Loader2 className="size-6 animate-spin text-blue" />
                  <span className="text-xs">Loading page {currentPage + 1}…</span>
                </div>
              ) : pageBlobUrls[currentPage] ? (
                <div
                  style={{
                    transform: `scale(${zoomLevel / 100}) rotate(${rotation}deg)`,
                    transformOrigin: 'center center',
                    transition: 'transform 0.15s ease-out',
                  }}
                  className="shadow-md rounded-none border border-line bg-paper"
                >
                  <img
                    src={pageBlobUrls[currentPage]}
                    alt={`Document Page ${currentPage + 1}`}
                    className="max-h-[660px] w-auto object-contain block rounded-none select-none"
                    loading="eager"
                  />
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center gap-2 text-muted py-24">
                  <span className="text-xs">Page {currentPage + 1} could not be loaded.</span>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setPageBlobUrls((prev) => {
                        const copy = { ...prev };
                        delete copy[currentPage];
                        return copy;
                      });
                    }}
                  >
                    Retry Page
                  </Button>
                </div>
              )}
            </div>
          </div>
        ) : displayMode === 'browser' && previewBlobUrl ? (
          /* Browser Plugin fallback if requested - completely straight border so icons aren't cut off */
          <iframe
            src={`${previewBlobUrl}#toolbar=0&navpanes=0`}
            className="size-full rounded-none border border-line bg-paper shadow-2xs"
            title={`Original view of ${filename}`}
          />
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
